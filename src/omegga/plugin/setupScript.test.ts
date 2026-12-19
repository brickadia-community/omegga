import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  findHostPrograms,
  type HostRun,
  type HostRunner,
  runSandboxedSetup,
  toHostPath,
} from './setupScript';

const TEMPLATES = path.join(__dirname, '../../../templates');

// the shapes of setup.sh found in real plugins, beside the templates
const REAL_SCRIPTS: Record<string, string> = {
  'bare npm install': 'npm install\n',
  'npm flags': 'npm i --omit=optional\n',
  'strict, cd to script dir, build': `#!/usr/bin/env bash
# comment
set -euo pipefail
cd "$(dirname "$0")"
npm ci --no-audit --no-fund
npm run build
`,
  'strict build then node tool': `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
npm ci --no-audit --no-fund
npm run build
node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tools/fetch-runtime.ts
`,
};

// what PATH holds in these tests, so they don't depend on the machine
const PROGRAMS = new Map([
  ['cargo', '/host/bin/cargo'],
  ['java', '/host/bin/java'],
  ['rm', '/host/bin/rm'],
]);

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omegga-setup-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run setup.sh with host tools recorded instead of run. */
async function record(script: string, exitCodes: Record<string, number> = {}) {
  fs.writeFileSync(path.join(dir, 'setup.sh'), script);
  const runs: HostRun[] = [];
  const runHost: HostRunner = async (run, output) => {
    runs.push(run);
    output.stdout(`ran ${run.command}\n`);
    return exitCodes[run.command] ?? 0;
  };
  const result = await runSandboxedSetup(dir, { runHost, programs: PROGRAMS });
  return { result, runs };
}

describe('toHostPath', () => {
  it('maps the plugin mount and nothing else', () => {
    expect(toHostPath(dir, '/plugin')).toBe(dir);
    expect(toHostPath(dir, '/plugin/a/b')).toBe(path.join(dir, 'a', 'b'));
    expect(toHostPath(dir, '/plugin/a/../b')).toBe(path.join(dir, 'b'));
    expect(toHostPath(dir, '/plugin/../etc')).toBeNull();
    expect(toHostPath(dir, '/tmp')).toBeNull();
    expect(toHostPath(dir, '/pluginx')).toBeNull();
  });

  it('refuses segments Windows would read as more path', () => {
    expect(toHostPath(dir, '/plugin/a\\..\\..\\etc')).toBeNull();
    expect(toHostPath(dir, '/plugin/a\\b')).toBeNull();
    expect(toHostPath(dir, '/plugin/C:/Windows')).toBeNull();
    expect(toHostPath(dir, '/plugin/C:')).toBeNull();
    expect(toHostPath(dir, '/plugin/file.txt:stream')).toBeNull();
  });
});

describe('runSandboxedSetup', () => {
  it.each([
    ['rpc', []],
    ['rust', [['cargo', ['build', '--release']]]],
    ['safe', []],
    ['safe-ts', []],
    ['unsafe', []],
    ['unsafe-ts', []],
  ])('runs the %s template', async (template, expected) => {
    const script = fs.readFileSync(
      path.join(TEMPLATES, template, 'setup.sh'),
      'utf8',
    );
    const { result, runs } = await record(script);
    expect(result.exitCode).toBe(0);
    expect(runs.map(r => [r.command, r.args])).toEqual(expected);
  });

  it('runs npm i in a template plugin that has a package.json', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    const script = fs.readFileSync(
      path.join(TEMPLATES, 'safe', 'setup.sh'),
      'utf8',
    );
    const { result, runs } = await record(script);
    expect(result.exitCode).toBe(0);
    expect(runs).toEqual([{ command: 'npm', args: ['i'], cwd: dir }]);
  });

  it.each([
    ['bare npm install', [['npm', ['install']]]],
    ['npm flags', [['npm', ['i', '--omit=optional']]]],
    [
      'strict, cd to script dir, build',
      [
        ['npm', ['ci', '--no-audit', '--no-fund']],
        ['npm', ['run', 'build']],
      ],
    ],
    [
      'strict build then node tool',
      [
        ['npm', ['ci', '--no-audit', '--no-fund']],
        ['npm', ['run', 'build']],
        [
          'node',
          [
            '--experimental-strip-types',
            '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
            'tools/fetch-runtime.ts',
          ],
        ],
      ],
    ],
  ])('runs a real "%s" script', async (name, expected) => {
    const { result, runs } = await record(REAL_SCRIPTS[name]);
    expect(result.exitCode).toBe(0);
    expect(runs.map(r => [r.command, r.args])).toEqual(expected);
    expect(runs.every(r => r.cwd === dir)).toBe(true);
  });

  it('stops at a failing command under set -e', async () => {
    const { result, runs } = await record(
      REAL_SCRIPTS['strict, cd to script dir, build'],
      { npm: 3 },
    );
    expect(result.exitCode).toBe(3);
    expect(runs).toHaveLength(1);
  });

  it('runs host commands in the directory the script moved to', async () => {
    fs.mkdirSync(path.join(dir, 'web'));
    const { runs } = await record('cd web && npm i\n');
    expect(runs).toEqual([
      { command: 'npm', args: ['i'], cwd: path.join(dir, 'web') },
    ]);
  });

  it('refuses host commands outside the plugin directory', async () => {
    // the sandbox root exists only in memory
    const { result, runs } = await record('cd /\nnpm i\n');
    expect(runs).toEqual([]);
    expect(result.exitCode).toBe(126);
  });

  it('keeps file writes inside the plugin directory', async () => {
    const { result } = await record(
      'echo hi > made.txt\necho no > /tmp/elsewhere.txt\ncat made.txt\n',
    );
    expect(result.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'made.txt'), 'utf8')).toBe('hi\n');
    expect(fs.existsSync(path.join(os.tmpdir(), 'elsewhere.txt'))).toBe(false);
  });

  it('keeps writes above the plugin directory in memory', async () => {
    const { result } = await record(
      'echo x > ../escaped.txt\ncat /escaped.txt\n',
    );
    expect(result.stdout).toBe('x\n');
    expect(fs.existsSync(path.join(dir, '..', 'escaped.txt'))).toBe(false);
  });

  it('runs programs found on PATH, and nothing that is not there', async () => {
    const { result, runs } = await record(
      'java -version\ncurl https://example.com\n',
    );
    expect(runs).toEqual([
      { command: 'java', args: ['-version'], cwd: dir, file: '/host/bin/java' },
    ]);
    expect(result.exitCode).toBe(127);
  });

  it('gives host programs piped input and exported variables', async () => {
    const { runs } = await record(
      'export NODE_ENV=production\necho y | npx some-cli\n',
    );
    expect(runs).toHaveLength(1);
    expect(runs[0].stdin?.toString()).toBe('y\n');
    // the sandbox's own HOME and PATH are not the host's
    expect(runs[0].env).toEqual({ NODE_ENV: 'production' });
  });

  it('pipes host program output on as bytes', async () => {
    fs.writeFileSync(path.join(dir, 'setup.sh'), 'java | od -An -tx1\n');
    const runHost: HostRunner = async (_run, output) => {
      output.stdout(Buffer.from([0x1f, 0x8b, 0x00, 0xff]));
      return 0;
    };
    const result = await runSandboxedSetup(dir, {
      runHost,
      programs: PROGRAMS,
    });
    expect(result.stdout.trim().split(/\s+/)).toEqual([
      '037',
      '213',
      '000',
      '377',
    ]);
  });

  it('keeps its own file commands over programs of the same name', async () => {
    fs.writeFileSync(path.join(dir, 'old.txt'), '');
    const { result, runs } = await record('rm old.txt\n');
    expect(result.exitCode).toBe(0);
    expect(runs).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'old.txt'))).toBe(false);
  });

  // the shapes public plugins use to look for a toolchain first
  it.each([
    [
      'which, then build or fall back',
      'if which cargo; then\n  cargo build --release\nelse\n  echo "Cargo was not found, using prebuilt"\nfi\n',
      [['cargo', ['build', '--release']]],
    ],
    [
      'type -p and a version check through awk',
      `if type -p java; then
  _java=java
fi
if [[ "$_java" ]]; then
  version=$("$_java" -version 2>&1 | awk -F '"' '/version/ {print $2}')
  echo "found $version"
fi
`,
      [['java', ['-version']]],
    ],
    [
      'a missing toolchain',
      'if which go; then go build; else echo "no go"; fi\n',
      [],
    ],
  ])('runs a script that checks with %s', async (_name, script, expected) => {
    const { result, runs } = await record(script);
    expect(result.exitCode).toBe(0);
    expect(runs.map(r => [r.command, r.args])).toEqual(expected);
  });
});

describe('findHostPrograms', () => {
  const touch = (file: string, mode = 0o755) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    fs.chmodSync(file, mode);
  };

  it('finds Windows programs by PATHEXT, first directory first', () => {
    touch(path.join(dir, 'a', 'Cargo.EXE'));
    touch(path.join(dir, 'a', 'notes.txt'));
    touch(path.join(dir, 'b', 'cargo.cmd'));
    touch(path.join(dir, 'b', 'pnpm.cmd'));
    const programs = findHostPrograms(
      {
        PATH: [
          path.join(dir, 'a'),
          '',
          path.join(dir, 'missing'),
          path.join(dir, 'b'),
        ].join(';'),
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
      },
      'win32',
    );
    expect(programs.get('cargo')).toBe(path.join(dir, 'a', 'Cargo.EXE'));
    expect(programs.get('pnpm')).toBe(path.join(dir, 'b', 'pnpm.cmd'));
    expect(programs.has('notes')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'finds executable files elsewhere',
    () => {
      touch(path.join(dir, 'bin', 'make'));
      touch(path.join(dir, 'bin', 'readme'), 0o644);
      const programs = findHostPrograms(
        { PATH: path.join(dir, 'bin') },
        'linux',
      );
      expect(programs.get('make')).toBe(path.join(dir, 'bin', 'make'));
      expect(programs.has('readme')).toBe(false);
    },
  );
});
