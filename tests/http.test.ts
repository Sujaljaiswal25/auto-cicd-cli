import { describe, it, expect } from 'vitest';
import { MAX_BODY_BYTES, exceedsContentLength, matchesRoute, toListenError } from '../src/utils/http.js';
import { CLIError } from '../src/utils/errors.js';

describe('MAX_BODY_BYTES', () => {
  it('is 5 MB', () => {
    expect(MAX_BODY_BYTES).toBe(5 * 1024 * 1024);
  });
});

describe('matchesRoute', () => {
  it('matches the exact path', () => {
    expect(matchesRoute('/hook', '/hook')).toBe(true);
  });

  it('ignores the query string', () => {
    expect(matchesRoute('/hook?x=1', '/hook')).toBe(true);
    expect(matchesRoute('/hook?', '/hook')).toBe(true);
  });

  it('treats a single trailing slash as equivalent', () => {
    expect(matchesRoute('/hook/', '/hook')).toBe(true);
    expect(matchesRoute('/hook/?a=1', '/hook')).toBe(true);
  });

  it('normalizes the configured route', () => {
    expect(matchesRoute('/hook', 'hook')).toBe(true);
    expect(matchesRoute('/hook', '/hook/')).toBe(true);
  });

  it('supports the root route', () => {
    expect(matchesRoute('/', '/')).toBe(true);
    expect(matchesRoute('/?x=1', '/')).toBe(true);
    expect(matchesRoute('/hook', '/')).toBe(false);
  });

  it('does not match other paths', () => {
    expect(matchesRoute('/hook//', '/hook')).toBe(false);
    expect(matchesRoute('/hook/x', '/hook')).toBe(false);
    expect(matchesRoute('/hook-x', '/hook')).toBe(false);
    expect(matchesRoute('/hoo', '/hook')).toBe(false);
    expect(matchesRoute('/HOOK', '/hook')).toBe(false);
    expect(matchesRoute('/other', '/hook')).toBe(false);
  });

  it('returns false for missing urls', () => {
    expect(matchesRoute(undefined, '/hook')).toBe(false);
    expect(matchesRoute('', '/hook')).toBe(false);
  });
});

describe('exceedsContentLength', () => {
  it('compares a declared length against the limit', () => {
    expect(exceedsContentLength('99', 100)).toBe(false);
    expect(exceedsContentLength('100', 100)).toBe(false);
    expect(exceedsContentLength('101', 100)).toBe(true);
    expect(exceedsContentLength(String(MAX_BODY_BYTES + 1), MAX_BODY_BYTES)).toBe(true);
  });

  it('returns false for missing or invalid headers', () => {
    expect(exceedsContentLength(undefined, 100)).toBe(false);
    expect(exceedsContentLength('', 100)).toBe(false);
    expect(exceedsContentLength('abc', 100)).toBe(false);
    expect(exceedsContentLength('-500', 100)).toBe(false);
    expect(exceedsContentLength('1e9', 100)).toBe(false);
  });
});

describe('toListenError', () => {
  const errWithCode = (code: string): Error => Object.assign(new Error(code), { code });

  it('maps EADDRINUSE to a port-in-use error with suggestions', () => {
    const err = toListenError(errWithCode('EADDRINUSE'), 3000);
    expect(err).toBeInstanceOf(CLIError);
    expect(err.message).toBe('Port 3000 is already in use.');
    expect(err.suggestions.some((s) => s.includes('--port'))).toBe(true);
    expect(err.suggestions.some((s) => s.includes('3000'))).toBe(true);
  });

  it('maps EACCES to a permission error', () => {
    const err = toListenError(errWithCode('EACCES'), 80);
    expect(err).toBeInstanceOf(CLIError);
    expect(err.message).toContain('Permission denied');
    expect(err.message).toContain('80');
    expect(err.suggestions.some((s) => s.includes('--port'))).toBe(true);
  });

  it('wraps unknown errors', () => {
    const err = toListenError(errWithCode('EOTHER'), 3000);
    expect(err).toBeInstanceOf(CLIError);
    expect(err.message).toBe('Failed to start webhook server: EOTHER');
  });

  it('handles non-Error values', () => {
    expect(toListenError('boom', 1).message).toBe('Failed to start webhook server: boom');
    expect(toListenError(null, 1)).toBeInstanceOf(CLIError);
  });
});
