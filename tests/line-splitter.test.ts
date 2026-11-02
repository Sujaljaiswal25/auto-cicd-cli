import { describe, it, expect } from 'vitest';
import { createLineSplitter, MAX_LINE_LENGTH } from '../src/utils/line-splitter.js';

function collect(maxLineLength?: number) {
  const lines: string[] = [];
  const splitter = createLineSplitter((line) => lines.push(line), maxLineLength);
  return { lines, splitter };
}

describe('createLineSplitter', () => {
  it('splits a chunk with several lines', () => {
    const { lines, splitter } = collect();
    splitter.push('a\nb\nc\n');
    splitter.flush();
    expect(lines).toEqual(['a', 'b', 'c']);
  });

  it('carries partial lines across chunks', () => {
    const { lines, splitter } = collect();
    splitter.push('hel');
    expect(lines).toEqual([]);
    splitter.push('lo\nwor');
    expect(lines).toEqual(['hello']);
    splitter.push('ld');
    splitter.flush();
    expect(lines).toEqual(['hello', 'world']);
  });

  it('handles \\r\\n, including a \\r\\n split across chunks', () => {
    const { lines, splitter } = collect();
    splitter.push('one\r\ntwo\r');
    splitter.push('\nthree');
    splitter.flush();
    expect(lines).toEqual(['one', 'two', 'three']);
  });

  it('keeps empty lines', () => {
    const { lines, splitter } = collect();
    splitter.push('a\n\nb\n');
    splitter.flush();
    expect(lines).toEqual(['a', '', 'b']);
  });

  it('emits nothing extra on flush when input ends with a newline', () => {
    const { lines, splitter } = collect();
    splitter.push('done\n');
    splitter.flush();
    splitter.flush();
    expect(lines).toEqual(['done']);
  });

  it('caps a long line without newline at the max length', () => {
    const { lines, splitter } = collect(10);
    splitter.push('abcdefghij');
    expect(lines).toEqual(['abcdefghij']);
    splitter.push('klmnopqrstuv');
    expect(lines).toEqual(['abcdefghij', 'klmnopqrst']);
    splitter.flush();
    expect(lines).toEqual(['abcdefghij', 'klmnopqrst', 'uv']);
  });

  it('splits an over-long complete line into capped pieces', () => {
    const { lines, splitter } = collect(4);
    splitter.push('abcdefghij\n');
    expect(lines).toEqual(['abcd', 'efgh', 'ij']);
  });

  it('defaults to a 64 KB cap', () => {
    expect(MAX_LINE_LENGTH).toBe(64 * 1024);
    const { lines, splitter } = collect();
    splitter.push('x'.repeat(MAX_LINE_LENGTH + 5));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveLength(MAX_LINE_LENGTH);
  });
});
