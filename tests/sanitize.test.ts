import { describe, it, expect } from 'vitest';
import { sanitizeForLog, DEFAULT_LOG_MAX_LENGTH } from '../src/utils/sanitize.js';

describe('sanitizeForLog', () => {
  it('leaves ordinary text unchanged', () => {
    expect(sanitizeForLog('/github-webhook?x=1')).toBe('/github-webhook?x=1');
    expect(sanitizeForLog('push')).toBe('push');
    expect(sanitizeForLog('héllo wörld ✓')).toBe('héllo wörld ✓');
  });

  it('collapses newlines (LF, CR, CRLF, tabs, Unicode separators) into a single line', () => {
    expect(sanitizeForLog('a\nb')).toBe('a b');
    expect(sanitizeForLog('a\r\nb\rc')).toBe('a b c');
    expect(sanitizeForLog('a\n\n\t  b')).toBe('a b');
    expect(sanitizeForLog('a\u2028b\u2029c\u0085d')).toBe('a b c d');
    expect(sanitizeForLog('/x\nFAKE-LINE <<< Deploy succeeded')).not.toMatch(/[\r\n]/);
  });

  it('removes 7-bit ANSI escape sequences without residue', () => {
    expect(sanitizeForLog('\u001b[31mred\u001b[0m')).toBe('red');
    expect(sanitizeForLog('a\u001b[1;32;40mb')).toBe('ab');
    expect(sanitizeForLog('a\u001b[2Kb\u001b[1Ac')).toBe('abc');
    expect(sanitizeForLog('x\u001bcy')).toBe('xy');
    expect(sanitizeForLog('trailing\u001b')).toBe('trailing');
  });

  it('treats U+009B as a CSI introducer, like ESC [, leaving no "31m" residue', () => {
    expect(sanitizeForLog('\u009b31mred\u009b0m')).toBe('red');
    expect(sanitizeForLog('push\u009b31m')).toBe('push');
    expect(sanitizeForLog('a\u009b1;2Hb')).toBe('ab');
  });

  it('removes OSC sequences (e.g. terminal title / hyperlinks)', () => {
    expect(sanitizeForLog('a\u001b]0;evil title\u0007b')).toBe('ab');
    expect(sanitizeForLog('a\u001b]8;;http://x\u001b\\link\u001b]8;;\u001b\\b')).toBe('alinkb');
    expect(sanitizeForLog('a\u009d0;t\u009cb')).toBe('ab');
  });

  it('strips null bytes and other control / format characters', () => {
    expect(sanitizeForLog('a\u0000b')).toBe('ab');
    expect(sanitizeForLog('a\u0007\u0008\u007fb')).toBe('ab');
    expect(sanitizeForLog('a\u0080\u009fb')).toBe('ab');
    expect(sanitizeForLog('a\u202eb\u200bc')).toBe('abc'); // bidi override, zero-width space
    expect(sanitizeForLog('a\ud800b')).toBe('ab'); // unpaired surrogate
  });

  it('truncates long input to the max length including an ellipsis', () => {
    const out = sanitizeForLog('x'.repeat(10_000));
    expect(Array.from(out)).toHaveLength(DEFAULT_LOG_MAX_LENGTH);
    expect(out.endsWith('…')).toBe(true);
    expect(sanitizeForLog('y'.repeat(200))).toBe('y'.repeat(200));
    expect(sanitizeForLog('y'.repeat(201))).toBe('y'.repeat(199) + '…');
    expect(sanitizeForLog('abcdef', 4)).toBe('abc…');
  });

  it('never splits a surrogate pair when truncating', () => {
    const out = sanitizeForLog('a' + '😀'.repeat(300));
    expect(Array.from(out)).toHaveLength(200);
    expect(out).toBe('a' + '😀'.repeat(198) + '…');
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it('truncates after cleaning, so escape sequences do not count toward the length', () => {
    expect(sanitizeForLog('\u001b[31m'.repeat(100) + 'ok')).toBe('ok');
  });

  it('handles non-string inputs', () => {
    expect(sanitizeForLog(undefined)).toBe('');
    expect(sanitizeForLog(null)).toBe('');
    expect(sanitizeForLog(42)).toBe('42');
    expect(sanitizeForLog(true)).toBe('true');
    expect(sanitizeForLog(['push', 'ping\n'])).toBe('push, ping');
    expect(sanitizeForLog({ a: 1 })).toBe('[object Object]');
    expect(sanitizeForLog({ toString: () => 'x\ny' })).toBe('x y');
    expect(sanitizeForLog({ toString: () => { throw new Error('boom'); } })).toBe('');
  });
});
