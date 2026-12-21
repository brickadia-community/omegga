import { IS_WINDOWS } from '@/softconfig';
import { type IConfig } from '@config/types';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeListing } from './config';

const SECTION =
  '[Server__BP_ServerSettings_General_C BP_ServerSettings_General_C]';
const COLOR = '[Server__BRServerSettings_Color BRServerSettings_Color]';

describe('writeListing', () => {
  let dir: string;
  let settings: string;
  const config = (publiclyListed?: boolean) =>
    ({ server: { port: 7777, publiclyListed } }) as IConfig;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omegga-listing-'));
    settings = path.join(
      dir,
      'Saved',
      IS_WINDOWS ? 'Config/WindowsServer' : 'Config/LinuxServer',
      'GameUserSettings.ini',
    );
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const write = (text: string) => {
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, text);
  };
  const read = () => fs.readFileSync(settings, 'utf8');

  it('creates the settings file with the listing when there is none', () => {
    writeListing(dir, config(false));
    expect(read()).toBe(`${SECTION}\nbPubliclyListed=False\n`);
  });

  it("adds the section and keeps the game's other settings", () => {
    write(`;METADATA=(Diff=true, UseCommands=true)\r\n${COLOR}\r\nX=1\r\n`);
    writeListing(dir, config(false));
    expect(read()).toBe(
      `;METADATA=(Diff=true, UseCommands=true)\r\n${COLOR}\r\nX=1\r\n\r\n` +
        `${SECTION}\r\nbPubliclyListed=False\r\n`,
    );
  });

  it('replaces the listing in an existing section and keeps its other values', () => {
    write(
      `${SECTION}\nServerName=Example\nbPubliclyListed=True\nMaxPlayers=20\n\n${COLOR}\nX=1\n`,
    );
    writeListing(dir, config(false));
    expect(read()).toBe(
      `${SECTION}\nServerName=Example\nMaxPlayers=20\nbPubliclyListed=False\n\n${COLOR}\nX=1\n`,
    );
    writeListing(dir, config(true));
    expect(read()).toContain('MaxPlayers=20\nbPubliclyListed=True\n');
    expect(read().match(/bPubliclyListed/g)).toHaveLength(1);
  });

  it('leaves the file alone when the config does not set the listing', () => {
    write(`${COLOR}\nX=1\n`);
    writeListing(dir, config(undefined));
    expect(read()).toBe(`${COLOR}\nX=1\n`);
  });
});
