export const DEFAULT_LOG_MAX_LENGTH = 200;
const ELLIPSIS = '…';

// Escape sequences are removed whole so no residue like "[31m" is left.
// CSI: ESC [ or the 8-bit introducer U+009B, then parameter bytes 0x30-0x3F ("0-?"),
// intermediate bytes 0x20-0x2F (" -/"), then a final byte 0x40-0x7E ("@-~").
const CSI = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?/g;
// OSC (ESC ] or U+009D) up to BEL, ESC \ or U+009C (string terminator), or to the end of input.
const OSC = /(?:\u001b\]|\u009d)[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?/g;
// Any other two-character ESC sequence (e.g. ESC c, ESC 7), or a lone ESC at the end.
const ESC_OTHER = /\u001b[ -~]?/g;
// Line breaks and tabs become spaces so the result stays on one line.
const LINE_BREAKS = /[\r\n\t\v\f\u0085\u2028\u2029]/g;
// Everything else that is control, format (bidi etc.), surrogate, private-use or unassigned.
const NON_PRINTABLE = /\p{C}/gu;

function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(toText).join(', ');
  try {
    return String(value);
  } catch {
    return '';
  }
}

/**
 * Make an untrusted value safe to print on one terminal line: removes ANSI/CSI/OSC escape sequences
 * (7-bit and 8-bit), turns line breaks into spaces, strips other non-printable characters, collapses
 * whitespace, and truncates to `maxLength` characters (code points) including a trailing ellipsis.
 */
export function sanitizeForLog(value: unknown, maxLength: number = DEFAULT_LOG_MAX_LENGTH): string {
  const cleaned = toText(value)
    .replace(OSC, '')
    .replace(CSI, '')
    .replace(ESC_OTHER, '')
    .replace(LINE_BREAKS, ' ')
    .replace(NON_PRINTABLE, '')
    .replace(/\s+/g, ' ')
    .trim();

  const chars = Array.from(cleaned);
  if (chars.length <= maxLength) return cleaned;
  return chars.slice(0, Math.max(0, maxLength - 1)).join('') + ELLIPSIS;
}
