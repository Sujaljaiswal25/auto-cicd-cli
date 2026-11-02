import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256=';

/** Verify a GitHub `X-Hub-Signature-256` header against the raw request body. Never throws. */
export function verifySignature(
  rawBody: Buffer | string,
  secret: string,
  signatureHeader: string | undefined,
): boolean {
  try {
    if (!signatureHeader || !signatureHeader.startsWith(PREFIX)) return false;

    const expected = Buffer.from(PREFIX + createHmac('sha256', secret).update(rawBody).digest('hex'), 'utf8');
    const received = Buffer.from(signatureHeader, 'utf8');

    // Compare byte lengths (not string lengths): timingSafeEqual throws on unequal buffers.
    if (received.length !== expected.length) return false;
    return timingSafeEqual(received, expected);
  } catch {
    return false;
  }
}
