import type Omegga from '@omegga/server';
import 'colors';
import EventEmitter from 'node:events';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRouter } from '.';
import type Database from '../database';
import { getContextDeps, setContextDeps, type Context } from '../trpc';

vi.mock('@/logger', () => ({
  default: {
    verbose: () => {},
    log: () => {},
    errorp: () => {},
    logp: () => {},
  },
}));

const PLAYER = '01234567-89ab-cdef-0123-456789abcdef';

const WORLDS = ['Plate Town.brdb', 'maps/City.brdb', 'a.brdb.brdb'];

const caller = appRouter.createCaller({
  user: { username: 'boss', isOwner: true },
  log: () => {},
  error: () => {},
} as unknown as Context);

/** what reached omegga: the method and the name it was given */
let calls: [string, unknown][];
let lines: string[];
/** the messages the web chat keeps */
let chats: string[];

beforeEach(() => {
  calls = [];
  lines = [];
  chats = [];
  const takes = (method: string, answer: unknown) => (name: unknown) => {
    calls.push([method, name]);
    return answer;
  };
  const omegga = Object.assign(new EventEmitter(), {
    Console: { Chat: { Command: 'Chat.Command' } },
    players: [{ id: PLAYER, name: 'Cake' }],
    getNameCache: () => ({ savedPlayerNames: { [PLAYER]: 'Cake' } }),
    getBanList: () => ({ banList: { [PLAYER]: { created: '', expires: '' } } }),
    getWorldRevisions: takes('revisions', Promise.resolve([])),
    getWorldPath: takes('meta', undefined),
    loadWorld: takes('load', Promise.resolve(true)),
    loadWorldRevision: takes('loadRevision', Promise.resolve(true)),
    setActiveWorld: takes('use', true),
    createEmptyWorld: takes('create', Promise.resolve(true)),
    saveWorldAs: takes('saveAs', Promise.resolve(true)),
    saveWorld: takes('save', Promise.resolve(true)),
    broadcast: takes('broadcast', undefined),
    worldPath: join(process.cwd(), 'Worlds'),
    getWorlds: () => WORLDS.map(w => join(process.cwd(), 'Worlds', w)),
    writeln(line: string) {
      lines.push(line);
      setImmediate(() => {
        omegga.emit('leave', { id: PLAYER });
        database.emit('update.bans');
      });
    },
  });
  const database = Object.assign(new EventEmitter(), {
    upsertBanHistory: () => {},
    upsertKickHistory: () => {},
    addChatLog: async (_action: string, _user: unknown, message: string) => {
      chats.push(message);
      return { message };
    },
  });
  setContextDeps({
    omegga: omegga as unknown as Omegga,
    database: database as unknown as Database,
  });
});

const ROUTES: [string, (world: string) => Promise<unknown>][] = [
  ['revisions', world => caller.world.revisions({ world })],
  ['meta', world => caller.world.meta({ world })],
  ['load', world => caller.world.load({ world })],
  ['loadRevision', world => caller.world.load({ world, revision: 2 })],
  ['use', world => caller.world.use({ world })],
  ['create', name => caller.world.create({ name })],
  ['saveAs', name => caller.world.save({ name })],
];

describe('world names', () => {
  it.each(ROUTES)('%s refuses what could end the argument', async (_, run) => {
    for (const name of [
      'x" Plate\nSay hi\n"',
      'a"b',
      'a\nb',
      'a\rb',
      'a\0b',
      'a\x7fb',
      'a\u0085b',
      'a\u2028b',
    ])
      await expect(run(name)).rejects.toThrow(
        'World names cannot have double quotes, line breaks, or other control characters',
      );
    expect(calls).toEqual([]);
  });

  it.each(ROUTES)('%s refuses to leave the worlds folder', async (_, run) => {
    for (const name of [
      '../outside',
      'a/../../b',
      '..\\outside',
      '..',
      '/outside',
      'C:/outside',
    ])
      await expect(run(name)).rejects.toThrow(
        'World names cannot lead out of the worlds folder',
      );
    expect(calls).toEqual([]);
  });

  it.each(ROUTES)('%s takes ordinary names', async (method, run) => {
    const names = [
      'My World',
      "Cake's (v1.2) & more, 50%",
      'maps/Город_7',
      '街',
      'wait...what',
    ];
    for (const name of names) await run(name);
    expect(calls).toEqual(names.map(name => [method, name]));
  });

  it('lists names that every route takes back', async () => {
    const names = await caller.world.list();
    expect(names).toEqual(['Plate Town', 'maps/City', 'a.brdb']);
    for (const world of names) await caller.world.load({ world });
    expect(calls).toEqual(names.map(name => ['load', name]));
  });

  it('still saves the current world and clears the default without a name', async () => {
    expect(await caller.world.save()).toBe(true);
    expect(await caller.world.save({})).toBe(true);
    expect(await caller.world.use({})).toBe(true);
    expect(calls).toEqual([
      ['save', undefined],
      ['save', undefined],
      ['use', null],
    ]);
  });
});

describe('chat messages', () => {
  it('are cut to what the game takes, in the web chat too', async () => {
    await caller.chat.send('hello');
    await caller.chat.send('_'.repeat(140));
    const [short, long] = calls.map(([, line]) => String(line));
    expect(short).toMatch(/: hello"$/);
    expect(long.length).toBeLessThan(512);
    expect(long.length).toBeGreaterThan(490);
    expect(chats[0]).toBe('hello');
    expect(chats[1]).toMatch(/^_{80,139}$/);
    expect(long.split('&und;')).toHaveLength(chats[1].length + 1);
  });
});

describe('ban and kick reasons', () => {
  const reason = 'be\rnice\r\nor "else"\nok\u2028\0';
  it('are not cut in the middle of an emoji', async () => {
    await caller.chat.send('a'.repeat(139) + '\u{1f682}');
    expect(chats).toEqual(['a'.repeat(139)]);
  });

  it('stay on one line of the console', async () => {
    await caller.player.ban({ id: PLAYER, reason });
    await caller.player.kick({ id: PLAYER, reason });
    expect(lines).toEqual([
      `Chat.Command /Ban "${PLAYER}" -1 "be nice or 'else' ok "`,
      `Chat.Command /Kick "${PLAYER}" "be nice or 'else' ok "`,
    ]);
  });
});

describe('a player omegga has not seen', () => {
  const STRANGER = '76543210-89ab-cdef-0123-456789abcdef';
  it('can be banned and unbanned', async () => {
    const ban = {
      created: '2020.01.01-00.00.00',
      expires: '2020.01.02-00.00.00',
    };
    getContextDeps().omegga.getBanList = (() => ({
      banList: { [STRANGER]: ban },
    })) as unknown as Omegga['getBanList'];
    await caller.player.ban({ id: STRANGER, reason: 'rude' });
    await caller.player.unban({ id: STRANGER });
    expect(lines).toEqual([
      `Chat.Command /Ban "${STRANGER}" -1 "rude"`,
      `Chat.Command /Unban "${STRANGER}"`,
    ]);
  });
});
