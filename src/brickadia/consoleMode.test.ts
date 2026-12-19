import { describe, expect, it } from 'vitest';
import { resolveConsoleMode } from './server';

const has = () => true;
const hasNot = () => false;

describe('resolveConsoleMode', () => {
  it('picks the remote console when the binary has it', () => {
    expect(resolveConsoleMode(undefined, has, false)).toBe('remote');
    expect(resolveConsoleMode('auto', has, true)).toBe('remote');
  });

  it('falls back to stdio on Linux only', () => {
    expect(resolveConsoleMode('auto', hasNot, false)).toBe('stdio');
    expect(() => resolveConsoleMode('auto', hasNot, true)).toThrow(
      /no remote console/,
    );
  });

  it('honors an explicit setting without reading the binary', () => {
    const unread = () => {
      throw new Error('read the binary');
    };
    expect(resolveConsoleMode('remote', unread, true)).toBe('remote');
    expect(resolveConsoleMode('stdio', unread, false)).toBe('stdio');
    expect(() => resolveConsoleMode('stdio', unread, true)).toThrow(
      /does not work on Windows/,
    );
  });
});
