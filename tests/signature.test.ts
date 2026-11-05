import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { verifySignature } from '../src/utils/signature.js';

const SECRET = 'test-secret';
const BODY = JSON.stringify({ ref: 'refs/heads/main', after: 'a'.repeat(40) });

function sign(body: Buffer | string, secret = SECRET): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

describe('verifySignature', () => {
  it('accepts a valid signature for a string body', () => {
    expect(verifySignature(BODY, SECRET, sign(BODY))).toBe(true);
  });

  it('accepts a valid signature for a Buffer body', () => {
    const buf = Buffer.from(BODY, 'utf8');
    expect(verifySignature(buf, SECRET, sign(buf))).toBe(true);
  });

  it('verifies over raw bytes, including invalid UTF-8', () => {
    const buf = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]);
    expect(verifySignature(buf, SECRET, sign(buf))).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(verifySignature(BODY + ' ', SECRET, sign(BODY))).toBe(false);
  });

  it('rejects the wrong secret', () => {
    expect(verifySignature(BODY, SECRET, sign(BODY, 'other-secret'))).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verifySignature(BODY, SECRET, undefined)).toBe(false);
    expect(verifySignature(BODY, SECRET, '')).toBe(false);
  });

  it('rejects a wrong or missing prefix', () => {
    const hex = sign(BODY).slice('sha256='.length);
    expect(verifySignature(BODY, SECRET, `sha1=${hex}`)).toBe(false);
    expect(verifySignature(BODY, SECRET, hex)).toBe(false);
  });

  it('rejects a different length without throwing', () => {
    const valid = sign(BODY);
    expect(() => verifySignature(BODY, SECRET, valid.slice(0, -1))).not.toThrow();
    expect(verifySignature(BODY, SECRET, valid.slice(0, -1))).toBe(false);
    expect(verifySignature(BODY, SECRET, valid + '0')).toBe(false);
    expect(verifySignature(BODY, SECRET, 'sha256=abc')).toBe(false);
  });

  it('rejects same string length but different byte length without throwing', () => {
    // Replace the last hex char with a multi-byte char: same .length, more bytes.
    const valid = sign(BODY);
    const multiByte = valid.slice(0, -1) + 'é';
    expect(multiByte.length).toBe(valid.length);
    expect(() => verifySignature(BODY, SECRET, multiByte)).not.toThrow();
    expect(verifySignature(BODY, SECRET, multiByte)).toBe(false);
  });

  it('rejects same-length non-hex garbage', () => {
    const garbage = 'sha256=' + 'z'.repeat(64);
    expect(verifySignature(BODY, SECRET, garbage)).toBe(false);
  });
});
