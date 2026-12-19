/*
  Host-side helpers for a game omegga launches itself: whether the binary has
  the remote console, the key file, and where the instance records live
*/

import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IS_WINDOWS = process.platform === 'win32';

// a launch flag only builds with the remote console know about, stored as a
// UTF-16LE string literal like the version in readBinaryVersion
const REMOTE_CONSOLE_NEEDLE = Buffer.from('RemoteConsoleListenAll', 'utf16le');
const SCAN_CHUNK = 4 * 1024 * 1024;

/**
 * Whether the game binary has the remote console. Reads the file in chunks,
 * so a missing or unreadable binary is simply `false`.
 */
export function binaryHasRemoteConsole(binPath: string | null): boolean {
  if (!binPath) return false;
  let fd: number;
  try {
    fd = openSync(binPath, 'r');
  } catch {
    return false;
  }
  try {
    const overlap = REMOTE_CONSOLE_NEEDLE.length - 1;
    const buf = Buffer.alloc(SCAN_CHUNK + overlap);
    let kept = 0;
    for (;;) {
      const read = readSync(fd, buf, kept, SCAN_CHUNK, null);
      if (read === 0) return false;
      const end = kept + read;
      if (buf.subarray(0, end).includes(REMOTE_CONSOLE_NEEDLE)) return true;
      // keep the tail in case the needle straddles two chunks
      kept = Math.min(overlap, end);
      buf.copy(buf, 0, end - kept, end);
    }
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

/**
 * Write a new random key to `<savedDir>/RemoteConsole/key.txt`, readable only
 * by its owner on Linux (the game rejects other key files there), and return
 * it. The key never goes on the command line, where `ps` would show it.
 */
/** the key file the game reads, under its Saved directory */
export function consoleKeyFile(savedDir: string): string {
  return path.join(savedDir, 'RemoteConsole', 'key.txt');
}

export function writeConsoleKey(savedDir: string): string {
  const key = randomBytes(32).toString('hex');
  const file = consoleKeyFile(savedDir);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, key, { mode: 0o600 });
  // the mode only applies to a new file
  if (!IS_WINDOWS) chmodSync(file, 0o600);
  return key;
}

/**
 * Where running instances write `<pid>.txt`. Always under the user's own
 * directory, not the game's `-UserDir`.
 */
export function instanceRecordDir(): string {
  if (IS_WINDOWS)
    return path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
      'Brickadia',
      'RemoteConsole',
      'instances',
    );
  return path.join(
    os.homedir(),
    '.config',
    'Epic',
    'Brickadia',
    'RemoteConsole',
    'instances',
  );
}

/**
 * the console port in the game's `Remote console listening on port N` line,
 * with or without the `[date][frame]` prefix. Anchored, so a chat message or
 * an echoed command that quotes the line is not taken for it
 */
export function parseListeningLine(line: string): number | null {
  const match = line.match(
    /^(?:\[[^\]]+\]\[[^\]]+\])?LogBRRemoteConsole: (?:\w+: )?Remote console listening on port (\d+)/,
  );
  return match ? Number(match[1]) : null;
}
