import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { findHostPrograms, runSandboxedSetup } from './setupScript';

// a real .cmd on PATH, run through the sandbox: cmd.exe must get each
// argument back exactly, with nothing in them run as a command
it.runIf(process.platform === 'win32')(
  'passes arguments to a .cmd verbatim',
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omegga-cmd-'));
    const bin = path.join(root, 'bin');
    const plugin = path.join(root, 'plugin');
    fs.mkdirSync(bin);
    fs.mkdirSync(plugin);
    // prints each argument on its own line, through node, so cmd's own
    // echo quirks don't get in the way
    fs.writeFileSync(
      path.join(bin, 'argecho.cmd'),
      `@"${process.execPath}" -e "for (const a of process.argv.slice(1)) console.log('[' + a + ']')" %*\r\n`,
    );
    const args = ['a b', '&calc', '%PATH%', '"q"', 'x^y', 'pipe|more', 'end'];
    fs.writeFileSync(
      path.join(plugin, 'setup.sh'),
      `argecho ${args.map(a => `'${a}'`).join(' ')} > out.txt\n`,
    );
    const programs = findHostPrograms({ PATH: bin, PATHEXT: '.CMD' }, 'win32');
    const result = await runSandboxedSetup(plugin, { programs });
    const out = fs.readFileSync(path.join(plugin, 'out.txt'), 'utf8');
    fs.rmSync(root, { recursive: true, force: true });
    expect(result.exitCode).toBe(0);
    expect(out.trim().split(/\r?\n/)).toEqual(args.map(a => `[${a}]`));
  },
);
