import { describe, expect, it } from 'vitest';
import { type ConsoleResult } from '@/plugin';
import { type CapturedOutput } from '@brickadia/remoteTransport';
import { PREFAB_VERSION } from './commands';
import LogWrangler, { watchCommand, watchCommandResult } from './logWrangler';
import type Omegga from './server';

/** a wrangler over a remote console that answers each command with `lines` */
function remoteWrangler(answers: Record<string, string[]>) {
  const sent: string[] = [];
  const omegga = {
    consoleMode: 'remote',
    version: PREFAB_VERSION,
    writeln: (cmd: string) => sent.push('writeln ' + cmd),
    execCapture: async (cmd: string): Promise<CapturedOutput> => {
      sent.push(cmd);
      return { status: 0, value: '', lines: answers[cmd] ?? [] };
    },
    getPlayer: () => null,
  };
  return { wrangler: new LogWrangler(omegga as unknown as Omegga), sent };
}

const STATUS = [
  'LogConsoleCommands: Server Name: test',
  'LogConsoleCommands: Description: ',
  'LogConsoleCommands: Bricks: 0',
  'LogConsoleCommands: Time: 0m 9s',
  'LogConsoleCommands: Players (0/2):',
  'LogConsoleCommands: * Name | Ping | Time | Roles | Address | ID',
];

describe('watchLogChunk with the remote console', () => {
  it('takes the chunk from the lines the command logged', async () => {
    const { wrangler, sent } = remoteWrangler({ 'br.Server.Status': STATUS });
    const lines = await wrangler.watchLogChunk(
      'br.Server.Status',
      /^LogConsoleCommands: (.+)$/,
      { first: match => match[1].startsWith('Server Name:') },
    );
    // sent once, through execCapture and not the plain console
    expect(sent).toEqual(['br.Server.Status']);
    expect(lines.map(l => l[1])).toEqual(STATUS.map(l => l.slice(20)));
  });

  it('skips lines before the first match and stops at a gap or last', async () => {
    const { wrangler } = remoteWrangler({
      cmd: ['x: 9', 'x: 1', 'x: 2', 'other', 'x: 3'],
      last: ['x: 0', 'x: 1', 'x: 2'],
    });
    const pattern = /^x: (?<index>\d)$/;
    const chunk = await wrangler.watchLogChunk('cmd', pattern, {
      first: m => m[1] === '1',
    });
    expect(chunk.map(m => m[1])).toEqual(['1', '2']);

    const upToLast = await wrangler.watchLogChunk('last', pattern, {
      first: 'index',
      last: m => m[1] === '1',
    });
    expect(upToLast.map(m => m[1])).toEqual(['0', '1']);
  });

  it('waits in the live log for a last line logged after the answer', async () => {
    const { wrangler } = remoteWrangler({ save: ['x: 0'] });
    const pattern = /^x: (?<index>\d)$/;
    const chunk = wrangler.watchLogChunk('save', pattern, {
      first: 'index',
      last: m => m[1] === '3',
      timeoutDelay: 5000,
    });
    const live = (line: string, execution = 0) =>
      wrangler.handleLog(line, { continuation: false, execution });
    // logged by the save's thread in the same read as the answer
    live('x: 1');
    await new Promise(resolve => setTimeout(resolve, 10));
    live('unrelated');
    // another command's output is not part of this chunk
    live('x: 7', 12);
    live('x: 2');
    live('x: 3');
    live('x: 4');
    expect((await chunk).map(m => m[1])).toEqual(['0', '1', '2', '3']);
  });

  it('does not wait when the output already closed the chunk', async () => {
    const { wrangler } = remoteWrangler({ list: ['x: 0', 'x: 1', 'other'] });
    const started = Date.now();
    const chunk = await wrangler.watchLogChunk('list', /^x: (?<index>\d)$/, {
      first: 'index',
      last: m => m[1] === '9',
      timeoutDelay: 5000,
    });
    expect(chunk.map(m => m[1])).toEqual(['0', '1']);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('builds a log array from GetAll output', async () => {
    const state = (i: number, field: string, value: string) =>
      `${i}) BRPlayerState /Game/Maps/Plate/Plate.Plate:PersistentLevel.BRPlayerState_${i}.${field} = ${value}`;
    const { wrangler } = remoteWrangler({
      'GetAll BRPlayerState Name': [
        state(0, 'Name', 'a'),
        '\t0: x',
        '\t1: y',
        state(1, 'Name', 'b'),
      ],
    });
    const array = await wrangler.watchLogArray(
      'GetAll BRPlayerState Name',
      /^(?<index>\d+)\) BRPlayerState .+\.Name = (?<name>.+)$/,
      /^\t(?<i>\d+): (?<value>.+)$/,
    );
    expect(array).toEqual([
      {
        item: expect.objectContaining({ name: 'a' }),
        members: [
          expect.objectContaining({ value: 'x' }),
          expect.objectContaining({ value: 'y' }),
        ],
      },
      { item: expect.objectContaining({ name: 'b' }), members: [] },
    ]);
  });

  it('builds the team member array the minigame getters read', async () => {
    // the commandInjector patterns, over the game's GetAll output
    const level = '/Game/Maps/Plate/Plate.Plate:PersistentLevel';
    const team = (i: number, id: number) =>
      `${i}) BRGameModeTeam ${level}.BRGameModeTeam_${id}.MemberStates =`;
    const member = (i: number, id: number) =>
      `\t${i}: BP_PlayerState_C'${level}.BP_PlayerState_C_${id}'`;
    const { wrangler, sent } = remoteWrangler({
      'GetAll BRGameModeTeam MemberStates': [
        team(0, 2147479402),
        member(0, 2147482378),
        member(1, 2147482377),
        team(1, 2147479401),
      ],
    });
    const array = await wrangler.watchLogArray(
      'GetAll BRGameModeTeam MemberStates',
      /^(?<index>\d+)\) BRGameModeTeam (.+):PersistentLevel\.(?<team>BRGameModeTeam_\d+)\.MemberStates =$/,
      /^\t(?<index>\d+): .*?BP_PlayerState_C'(.+):PersistentLevel\.(?<state>BP_PlayerState_C_\d+)'$/,
    );
    expect(sent).toEqual(['GetAll BRGameModeTeam MemberStates']);
    expect(
      array.map(({ item, members }) => [item.team, members.map(m => m.state)]),
    ).toEqual([
      [
        'BRGameModeTeam_2147479402',
        ['BP_PlayerState_C_2147482378', 'BP_PlayerState_C_2147482377'],
      ],
      ['BRGameModeTeam_2147479401', []],
    ]);
  });

  it('is empty when the command fails to send', async () => {
    const wrangler = new LogWrangler({
      consoleMode: 'remote',
      execCapture: () => Promise.reject(new Error('not connected')),
    } as unknown as Omegga);
    expect(await wrangler.watchLogChunk('cmd', /x/)).toEqual([]);
  });
});

describe('addMatcher', () => {
  it('stops calling a matcher once it is removed', () => {
    const { wrangler } = remoteWrangler({});
    const seen: string[] = [];
    const remove = wrangler.addMatcher(/^a: (.+)$/, m => seen.push(m[1]));
    const other = wrangler.addMatcher(/^a: (.+)$/, m =>
      seen.push('other ' + m[1]),
    );
    wrangler.callback('a: 1');
    remove?.();
    wrangler.callback('a: 2');
    // removing it twice leaves the others in place
    remove?.();
    wrangler.callback('a: 3');
    other?.();
    wrangler.callback('a: 4');
    expect(seen.sort()).toEqual(['1', 'other 1', 'other 2', 'other 3']);
  });
});

/**
 * An omegga for watchCommand: with the remote console each command answers
 * with its entry in `answers`; with stdio, writeln logs `stdout`'s lines for
 * that command.
 */
function commandOmegga(
  consoleMode: 'remote' | 'stdio',
  {
    answers = {},
    stdout = {},
  }: {
    answers?: Record<string, Partial<ConsoleResult>>;
    stdout?: Record<string, string[]>;
  },
) {
  const sent: string[] = [];
  const omegga = {
    consoleMode,
    version: PREFAB_VERSION,
    writeln: (cmd: string) => {
      sent.push('writeln ' + cmd);
      for (const line of stdout[cmd] ?? [])
        setTimeout(() => wrangler.callback(line), 1);
    },
    execCommand: async (cmd: string): Promise<ConsoleResult> => {
      sent.push(cmd);
      return { status: 'ok', value: '', lines: [], ...answers[cmd] };
    },
    getPlayer: () => null,
  };
  const wrangler = new LogWrangler(omegga as unknown as Omegga);
  const target = Object.assign(omegga, { addWatcher: wrangler.addWatcher });
  return { omegga: target, wrangler, sent };
}

const SAVED = 'LogBRWorldManager: World files saved after 0.0 seconds.';
const PREFIX = '[2026.11.26-21.32.58:497][321]';
/** saveWorld's pattern */
const saveResult = (_line: string, match: RegExpMatchArray | null) => {
  if (match?.groups?.generator !== 'LogBRWorldManager') return;
  if (match.groups.data.startsWith('World files saved')) return { res: true };
  if (match.groups.data.startsWith('Error:')) return { res: false };
};

describe('watchCommand', () => {
  const LEADERBOARD =
    'LogConsoleCommands: 00000000-0000-4000-8000-000000000001 leaderboard value 0 = 7';
  const pattern = /leaderboard value 0 = (?<score>\d+)$/;

  it('matches the lines the command logged with the remote console', async () => {
    const { omegga, sent } = commandOmegga('remote', {
      answers: { print: { lines: ['LogConsoleCommands: other', LEADERBOARD] } },
    });
    const [match] = await watchCommand(omegga, 'print', pattern, {
      timeoutDelay: 1000,
    });
    expect(match.groups?.score).toBe('7');
    expect(sent).toEqual(['print']);
  });

  it('rejects at once when the command logged no match', async () => {
    const { omegga } = commandOmegga('remote', {
      answers: {
        print: { status: 'failed', value: 'Command not recognized.' },
      },
    });
    const started = Date.now();
    await expect(
      watchCommand(omegga, 'print', pattern, { timeoutDelay: 5000 }),
    ).rejects.toThrow(/no output of print matched/);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('writes the command and watches the log with stdio', async () => {
    const { omegga, sent } = commandOmegga('stdio', {
      stdout: { print: [PREFIX + LEADERBOARD] },
    });
    const [match] = await watchCommand(omegga, 'print', pattern, {
      timeoutDelay: 1000,
    });
    expect(match.groups?.score).toBe('7');
    expect(sent).toEqual(['writeln print']);
  });
});

describe('watchCommandResult', () => {
  it('waits for a result logged after the answer with the remote console', async () => {
    const { omegga, wrangler, sent } = commandOmegga('remote', {});
    // the save completes after the command answers, untagged
    setTimeout(() => wrangler.callback(SAVED), 20);
    const [match] = await watchCommandResult(omegga, 'save', saveResult, {
      timeoutDelay: 2000,
    });
    expect(match).toEqual({ res: true });
    expect(sent).toEqual(['save']);
  });

  it('resolves with no match at once on a failed answer', async () => {
    const { omegga, wrangler } = commandOmegga('remote', {
      answers: { save: { status: 'failed', value: 'Command not recognized.' } },
    });
    const started = Date.now();
    expect(
      await watchCommandResult(omegga, 'save', saveResult, {
        timeoutDelay: 5000,
      }),
    ).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
    // the settled watcher takes no later line
    wrangler.callback(SAVED);
  });

  it('takes an error in the command lines as the result', async () => {
    const { omegga } = commandOmegga('remote', {
      answers: {
        save: {
          lines: ['LogBRWorldManager: Error: World already exists'],
        },
      },
    });
    expect(
      await watchCommandResult(omegga, 'save', saveResult, {
        timeoutDelay: 5000,
      }),
    ).toEqual([{ res: false }]);
  });

  it('rejects when no result arrives in time', async () => {
    const { omegga } = commandOmegga('remote', {});
    await expect(
      watchCommandResult(omegga, 'save', saveResult, { timeoutDelay: 30 }),
    ).rejects.toBe('timed out');
  });

  it('writes the command and watches the log with stdio', async () => {
    const { omegga, sent } = commandOmegga('stdio', {
      stdout: { save: [PREFIX + SAVED] },
    });
    expect(
      await watchCommandResult(omegga, 'save', saveResult, {
        timeoutDelay: 1000,
      }),
    ).toEqual([{ res: true }]);
    expect(sent).toEqual(['writeln save']);
  });
});
