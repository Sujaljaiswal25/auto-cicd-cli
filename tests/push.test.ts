import { describe, it, expect } from 'vitest';
import { isDeployablePush, extractCommitSha } from '../src/utils/push.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';

describe('isDeployablePush', () => {
  it('is true for a push to the deploy branch', () => {
    expect(isDeployablePush('push', { ref: 'refs/heads/main' }, 'main')).toBe(true);
    expect(isDeployablePush('push', { ref: 'refs/heads/main', deleted: false }, 'main')).toBe(true);
  });

  it('is false for a push to another branch', () => {
    expect(isDeployablePush('push', { ref: 'refs/heads/dev' }, 'main')).toBe(false);
    expect(isDeployablePush('push', { ref: 'refs/heads/feature/main' }, 'main')).toBe(false);
  });

  it('is false for a tag with the same name', () => {
    expect(isDeployablePush('push', { ref: 'refs/tags/main' }, 'main')).toBe(false);
  });

  it('is false when the deploy branch is deleted', () => {
    expect(isDeployablePush('push', { ref: 'refs/heads/main', deleted: true }, 'main')).toBe(false);
  });

  it('is false for non-push events', () => {
    const payload = { ref: 'refs/heads/main' };
    expect(isDeployablePush('ping', payload, 'main')).toBe(false);
    expect(isDeployablePush('pull_request', payload, 'main')).toBe(false);
    expect(isDeployablePush(undefined, payload, 'main')).toBe(false);
  });

  it('is false for malformed payloads', () => {
    for (const payload of [null, undefined, 'refs/heads/main', 42, [], ['refs/heads/main'], {}, { ref: 123 }]) {
      expect(isDeployablePush('push', payload, 'main')).toBe(false);
    }
  });
});

describe('extractCommitSha', () => {
  it('returns a valid 40-char lowercase hex sha', () => {
    expect(extractCommitSha({ after: SHA })).toBe(SHA);
  });

  it('returns null for the all-zeros sha (branch deletion)', () => {
    expect(extractCommitSha({ after: '0'.repeat(40) })).toBeNull();
  });

  it('returns null for invalid shas', () => {
    for (const after of [
      SHA.toUpperCase(),
      SHA.slice(0, 39),
      SHA + 'a',
      'g'.repeat(40),
      `${SHA.slice(0, 20)};rm -rf /${SHA.slice(0, 11)}`,
      '',
      12345,
      null,
    ]) {
      expect(extractCommitSha({ after })).toBeNull();
    }
  });

  it('returns null for malformed payloads', () => {
    for (const payload of [null, undefined, SHA, 42, [], {}, { before: SHA }]) {
      expect(extractCommitSha(payload)).toBeNull();
    }
  });
});
