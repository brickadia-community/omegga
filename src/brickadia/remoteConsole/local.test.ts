import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  binaryHasRemoteConsole,
  parseListeningLine,
  writeConsoleKey,
} from './local';

const NEEDLE = Buffer.from('RemoteConsoleListenAll', 'utf16le');

describe('remote console host helpers', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-rc-local-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const binary = (...parts: Buffer[]) => {
    const file = path.join(dir, 'bin');
    writeFileSync(file, Buffer.concat(parts));
    return file;
  };

  it('finds the UTF-16LE flag name in a binary', () => {
    expect(
      binaryHasRemoteConsole(
        binary(Buffer.alloc(100), NEEDLE, Buffer.alloc(9)),
      ),
    ).toBe(true);
  });

  it('finds it across a read boundary', () => {
    // reads are 4 MiB; put the needle across the first boundary
    const before = Buffer.alloc(4 * 1024 * 1024 - 7);
    expect(binaryHasRemoteConsole(binary(before, NEEDLE))).toBe(true);
  });

  it('is false for builds without it, the ASCII form, and missing files', () => {
    expect(binaryHasRemoteConsole(binary(Buffer.alloc(1000)))).toBe(false);
    expect(
      binaryHasRemoteConsole(binary(Buffer.from('RemoteConsoleListenAll'))),
    ).toBe(false);
    expect(binaryHasRemoteConsole(path.join(dir, 'missing'))).toBe(false);
    expect(binaryHasRemoteConsole(null)).toBe(false);
  });

  it('writes a new 64 hex digit key for each start', () => {
    const saved = path.join(dir, 'Saved');
    const first = writeConsoleKey(saved);
    const file = path.join(saved, 'RemoteConsole', 'key.txt');
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(file, 'utf8')).toBe(first);
    const second = writeConsoleKey(saved);
    expect(second).not.toBe(first);
    expect(readFileSync(file, 'utf8')).toBe(second);
    if (process.platform !== 'win32')
      expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('reads the port from the listening line', () => {
    expect(
      parseListeningLine(
        'LogBRRemoteConsole: Display: Remote console listening on port 41234, for this machine only.',
      ),
    ).toBe(41234);
    expect(parseListeningLine('LogTemp: something else')).toBeNull();
  });

  it('does not take a quoted listening line for the real one', () => {
    for (const line of [
      'LogChat: [SenderId: x] Bob: LogBRRemoteConsole: Display: Remote console listening on port 4444',
      'LogBRRemoteConsole: Display: > br.Chat.Broadcast Remote console listening on port 4444',
      'Remote console listening on port 4444',
    ])
      expect(parseListeningLine(line)).toBeNull();
  });
});
