import { type IConfig } from '@config/types';
import EventEmitter, { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// vi.mock calls are hoisted above this import
import BrickadiaServer from './server';

const SPAWNED_PID = 40001;
const GAME_PID = 40002;

const fake = vi.hoisted(() => ({
  child: null as null | (EventEmitter & { exitCode: number | null }),
  transport: null as null | { connected: boolean; gamePid: number | null },
}));

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: () => {
      const child = Object.assign(new EventEmitter(), {
        pid: SPAWNED_PID,
        exitCode: null as number | null,
        signalCode: null,
        stdin: Object.assign(new PassThrough(), {
          setDefaultEncoding: () => {},
        }),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => true,
      });
      fake.child = child;
      return child;
    },
    spawnSync: () => ({ status: 0 }),
  };
});

vi.mock('@brickadia/remoteTransport', async () => {
  const { default: Emitter } = await import('node:events');
  class FakeTransport extends Emitter {
    connected = true;
    gamePid: number | null = GAME_PID;
    constructor() {
      super();
      fake.transport = this;
    }
    start = () => Promise.resolve();
    waitClosed = () => Promise.resolve();
    removeRecord = () => {};
    close = () => Promise.resolve();
    offerStdoutLine = () => {};
  }
  return { default: FakeTransport };
});

describe('a launch wrapper that exits before its game', () => {
  let dir: string;
  let server: BrickadiaServer;
  const kill = vi.spyOn(process, 'kill');

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-wrapper-exit-'));
    vi.stubEnv('STEAM_INSTALLS_DIR', path.join(dir, 'steam'));
    vi.stubEnv('BRICKADIA_TOKEN', '');
    kill.mockReset().mockImplementation(() => true);
    server = new BrickadiaServer(path.join(dir, 'data'), {
      server: { port: 7777, console: 'remote', crashreports: true },
    } as IConfig);
    server.start({
      wrappers: [path.join(dir, 'wrap')],
      args: [],
      env: {},
      crashReportsOffBy: [],
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const wrapperExits = () => {
    const closed = once(server, 'closed');
    fake.child!.exitCode = 0;
    fake.child!.emit('exit', 0, null);
    return closed;
  };

  it('kills the game while its console is still connected', async () => {
    await wrapperExits();
    expect(kill).toHaveBeenCalledWith(GAME_PID, 'SIGKILL');
  });

  it('leaves a pid alone once the console has dropped', async () => {
    fake.transport!.connected = false;
    await wrapperExits();
    expect(kill).not.toHaveBeenCalled();
  });

  it('does not kill the spawned process twice when it is the game', async () => {
    fake.transport!.gamePid = SPAWNED_PID;
    await wrapperExits();
    expect(kill).not.toHaveBeenCalled();
  });
});
