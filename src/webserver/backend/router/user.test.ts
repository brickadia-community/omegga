import { mockOmegga } from '@/test/util';
import BetterSqlite3 from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appRouter } from '.';
import Database from '../database';
import {
  DomainLevel,
  EMPTY_PERMISSIONS,
  RootLevel,
  type PermissionSet,
} from '../permissions';
import { ScopeName, type Scope } from '../scopes';
import { setContextDeps, type Context } from '../trpc';

vi.mock('@/logger', () => ({
  default: { verbose: () => {}, errorp: () => {}, logp: () => {} },
}));

const ALL: PermissionSet = { root: RootLevel.All, domains: {}, scopes: {} };
const only = (...scopes: Scope[]): PermissionSet => ({
  root: RootLevel.Off,
  domains: {},
  scopes: Object.fromEntries(scopes.map(s => [s, true])),
});
const USER_DOMAIN: PermissionSet = {
  root: RootLevel.Off,
  domains: { user: DomainLevel.All },
  scopes: {},
};

const NO_RIGHTS = 'cannot modify a user with permissions you do not have';
const NO_RANK = 'cannot modify a user with equal or higher role';

describe('managing other users', () => {
  let sqlite: BetterSqlite3.Database;
  let database: Database;

  beforeEach(() => {
    sqlite = new BetterSqlite3(':memory:');
    const db = drizzle(sqlite);
    migrate(db, {
      migrationsFolder: path.join(__dirname, '../../../db/migrations'),
    });
    const omegga = mockOmegga();
    database = new Database({ port: 7777 }, omegga, sqlite, db);
    // the hash itself isn't under test, and bcrypt is slow on purpose
    database.hash = async password => `hash of ${password}`;
    setContextDeps({ database, omegga });
  });

  afterEach(() => {
    sqlite.close();
  });

  const addUser = async (
    username: string,
    permissions = EMPTY_PERMISSIONS,
    roles: string[] = [],
  ) => {
    const user = await database.createUser(username, 'old');
    await database.setUserPermissions(username, permissions);
    for (const role of roles) database.addUserRole(user!.id, role);
  };

  const as = async (username: string) => {
    const user = (await database.findUserByUsername(username))!;
    const ctx = { user, log: () => {}, error: () => {} };
    return appRouter.createCaller(ctx as unknown as Context).user;
  };

  /** every way one user can act on another, and what each answers */
  const actOn = async (actor: string, username: string, roleId: string) => {
    const user = await as(actor);
    const { permissions } = (await database.findUserByUsername(username))!;
    return {
      permissions: await user.permissions({
        username,
        permissions: permissions as Parameters<
          typeof user.permissions
        >[0]['permissions'],
      }),
      grantRole: await user.grantRole({ username, roleId }),
      revokeRole: await user.revokeRole({ username, roleId }),
      resetMfa: await user.resetMfa({ username }),
      passwd: await user.passwd({ username, password: 'new' }),
      ban: await user.ban({ username, banned: true }),
      delete: await user.delete({ username }),
    };
  };
  const every = (answer: string) => ({
    permissions: answer,
    grantRole: answer,
    revokeRole: answer,
    resetMfa: answer,
    passwd: answer,
    ban: answer,
    delete: answer,
  });

  it('refuses a user whose own permissions go past the actor', async () => {
    const low = await database.createRole('Low', '', EMPTY_PERMISSIONS);
    const mod = await database.createRole('Mod', '', USER_DOMAIN);
    await database.reorderRoles([{ id: mod.id, order: 5 }]);
    await addUser('helper', EMPTY_PERMISSIONS, [mod.id]);
    await addUser('admin', ALL);

    expect(await actOn('helper', 'admin', low.id)).toEqual(every(NO_RIGHTS));
    const admin = await database.findUserByUsername('admin');
    expect(admin).toMatchObject({ hash: 'hash of old', roles: [] });
    expect(admin!.isBanned).toBeFalsy();
  });

  it('refuses a user whose lower role grants more than the actor has', async () => {
    const strong = await database.createRole('Strong', '', ALL);
    const mod = await database.createRole('Mod', '', USER_DOMAIN);
    await database.reorderRoles([{ id: mod.id, order: 5 }]);
    await addUser('helper', EMPTY_PERMISSIONS, [mod.id]);
    await addUser('admin', EMPTY_PERMISSIONS, [strong.id]);

    const user = await as('helper');
    expect(await user.passwd({ username: 'admin', password: 'new' })).toBe(
      NO_RIGHTS,
    );
    expect(await user.resetMfa({ username: 'admin' })).toBe(NO_RIGHTS);
  });

  it('refuses a user of equal or higher role, whatever they can do', async () => {
    const low = await database.createRole('Low', '', EMPTY_PERMISSIONS);
    const mod = await database.createRole('Mod', '', USER_DOMAIN);
    await database.reorderRoles([{ id: mod.id, order: 5 }]);
    await addUser('helper', EMPTY_PERMISSIONS, [mod.id]);
    await addUser('peer', EMPTY_PERMISSIONS, [low.id, mod.id]);

    expect(await actOn('helper', 'peer', low.id)).toEqual(every(NO_RANK));
    expect((await database.findUserByUsername('peer'))!.roles).toEqual([
      low.id,
      mod.id,
    ]);
  });

  it('lets a moderator manage a lower user with equal or fewer permissions', async () => {
    const low = await database.createRole('Low', '', EMPTY_PERMISSIONS);
    const mod = await database.createRole('Mod', '', USER_DOMAIN);
    await database.reorderRoles([{ id: mod.id, order: 5 }]);
    await addUser('helper', EMPTY_PERMISSIONS, [mod.id]);
    await addUser('fresh');
    await addUser('junior', only(ScopeName.UserBan), [low.id]);

    expect(await actOn('helper', 'fresh', low.id)).toEqual(every(''));
    expect(await actOn('helper', 'junior', low.id)).toEqual(every(''));
  });

  it('counts permissions both sides have from the defaults', async () => {
    await database.setDefaultPermissions(only(ScopeName.ChatSend));
    await addUser('helper', USER_DOMAIN);
    await addUser('fresh');
    const user = await as('helper');
    expect(await user.passwd({ username: 'fresh', password: 'new' })).toBe('');
  });

  it('leaves owners in full control, and out of reach', async () => {
    const low = await database.createRole('Low', '', ALL);
    await database.createAdminUser('boss', 'old');
    await addUser('admin', ALL, [low.id]);
    await addUser('other', ALL);

    const other = await as('other');
    expect(await other.passwd({ username: 'boss', password: 'new' })).toBe(
      'cannot modify the owner',
    );
    expect(await actOn('boss', 'admin', low.id)).toEqual(every(''));
  });
});
