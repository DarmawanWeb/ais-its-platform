/**
 * A webhook receiver on the host for the notification scenario: records each
 * delivery with its raw body and checks the signature the way the
 * notification README prescribes (HMAC-SHA256 over "<timestamp>.<raw body>").
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { config } from './config.js';

export interface Delivery {
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly raw: string;
  readonly body: any;
  readonly receivedAt: number;
}

export class WebhookReceiver {
  readonly deliveries: Delivery[] = [];

  private constructor(private readonly server: Server) {}

  static async start(): Promise<WebhookReceiver> {
    let receiver: WebhookReceiver | undefined;
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body: unknown = raw;
        try {
          body = JSON.parse(raw);
        } catch {
          // kept raw
        }
        receiver?.deliveries.push({
          path: req.url ?? '/',
          headers: req.headers,
          raw,
          body,
          receivedAt: Date.now(),
        });
        res.writeHead(204);
        res.end();
      });
    });
    receiver = new WebhookReceiver(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, config.webhookBind, () => resolve());
    });
    return receiver;
  }

  /** The URL the notification container posts to (`E2E_WEBHOOK_HOST`). */
  url(path: string): string {
    const { port } = this.server.address() as AddressInfo;
    return `http://${config.webhookHost}:${port}${path}`;
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

/** Verifies `X-AIS-ITS-Signature` of a delivery with the channel's secret. */
export function signatureValid(delivery: Delivery, secret: string): boolean {
  const timestamp = String(delivery.headers['x-ais-its-timestamp'] ?? '');
  const signature = String(delivery.headers['x-ais-its-signature'] ?? '');
  const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${delivery.raw}`).digest('hex')}`;
  return (
    expected.length === signature.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(signature)) &&
    Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300
  );
}
