/**
 * A socket.io server playing the primary AIS upstream (ais-pipeline
 * `AIS_PRIMARY_URL`, event `messageFromServer`; the only upstream since
 * ais-pipeline 0.2.2): the e2e overlay of the stack points the ingestor at it
 * (infra/compose/docker-compose.e2e.yml). It runs in the global setup;
 * scenario workers hand it messages through `POST /__emit`.
 */
import { createServer, type Server as HttpServer } from 'node:http';

import { Server } from 'socket.io';

import { legacyMessage, type Fix } from './ais.js';

export const UPSTREAM_PORT = Number(process.env.E2E_UPSTREAM_PORT ?? 38181);
const UPSTREAM_EVENT = 'messageFromServer';

export interface UpstreamServer {
  readonly connected: () => number;
  close(): Promise<void>;
}

export async function startUpstream(bind: string): Promise<UpstreamServer> {
  let io: Server | undefined;
  const http: HttpServer = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/__emit') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const messages = JSON.parse(
          Buffer.concat(chunks).toString('utf8'),
        ) as unknown[];
        for (const message of messages) io?.emit(UPSTREAM_EVENT, message);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sockets: io?.engine.clientsCount ?? 0,
            emitted: messages.length,
          }),
        );
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/__status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sockets: io?.engine.clientsCount ?? 0 }));
      return;
    }
    // Anything else (socket.io handles its own path).
    if (!req.url?.startsWith('/socket.io')) {
      res.writeHead(404);
      res.end();
    }
  });
  io = new Server(http, { transports: ['websocket'] });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(UPSTREAM_PORT, bind, () => resolve());
  });
  return {
    connected: () => io?.engine.clientsCount ?? 0,
    close: async () => {
      await new Promise<void>((resolve) => io!.close(() => resolve()));
    },
  };
}

/** Sends fixes through the primary upstream (from any worker). */
export async function emitUpstream(fixes: readonly Fix[]): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${UPSTREAM_PORT}/__emit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(fixes.map(legacyMessage)),
  });
  if (!response.ok) throw new Error(`upstream emit: ${response.status}`);
  const body = (await response.json()) as { sockets: number };
  if (body.sockets === 0)
    throw new Error('no ingestor is connected to the e2e primary upstream');
  return body.sockets;
}
