import { IS_WINDOWS } from '@/softconfig';
import { type IConfig } from '@config/types';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BrickadiaServer, {
  hideLaunchSecrets,
  linuxCommandLine,
  windowsCommandLine,
} from './server';

describe('windowsCommandLine', () => {
  it('keeps each plugin arg one argument', () => {
    expect(
      windowsCommandLine(
        ['C:\\Program Files\\wrap.exe', 'C:\\steam\\Brickadia.exe'],
        ['-World="My World"', '-NotInstalled', '-a -b'],
        [
          '-Mods=C:\\my plugins\\mods',
          'C:\\my plugins\\x',
          '-plain',
          '-Quoted="a b"',
        ],
      ),
    ).toEqual([
      '"C:\\Program Files\\wrap.exe"',
      'C:\\steam\\Brickadia.exe',
      // omegga's game arguments and server.launchArgs go on as written
      '-World="My World"',
      '-NotInstalled',
      '-a -b',
      '-Mods="C:\\my plugins\\mods"',
      '"C:\\my plugins\\x"',
      '-plain',
      '-Quoted="a b"',
    ]);
  });
});

describe('linuxCommandLine', () => {
  it('leaves the quoting of values with spaces to the game', () => {
    expect(
      linuxCommandLine(
        ['/steam/BrickadiaServer'],
        [
          '-World="Main world"',
          '-UserDir="/srv/my server/data"',
          '-port="7777"',
          '-NotInstalled',
          '-RemoteConsolePort=0',
        ],
        ['-a -b="c d"'],
        ['-Quoted="a b"', '-Mods=/my plugins/mods'],
      ),
    ).toEqual([
      '--output=L',
      '--',
      '/steam/BrickadiaServer',
      '-World=Main world',
      '-UserDir=/srv/my server/data',
      '-port=7777',
      '-NotInstalled',
      '-RemoteConsolePort=0',
      // server.launchArgs and plugin args go on as written
      '-a -b="c d"',
      '-Quoted="a b"',
      '-Mods=/my plugins/mods',
    ]);
  });
});

describe('hideLaunchSecrets', () => {
  it('hides account values, quoted or not', () => {
    expect(
      hideLaunchSecrets([
        '-Token=abc123',
        '-User="player@example.com"',
        '-Password=two words',
        '-port=7777',
        '-x -Cookie=k=v -token="q r" -y',
      ]),
    ).toBe(
      '-Token=<hidden> -User=<hidden> -Password=<hidden> -port=7777 ' +
        '-x -Cookie=<hidden> -token=<hidden> -y',
    );
  });
});

describe('BrickadiaServer.start', () => {
  let dir: string;
  let server: BrickadiaServer;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-start-'));
    vi.stubEnv('STEAM_INSTALLS_DIR', path.join(dir, 'steam'));
    vi.stubEnv('BRICKADIA_TOKEN', '');
    server = new BrickadiaServer(path.join(dir, 'data'), {
      server: {
        port: 7777,
        // Windows only has the remote console
        console: IS_WINDOWS ? 'remote' : 'stdio',
        crashreports: true,
      },
    } as IConfig);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const closes = () => {
    const closed = once(server, 'closed');
    server.start();
    return closed;
  };

  it('closes when the game binary is missing', async () => {
    await closes();
    expect(server.pid).toBeNull();
  });

  it('closes when the game binary cannot be run', async () => {
    const binary = server.getGameBinaryPath()!;
    mkdirSync(path.dirname(binary), { recursive: true });
    writeFileSync(binary, 'not a program');
    await closes();
    expect(server.pid).toBeNull();
  });
});
