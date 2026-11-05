import { describe, it, expect } from 'vitest';
import { decideDeployAuth, isSecretSet } from '../src/utils/deploy-auth.js';

describe('decideDeployAuth', () => {
  it.each([
    // deployConfigured, hasSecret, allowUnsigned, expected
    [true, true, false, 'verified'],
    [true, true, true, 'verified'],
    [false, true, false, 'verified'],
    [false, true, true, 'verified'],
    [false, false, false, 'unverified-no-deploy'],
    [false, false, true, 'unverified-no-deploy'],
    [true, false, true, 'unsigned-allowed'],
    [true, false, false, 'secret-required'],
  ] as const)('deploy=%s secret=%s allowUnsigned=%s -> %s', (deployConfigured, hasSecret, allowUnsigned, expected) => {
    expect(decideDeployAuth({ deployConfigured, hasSecret, allowUnsigned })).toBe(expected);
  });
});

describe('isSecretSet', () => {
  it('uses plain truthiness, the same check that enables signature verification', () => {
    expect(isSecretSet(undefined)).toBe(false);
    expect(isSecretSet('')).toBe(false);
    expect(isSecretSet('s3cret')).toBe(true);
    // Not trimmed: a whitespace-only secret is set and signatures are verified with it.
    expect(isSecretSet('   ')).toBe(true);
  });
});
