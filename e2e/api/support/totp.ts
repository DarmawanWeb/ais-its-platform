/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) for the MFA steps of the identity scenario. */
import { createHmac } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(text: string): Buffer {
  const clean = text.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error(`invalid base32 character ${char}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** The code of time step `step` (seconds since the epoch / 30). */
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', base32Decode(secret))
    .update(counter)
    .digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return binary.toString().padStart(6, '0');
}

export const currentStep = (now = Date.now()) => Math.floor(now / 30_000);

/**
 * Codes are single use per time step and accepted within ±1 step: hands out
 * the earliest unused step of the window around now.
 */
export class TotpGenerator {
  private readonly used = new Set<number>();

  constructor(private readonly secret: string) {}

  next(): string {
    const now = currentStep();
    for (const step of [now - 1, now, now + 1]) {
      if (!this.used.has(step)) {
        this.used.add(step);
        return totpAt(this.secret, step);
      }
    }
    throw new Error('every TOTP step of the window is used: wait 30 s');
  }
}
