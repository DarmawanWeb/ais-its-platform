import type { AlertRaisedV1 } from '@darmawanweb/ais-its-contracts/events';
import type {
  AlertPersistence,
  AlertResolution,
  AlertUpdate,
  OpenAlert,
  PublishedResolution,
  UnannouncedResolution,
} from '@darmawanweb/ais-its-nest/analytics';
import {
  type Database,
  InjectDb,
  pointGeography,
} from '@darmawanweb/ais-its-nest/db';
import { Injectable } from '@nestjs/common';
import { and, eq, gt, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import * as schema from '../db/schema.js';

const { events } = schema;

/** How far back `loadUnannounced` looks for resolutions a crash may have left unannounced. */
const UNANNOUNCED_LOOKBACK_MS = 24 * 60 * 60 * 1000;

type EventRow = typeof events.$inferSelect;

/** An `events` row as the occurrence it records (`loadOpen`, `loadUnannounced`). */
function occurrenceOf(row: EventRow): OpenAlert {
  return {
    alertId: row.id,
    dedupKey: row.dedupKey,
    type: row.type,
    mmsi: row.mmsi,
    relatedMmsi: row.relatedMmsi,
    zoneId: row.zoneId,
    severity: row.currentSeverity,
    publishedSeverity: row.severity,
    openedAt: row.openedAt,
    // The row is written right before the alert is published.
    publishedAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    // Event times of the occurrence (both columns store signal times).
    firstOccurredAt: row.openedAt,
    lastOccurredAt: row.lastSeenAt,
    // Published with the resolution (alert.resolved.v1).
    domain: row.domain,
    methodId: row.methodId,
  };
}

/**
 * The `events` table as the Detector SDK's persistence hook (spec §18). The
 * emitter calls it BEFORE publishing, so every published alert has a row;
 * each method is idempotent because deliveries and restarts repeat calls.
 */
@Injectable()
export class DetectorEventsRepository implements AlertPersistence {
  constructor(@InjectDb() private readonly db: Database<typeof schema>) {}

  /** Inserts the alert; an escalation also resolves the alert it supersedes. */
  async onRaised(
    alert: AlertRaisedV1,
    outcome: 'raised' | 'escalated',
  ): Promise<void> {
    const occurredAt = new Date(alert.occurredAt);
    await this.db.transaction(async (tx) => {
      let openedAt = occurredAt;
      if (outcome === 'escalated') {
        const superseded = await tx
          .update(events)
          .set({
            status: 'resolved',
            resolvedAt: occurredAt,
            resolution: { reason: 'escalated', supersededBy: alert.id },
          })
          .where(
            and(
              eq(events.dedupKey, alert.dedupKey),
              eq(events.status, 'open'),
              ne(events.id, alert.id),
            ),
          )
          .returning({ openedAt: events.openedAt });
        for (const row of superseded) {
          if (row.openedAt < openedAt) openedAt = row.openedAt;
        }
      }
      await tx
        .insert(events)
        .values({
          id: alert.id,
          time: occurredAt,
          type: alert.type,
          domain: alert.domain,
          severity: alert.severity,
          currentSeverity: alert.severity,
          mmsi: alert.mmsi,
          relatedMmsi: alert.relatedMmsi,
          zoneId: alert.zoneId,
          geom:
            alert.lat === null || alert.lon === null
              ? null
              : pointGeography(alert.lon, alert.lat),
          title: alert.title,
          message: alert.message,
          methodId: alert.methodId,
          dedupKey: alert.dedupKey,
          data: alert.data,
          status: 'open',
          openedAt,
          lastSeenAt: occurredAt,
        })
        .onConflictDoNothing();
    });
  }

  /**
   * A de-escalation or a suppressed re-raise (which may reopen the row).
   * `last_seen_at` stores event time (`occurredAt` of the signal), never the
   * clock of the instance that processed it.
   */
  async onUpdated(update: AlertUpdate): Promise<void> {
    await this.db
      .update(events)
      .set({
        currentSeverity: update.alert.severity,
        lastSeenAt: update.occurredAt ?? update.at,
        ...(update.reopened
          ? {
              status: 'open' as const,
              resolvedAt: null,
              resolution: null,
              // The pending announcement is cancelled with the reopen.
              resolutionEventId: null,
            }
          : {}),
      })
      .where(eq(events.id, update.alert.alertId));
  }

  /**
   * An unchanged signal of the open occurrence (throttled by the runner's
   * `alertRepeatedIntervalMs`, default 60 s of event time): moves
   * `last_seen_at` forward, never backwards (redeliveries arrive late).
   */
  async onRepeated(alert: OpenAlert, occurredAt: Date): Promise<void> {
    await this.db
      .update(events)
      .set({ lastSeenAt: sql`greatest(${events.lastSeenAt}, ${occurredAt})` })
      .where(eq(events.id, alert.alertId));
  }

  /**
   * Marks the open row of the occurrence resolved (no-op when already
   * resolved), with the id of its `alert.resolved.v1` until it is announced.
   */
  async onResolved(resolution: AlertResolution): Promise<void> {
    await this.db
      .update(events)
      .set({
        status: 'resolved',
        resolvedAt: resolution.resolvedAt,
        resolution: { ...resolution.data, reason: resolution.reason ?? null },
        resolutionEventId: resolution.eventId ?? null,
        resolutionAnnouncedAt: null,
      })
      .where(
        and(eq(events.id, resolution.alert.alertId), eq(events.status, 'open')),
      );
  }

  /**
   * Open occurrences, restored at startup and reloaded on every activation
   * (failover), so a restart or a takeover does not re-raise them.
   */
  async loadOpen(): Promise<readonly OpenAlert[]> {
    const rows = await this.db
      .select()
      .from(events)
      .where(eq(events.status, 'open'));
    return rows.map(occurrenceOf);
  }

  /**
   * Resolutions recorded with an event id whose `alert.resolved.v1` was never
   * confirmed published (a crash within the alert cooldown): the runner
   * announces them on activation with the same event id.
   */
  async loadUnannounced(): Promise<readonly UnannouncedResolution[]> {
    const since = new Date(Date.now() - UNANNOUNCED_LOOKBACK_MS);
    const rows = await this.db
      .select()
      .from(events)
      .where(
        and(
          eq(events.status, 'resolved'),
          isNotNull(events.resolutionEventId),
          isNull(events.resolutionAnnouncedAt),
          gt(events.resolvedAt, since),
        ),
      );
    return rows.flatMap((row) => {
      const { resolvedAt, resolutionEventId } = row;
      if (resolvedAt === null || resolutionEventId === null) return [];
      const { reason, ...data } = row.resolution ?? {};
      return [
        {
          alert: occurrenceOf(row),
          resolvedAt,
          reason: typeof reason === 'string' ? reason : null,
          data,
          eventId: resolutionEventId,
        },
      ];
    });
  }

  /** The `alert.resolved.v1` of a resolution went out: `loadUnannounced` skips it from now on. */
  async onResolutionPublished(resolution: PublishedResolution): Promise<void> {
    await this.db
      .update(events)
      .set({ resolutionAnnouncedAt: new Date() })
      .where(
        and(
          eq(events.id, resolution.alertId),
          eq(events.resolutionEventId, resolution.eventId),
        ),
      );
  }
}
