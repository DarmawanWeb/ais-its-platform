/**
 * Configuration of the backend e2e suite: environment variables with the
 * defaults of a local stack (`pnpm stack:up -- --e2e`, infra/README.md
 * "End-to-end tests").
 *
 *   E2E_BASE_URL         gateway origin                     http://localhost:8000
 *   E2E_ADMIN_EMAIL      platform admin (auth bootstrap)    admin@ais-its.local
 *   E2E_ADMIN_PASSWORD   its password                       ChangeMe123!
 *   E2E_MAILPIT_URL      Mailpit web/API                    http://localhost:8025
 *   E2E_MQTT_URL         MQTT gateway of NATS               mqtt://localhost:1883 ("off" skips MQTT)
 *   E2E_WEBHOOK_HOST     host name the notification container reaches the
 *                        suite's webhook receiver at           host.docker.internal
 *   E2E_WEBHOOK_BIND     address the receiver listens on    0.0.0.0
 *   E2E_WAIT_MS          deadline of one asynchronous expectation (polling) 120000
 *   E2E_WORKERS          scenario files run in parallel     4 (vitest.config.ts)
 */
function env(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value.trim();
}

export const config = {
  baseUrl: env('E2E_BASE_URL', 'http://localhost:8000').replace(/\/+$/, ''),
  admin: {
    email: env('E2E_ADMIN_EMAIL', 'admin@ais-its.local'),
    password: env('E2E_ADMIN_PASSWORD', 'ChangeMe123!'),
  },
  mailpitUrl: env('E2E_MAILPIT_URL', 'http://localhost:8025').replace(
    /\/+$/,
    '',
  ),
  mqttUrl: env('E2E_MQTT_URL', 'mqtt://localhost:1883'),
  webhookHost: env('E2E_WEBHOOK_HOST', 'host.docker.internal'),
  webhookBind: env('E2E_WEBHOOK_BIND', '0.0.0.0'),
  waitMs: Number(env('E2E_WAIT_MS', '120000')),
} as const;

/** Origin header of refresh / logout (auth checks it against CORS_ORIGINS / PUBLIC_BASE_URL). */
export const ORIGIN = new URL(config.baseUrl).origin;
