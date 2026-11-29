/**
 * Realtime client of the notification service (socket.io at `/ws`, spec §9):
 * records every server event so a step can wait for one matching a predicate.
 */
import { io, type Socket } from 'socket.io-client';

import { config } from './config.js';
import { eventually } from './wait.js';

export interface Received {
  readonly event: string;
  readonly payload: any;
  readonly at: number;
}

export class RealtimeClient {
  readonly received: Received[] = [];

  private constructor(private readonly socket: Socket) {
    socket.onAny((event: string, payload: unknown) => {
      this.received.push({ event, payload, at: Date.now() });
    });
  }

  /** Connects with an access token; rejects with the `connect_error` data. */
  static connect(token: string): Promise<RealtimeClient> {
    const socket = io(config.baseUrl, {
      path: '/ws',
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      timeout: 10_000,
    });
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(new RealtimeClient(socket)));
      socket.once('connect_error', (error: Error & { data?: unknown }) => {
        socket.close();
        reject(
          Object.assign(new Error(`connect_error: ${error.message}`), {
            data: error.data,
          }),
        );
      });
    });
  }

  /** An acknowledged client request (`viewport:set`, `vessel:subscribe`, …). */
  emit<T = any>(
    event: string,
    payload: unknown,
    timeoutMs = 10_000,
  ): Promise<T> {
    return this.socket
      .timeout(timeoutMs)
      .emitWithAck(event, payload) as Promise<T>;
  }

  /** Waits for a server event matching `match` (also one received before the call). */
  waitFor(
    event: string,
    match: (payload: any) => boolean,
    what: string,
    timeoutMs?: number,
  ): Promise<Received> {
    return eventually(
      () => this.received.find((r) => r.event === event && match(r.payload)),
      {
        what: `socket event ${event} (${what})`,
        intervalMs: 200,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      },
    );
  }

  events(event: string): any[] {
    return this.received.filter((r) => r.event === event).map((r) => r.payload);
  }

  close(): void {
    this.socket.close();
  }
}
