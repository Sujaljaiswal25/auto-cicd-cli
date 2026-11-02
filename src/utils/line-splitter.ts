/** Longest line emitted at once; longer output without a newline is emitted in pieces of this size. */
export const MAX_LINE_LENGTH = 64 * 1024;

export interface LineSplitter {
  /** Feed a decoded text chunk. Complete lines are emitted; a trailing partial line is buffered. */
  push(chunk: string): void;
  /** Emit any buffered partial line (call when the stream ends). */
  flush(): void;
}

/** Split streamed text into lines (`\n` or `\r\n`), carrying partial lines across chunks. */
export function createLineSplitter(onLine: (line: string) => void, maxLineLength = MAX_LINE_LENGTH): LineSplitter {
  let buffer = '';

  const emit = (line: string): void => {
    for (let i = 0; i < line.length; i += maxLineLength) {
      onLine(line.slice(i, i + maxLineLength));
    }
    if (line.length === 0) onLine('');
  };

  return {
    push(chunk: string): void {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, idx);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        buffer = buffer.slice(idx + 1);
        emit(line);
      }
      while (buffer.length >= maxLineLength) {
        onLine(buffer.slice(0, maxLineLength));
        buffer = buffer.slice(maxLineLength);
      }
    },

    flush(): void {
      if (buffer.length === 0) return;
      const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      buffer = '';
      emit(line);
    },
  };
}
