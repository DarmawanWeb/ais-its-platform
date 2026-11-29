// Shared helpers of the stack smoke tests.
import { expect } from '@playwright/test';

/** Platform admin created by auth on an empty database (auth README: BOOTSTRAP_ADMIN_*). */
export const ADMIN = {
  email: process.env.E2E_ADMIN_EMAIL || 'admin@ais-its.local',
  password: process.env.E2E_ADMIN_PASSWORD || 'ChangeMe123!',
};

/** Signs in through the API and returns the access token. */
export async function apiLogin(request) {
  const response = await request.post('/api/v2/auth/login', { data: ADMIN });
  expect(response.status(), await response.text()).toBe(200);
  const body = await response.json();
  expect(body.accessToken, 'MFA must be off for the e2e admin').toBeTruthy();
  return body.accessToken;
}
