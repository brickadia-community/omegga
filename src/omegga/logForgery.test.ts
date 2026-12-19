import { type LogLineInfo } from '@/plugin';
import { type LogFrame, Verbosity } from '@brickadia/remoteConsole';
import { logFrameLines } from '@brickadia/remoteTransport';
import Terminal from '@cli/terminal';
import EventEmitter from 'node:events';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { PREFAB_VERSION, resolveConsoleCommands } from './commands';
import { StdoutLineTracker } from './logLine';
import LogWrangler from './logWrangler';
import MATCHERS from './matchers';
import Player from './player';
import Omegga, { isCrashLine } from './server';

// every name and id here is made up
const LEVEL = '/Game/Maps/Plate/Plate.Plate:PersistentLevel';
const PREFIX = '[2026.01.02-03.04.05:678][ 42]';
const ATTACKER = {
  id: 'aaaaaaaa-0000-4000-8000-00000000000a',
  name: 'test_attacker',
  displayName: 'Test Attacker',
  controller: 'BP_PlayerController_C_100',
  state: 'BP_PlayerState_C_100',
  raw: () => [],
};
const ADMIN = {
  id: 'bbbbbbbb-0000-4000-8000-00000000000b',
  name: 'test_admin',
  displayName: 'Test Admin',
  controller: 'BP_PlayerController_C_200',
  state: 'BP_PlayerState_C_200',
  raw: () => [],
};
const NEWCOMER_ID = 'cccccccc-0000-4000-8000-00000000000c';
const ADMIN_PAWN = 'BP_FigureV2_C_200';

type Line = [line: string, info: LogLineInfo];

const chatFrom = (p: { id: string; displayName: string }, text: string) =>
  `[SenderId: ${p.id}] ${p.displayName}: ${text}`;

/** stdout lines, with what the stdio console knows about each */
function stdout(lines: string[]): Line[] {
  const tracker = new StdoutLineTracker();
  tracker.info(PREFIX + 'LogInit: the game has started');
  return lines.map(line => [line, tracker.info(line)]);
}

const frame = (
  category: string,
  execution: number,
  message: string,
  verbosity: number = Verbosity.Log,
): LogFrame => ({ line: 0, execution, verbosity, category, message });

/** remote console lines, as the transport hands them on */
const remote = (frames: LogFrame[]): Line[] =>
  frames.flatMap(f =>
    logFrameLines(f).map(({ line, info }): Line => [line, info]),
  );

/**
 * Every way text a player (or another tool) controls reaches omegga: each
 * turns a list of fake log lines into the lines omegga gets
 */
const FORMATS: [string, (payload: string[]) => Line[]][] = [
  [
    'stdout, inside chat',
    payload =>
      stdout(payload.map(p => PREFIX + 'LogChat: ' + chatFrom(ATTACKER, p))),
  ],
  [
    'stdout, after a line break in chat',
    payload =>
      stdout([PREFIX + 'LogChat: ' + chatFrom(ATTACKER, 'hi'), ...payload]),
  ],
  [
    'remote console, inside chat',
    payload =>
      remote(payload.map(p => frame('LogChat', 0, chatFrom(ATTACKER, p)))),
  ],
  [
    'remote console, after a line break in chat',
    payload =>
      remote([
        frame('LogChat', 0, chatFrom(ATTACKER, ['hi', ...payload].join('\n'))),
      ]),
  ],
  [
    'remote console, as a broadcast',
    payload => remote(payload.map(p => frame('LogChat', 4, p))),
  ],
  [
    'remote console, after a line break in a broadcast',
    payload => remote([frame('LogChat', 4, ['hi', ...payload].join('\n'))]),
  ],
  [
    "remote console, in another tool's echoed command",
    payload =>
      remote(
        payload.map(p =>
          frame(
            'LogBRRemoteConsole',
            0,
            `> br.Chat.Broadcast ${p}`,
            Verbosity.Display,
          ),
        ),
      ),
  ],
  [
    "remote console, after a line break in another tool's echoed command",
    payload =>
      remote([
        frame(
          'LogBRRemoteConsole',
          0,
          `> br.Chat.Broadcast "hi\n${payload.join('\n')}"`,
          Verbosity.Display,
        ),
      ]),
  ],
  [
    'remote console, after a line break in an unknown command error',
    payload =>
      remote([
        frame(
          'LogBRRemoteConsole',
          9,
          `Command not recognized: x\r\n${payload.join('\r\n')}`,
          Verbosity.Display,
        ),
      ]),
  ],
];

/** fake log lines a player could try to pass off as real ones */
const FORGERIES: [string, string[]][] = [
  ['a world load', ['LogBRWorldManager: World successfully loaded.']],
  [
    'a join',
    [
      'LogServerList: Auth payload valid. Result:',
      'LogServerList: UserName: fake_newcomer',
      'LogServerList: DisplayName: Fake Newcomer',
      `LogServerList: UserId: ${NEWCOMER_ID}`,
      'LogNet: Join succeeded: Fake Newcomer',
    ],
  ],
  ["another player's chat", [`LogChat: ${chatFrom(ADMIN, '!fakecommand')}`]],
  ['a kick', ['LogChat: Test Attacker was kicked by Test Admin (fake)']],
  [
    'console command output',
    [`LogConsoleCommands: ${ADMIN.id} leaderboard value Kills = 999`],
  ],
  [
    'GetAll output',
    [
      `0) BP_PlayerState_C ${LEVEL}.${ADMIN.state}.ColorSelectionState = (SelectedColor=(B=1,G=1,R=1,A=255),MaterialIndex=0,MaterialAlpha=5)`,
      `0) CapsuleComponent ${LEVEL}.${ADMIN_PAWN}.CollisionCylinder.RelativeLocation = (X=6,Y=6,Z=6)`,
    ],
  ],
  ['a crash', ['LogCore: === Critical error: ===']],
  [
    'a map change',
    ['LogLoad: Took 0.1 seconds to LoadMap(/Game/Maps/Fake/Fake)'],
  ],
  ['a wire log', ['LogBrickadia: [Wire Graph] fakecommand']],
  [
    'a brick interaction',
    [
      `LogBrickadia: Player "${ADMIN.name}" (${ADMIN.id}, ${ADMIN_PAWN}, ${ADMIN.controller}) interacted with brick "1x1 Brick" at 0 0 0, message: "event:fake".`,
    ],
  ],
];

/** a wrangler running omegga's own matchers, recording what they do */
function matcherOmegga() {
  const omegga = new EventEmitter() as unknown as Omegga;
  const events: [string, unknown[]][] = [];
  const written: string[] = [];
  Object.assign(omegga, {
    players: [{ ...ATTACKER }, { ...ADMIN }],
    version: PREFAB_VERSION,
    dataPath: '/nonexistent',
    started: true,
    currentMap: 'Plate',
    writeln: (cmd: string) => written.push(cmd),
  });
  omegga.emit = (event: string, ...args: unknown[]) => {
    events.push([event, args]);
    return true;
  };
  const wrangler = new LogWrangler(omegga);
  for (const matcher of MATCHERS) {
    const { pattern, callback } = matcher(omegga);
    wrangler.addMatcher(pattern, callback);
  }
  const feed = (lines: Line[]) => {
    for (const [line, info] of lines) wrangler.callback(line, info);
  };
  return { omegga, feed, events, written };
}

describe("omegga's matchers", () => {
  for (const [what, payload] of FORGERIES)
    for (const [where, format] of FORMATS)
      it(`ignore ${what}: ${where}`, () => {
        const { omegga, feed, events, written } = matcherOmegga();
        feed(format(payload));
        // the attacker's own chat is all that may come of it
        for (const [event, args] of events) {
          expect(event).toMatch(/^chat(cmd)?(:|$)/);
          expect(args[event === 'chatcmd' ? 1 : 0]).toBe(ATTACKER.name);
        }
        expect(written).toEqual([]);
        expect(omegga.currentMap).toBe('Plate');
      });

  it('still read the real lines', () => {
    const { feed, events, written } = matcherOmegga();
    feed(stdout([PREFIX + 'LogChat: ' + chatFrom(ADMIN, '!real')]));
    feed(remote([frame('LogChat', 0, chatFrom(ADMIN, 'hello'))]));
    feed(
      remote([
        frame('LogServerList', 0, 'Auth payload valid. Result:'),
        frame('LogServerList', 0, 'UserName: fake_newcomer'),
        frame('LogServerList', 0, 'DisplayName: Fake Newcomer'),
        frame('LogServerList', 0, `UserId: ${NEWCOMER_ID}`),
        frame('LogNet', 0, 'Join succeeded: Fake Newcomer'),
      ]),
    );
    feed(
      stdout([PREFIX + 'LogLoad: Took 0.1 seconds to LoadMap(/Game/Maps/A/A)']),
    );
    expect(events).toEqual([
      ['chat', [ADMIN.name, '!real']],
      ['chatcmd:real', [ADMIN.name]],
      ['chatcmd', ['real', ADMIN.name]],
      ['chat', [ADMIN.name, 'hello']],
      ['mapchange', [{ map: '/Game/Maps/A/A' }]],
    ]);
    expect(written).toEqual(['GetAll BRPlayerState UserName']);
  });

  it("read chat up to the sender's display name when it has `: ` in it", () => {
    const { omegga, feed, events } = matcherOmegga();
    omegga.players[0].displayName = 'Test: Attacker';
    feed(
      remote([
        frame(
          'LogChat',
          0,
          chatFrom({ id: ATTACKER.id, displayName: 'Test: Attacker' }, 'hi'),
        ),
      ]),
    );
    expect(events).toEqual([['chat', [ATTACKER.name, 'hi']]]);
  });
});

describe('the join matcher', () => {
  const block = (displayName: string) =>
    remote([
      frame('LogServerList', 0, 'Auth payload valid. Result:'),
      frame('LogServerList', 0, 'UserName: fake_newcomer'),
      frame('LogServerList', 0, `DisplayName: ${displayName}`),
      frame('LogServerList', 0, `UserId: ${NEWCOMER_ID}`),
      frame('LogNet', 0, `Join succeeded: ${displayName}`),
    ]);
  const getAll = (message: string) => remote([frame('None', 5, message)]);
  const STATE = 'BP_PlayerState_C_300';
  const CONTROLLER = 'BP_PlayerController_C_300';

  it('keeps a display name with fake fields in it as the name', () => {
    const { feed, events, written } = matcherOmegga();
    const name = `Fake: UserId: ${ADMIN.id}`;
    feed(block(name));
    feed(
      getAll(`0) BP_PlayerState_C ${LEVEL}.${STATE}.UserName = fake_newcomer`),
    );
    feed(
      getAll(
        `0) BP_PlayerState_C ${LEVEL}.${STATE}.Owner = BP_PlayerController_C'${LEVEL}.${CONTROLLER}'`,
      ),
    );
    expect(written).toEqual([
      'GetAll BRPlayerState UserName',
      `GetAll BRPlayerState Owner Name=${STATE}`,
    ]);
    const [player] = events.find(([event]) => event === 'join')![1] as Player[];
    expect(player).toMatchObject({
      name: 'fake_newcomer',
      displayName: name,
      id: NEWCOMER_ID,
      state: STATE,
      controller: CONTROLLER,
    });
  });

  const FAKE_STATE = `0) BP_PlayerState_C ${LEVEL}.BP_PlayerState_C_666.UserName = fake_newcomer`;
  for (const [where, format] of FORMATS)
    it(`ignores a fake player state while a player joins: ${where}`, () => {
      const { feed, written } = matcherOmegga();
      feed(block('Fake Newcomer'));
      feed(format([FAKE_STATE]));
      expect(written).toEqual(['GetAll BRPlayerState UserName']);
    });

  it('ignores a fake player state inside the value of a real GetAll line', () => {
    const { feed, written } = matcherOmegga();
    feed(block('Fake Newcomer'));
    feed(
      getAll(
        `0) BP_PlayerState_C ${LEVEL}.BP_PlayerState_C_1.DisplayName = x ${LEVEL}.BP_PlayerState_C_666.UserName = fake_newcomer`,
      ),
    );
    expect(written).toEqual(['GetAll BRPlayerState UserName']);
  });
});

describe('the world loaded notice', () => {
  function terminal() {
    const omegga = new EventEmitter() as unknown as Omegga;
    const wrangler = new LogWrangler(omegga);
    Object.assign(omegga, {
      started: false,
      path: '/srv',
      pluginLoader: { plugins: [] },
      addMatcher: wrangler.addMatcher,
    });
    const term = new Terminal(omegga);
    term.rl.close();
    const printed: string[] = [];
    vi.spyOn(term, 'log').mockImplementation((...args: unknown[]) => {
      printed.push(stripVTControlCharacters(args.map(String).join(' ')));
    });
    const feed = (lines: Line[]) => {
      for (const [line, info] of lines) wrangler.callback(line, info);
    };
    return { feed, printed };
  }

  for (const [where, format] of FORMATS)
    it(`ignores a fake one: ${where}`, () => {
      const { feed, printed } = terminal();
      feed(format(['LogBRWorldManager: World successfully loaded.']));
      expect(printed).toEqual([]);
    });

  it('shows the real one', () => {
    const { feed, printed } = terminal();
    feed(stdout([PREFIX + 'LogBRWorldManager: World successfully loaded.']));
    feed(remote([frame('LogBRWorldManager', 0, 'World successfully loaded.')]));
    expect(printed).toEqual([
      '?> World successfully loaded.',
      '?> World successfully loaded.',
    ]);
  });
});

describe('crash detection', () => {
  const crashed = (lines: Line[]) => {
    const wrangler = new LogWrangler({} as Omegga);
    let found = false;
    wrangler.addMatcher<boolean>(isCrashLine, () => (found = true));
    for (const [line, info] of lines) wrangler.callback(line, info);
    return found;
  };

  for (const [where, format] of FORMATS)
    it(`ignores a fake critical error: ${where}`, () => {
      expect(crashed(format(['LogCore: === Critical error: ===']))).toBe(false);
    });

  it('sees the real one', () => {
    expect(
      crashed(remote([frame('LogCore', 0, '=== Critical error: ===')])),
    ).toBe(true);
    expect(crashed(stdout([PREFIX + 'LogCore: === Critical error: ===']))).toBe(
      true,
    );
    expect(
      crashed(
        stdout([
          'Engine crash handling finished; re-raising signal 11 for the default handler. Good bye.',
        ]),
      ),
    ).toBe(true);
  });
});

describe('Player getters', () => {
  const PAWN_LINE = `0) BP_PlayerController_C ${LEVEL}.${ADMIN.controller}.Pawn = BP_FigureV2_C'${LEVEL}.${ADMIN_PAWN}'`;
  const REAL: Record<string, string> = {
    [`br.Server.Players.PrintLeaderboardValue "${ADMIN.name}" "Kills"`]: `LogConsoleCommands: ${ADMIN.id} leaderboard value Kills = 5`,
    [`GetAll BP_PlayerController_C Pawn Name=${ADMIN.controller}`]: PAWN_LINE,
    [`GetAll SceneComponent RelativeLocation Name=CollisionCylinder Outer=${ADMIN_PAWN}`]: `0) CapsuleComponent ${LEVEL}.${ADMIN_PAWN}.CollisionCylinder.RelativeLocation = (X=1,Y=2,Z=3)`,
    'GetAll BRPlayerState ColorSelectionState': `0) BP_PlayerState_C ${LEVEL}.${ADMIN.state}.ColorSelectionState = (SelectedColor=(B=30,G=20,R=10,A=255),MaterialIndex=3,MaterialAlpha=5)`,
    [`GetAll BP_FigureV2_C bIsDead Name=${ADMIN_PAWN}`]: `0) BP_FigureV2_C ${LEVEL}.${ADMIN_PAWN}.bIsDead = True`,
  };
  const FAKE: Record<string, string> = {
    [`br.Server.Players.PrintLeaderboardValue "${ADMIN.name}" "Kills"`]: `LogConsoleCommands: ${ADMIN.id} leaderboard value Kills = 999`,
    [`GetAll SceneComponent RelativeLocation Name=CollisionCylinder Outer=${ADMIN_PAWN}`]: `0) CapsuleComponent ${LEVEL}.${ADMIN_PAWN}.CollisionCylinder.RelativeLocation = (X=6,Y=6,Z=6)`,
    'GetAll BRPlayerState ColorSelectionState': `0) BP_PlayerState_C ${LEVEL}.${ADMIN.state}.ColorSelectionState = (SelectedColor=(B=1,G=1,R=1,A=255),MaterialIndex=0,MaterialAlpha=5)`,
    [`GetAll BP_FigureV2_C bIsDead Name=${ADMIN_PAWN}`]: `0) BP_FigureV2_C ${LEVEL}.${ADMIN_PAWN}.bIsDead = False`,
  };

  /**
   * a player whose game logs a fake answer in a player's text just before
   * the real one: on stdout in the given format, or with the remote
   * console after a line break in the command's own output
   */
  function fakeGame(format: (payload: string[]) => Line[], mode: string) {
    const answer = (cmd: string): Line[] => [
      ...(FAKE[cmd]
        ? mode === 'remote'
          ? remote([frame('None', 7, `0) Something = hi\n${FAKE[cmd]}`)])
          : format([FAKE[cmd]])
        : []),
      ...(mode === 'remote'
        ? remote([
            frame(
              REAL[cmd].startsWith('Log') ? 'LogConsoleCommands' : 'None',
              7,
              REAL[cmd].replace(/^LogConsoleCommands: /, ''),
            ),
          ])
        : stdout([PREFIX + REAL[cmd]])),
    ];
    const omegga = {
      consoleMode: mode,
      version: PREFAB_VERSION,
      Console: resolveConsoleCommands(PREFAB_VERSION),
      writeln(cmd: string) {
        setTimeout(() => {
          for (const [line, info] of answer(cmd)) wrangler.callback(line, info);
        }, 1);
      },
      async execCapture(cmd: string) {
        const lines = answer(cmd);
        return {
          status: 0 as const,
          value: '',
          lines: lines.map(l => l[0]),
          lineInfo: lines.map(l => l[1]),
        };
      },
      async execCommand(cmd: string) {
        return { ...(await this.execCapture(cmd)), status: 'ok' as const };
      },
      getPlayer: (name: string) => (name === ADMIN.name ? player : null),
    };
    const wrangler = new LogWrangler(omegga as unknown as Omegga);
    Object.assign(omegga, {
      addWatcher: wrangler.addWatcher,
      watchLogChunk: wrangler.watchLogChunk,
    });
    const player = new Player(
      omegga as unknown as Omegga,
      ADMIN.name,
      ADMIN.displayName,
      ADMIN.id,
      ADMIN.controller,
      ADMIN.state,
    );
    return { omegga: omegga as unknown as Omegga, player };
  }

  const cases: [string, (payload: string[]) => Line[], string][] = [
    ...FORMATS.filter(([where]) => where.startsWith('stdout')).map(
      ([where, format]): [string, (payload: string[]) => Line[], string] => [
        where,
        format,
        'stdio',
      ],
    ),
    ['remote console, after a line break in the output', () => [], 'remote'],
  ];

  for (const [where, format, mode] of cases)
    it(`read the real answer, not a fake one: ${where}`, async () => {
      const { omegga, player } = fakeGame(format, mode);
      expect(await Player.getLeaderboard(omegga, ADMIN.name, 'Kills')).toBe(5);
      expect(await player.getPosition()).toEqual([1, 2, 3]);
      expect((await player.getPaint())?.color).toEqual([10, 20, 30]);
      expect(await player.isDead(ADMIN_PAWN)).toBe(true);
    });
});
