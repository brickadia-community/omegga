#!/usr/bin/env node
// Finishes a release after `just tag`: waits for the Release workflow, approves
// the staged npm package once npm has reviewed it, waits for npm to serve it,
// then runs the Announce workflow, which publishes the GitHub release and
// posts to Discord. Nothing is announced before the package can be installed.
//
//   tools/release.mjs                    release package.json's version
//   tools/release.mjs v1.24.2            release a specific version
//   tools/release.mjs --force-announce   announce even if the release is public
//
// Needs `gh` logged in to GitHub and `npm` (it runs `npm login` when the login
// has expired). Safe to stop and run again: finished steps are skipped.

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const args = process.argv.slice(2);
const forceAnnounce = args.includes('--force-announce');
const version = (args.find(a => !a.startsWith('-')) ?? pkg.version).replace(
  /^v/,
  '',
);
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`not a release version: ${version}`);
const tag = `v${version}`;
const spec = `${pkg.name}@${version}`;

const repoUrl = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
const repo = new URL(repoUrl).pathname.slice(1);

const sleep = ms => new Promise(r => setTimeout(r, ms));

function fail(message) {
  console.error(`!> ${message}`);
  process.exit(1);
}

/**
 * Run a command. On Windows npm is a .cmd script, which Node only starts
 * through a shell; every argument passed here is checked or fixed text, so
 * joining them for the shell is safe.
 */
function run(cmd, cmdArgs, { inherit = false } = {}) {
  const shell = process.platform === 'win32' && cmd === 'npm';
  const res = spawnSync(cmd, cmdArgs, {
    cwd: root,
    encoding: 'utf8',
    shell,
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  if (res.error) fail(`could not run ${cmd}: ${res.error.message}`);
  return {
    ok: res.status === 0,
    out: (res.stdout ?? '').trim(),
    err: (res.stderr ?? '').trim(),
  };
}

/**
 * Run a command on this terminal, keeping a copy of its error output so the
 * caller can read why it failed. npm asks for 2FA only when stdin and stdout
 * are terminals, so only stderr goes through a pipe, shown as it comes.
 */
function runShown(cmd, cmdArgs) {
  const shell = process.platform === 'win32' && cmd === 'npm';
  return new Promise(resolve => {
    const child = spawn(cmd, cmdArgs, {
      cwd: root,
      shell,
      stdio: ['inherit', 'inherit', 'pipe'],
    });
    let text = '';
    child.stderr.on('data', d => {
      process.stderr.write(d);
      text += d;
    });
    child.on('error', e => fail(`could not run ${cmd}: ${e.message}`));
    child.on('close', code => resolve({ ok: code === 0, text }));
  });
}

// npm refuses to approve a staged version until its automated review is done
const REVIEW_PENDING =
  /automated review hasn't finished|can't be approved yet/i;
const REVIEW_RETRY_MS = 30_000;
const REVIEW_MAX_TRIES = 40;

const gh = (ghArgs, opts) => run('gh', [...ghArgs, '--repo', repo], opts);

const isLive = () =>
  run('npm', ['view', spec, 'version', '--prefer-online']).out === version;

function releaseRun() {
  const res = gh([
    'run',
    'list',
    '--workflow',
    'release.yml',
    '--branch',
    tag,
    '--limit',
    '1',
    '--json',
    'databaseId,status,conclusion,url',
  ]);
  if (!res.ok) fail(`could not list workflow runs: ${res.err}`);
  return JSON.parse(res.out)[0];
}

/** Every object in a parsed JSON value, so the stage list's shape can vary. */
function* objects(value) {
  if (Array.isArray(value)) for (const v of value) yield* objects(v);
  else if (value && typeof value === 'object') {
    yield value;
    for (const v of Object.values(value)) yield* objects(v);
  }
}

/** The stage id of this version, from `npm stage list --json`. */
function stageId(list) {
  for (const o of objects(list)) {
    const named =
      o.version === version ||
      o.packageVersion === version ||
      o.spec === spec ||
      o.package === spec;
    const id = o.id ?? o.stageId ?? o.stage_id ?? o.uuid;
    if (named && id != null && /^[\w-]+$/.test(String(id))) return String(id);
  }
  return null;
}

/** The status of stage `id` (`validating` while npm reviews it), or null. */
function stageStatus(id) {
  const res = run('npm', ['stage', 'list', pkg.name, '--json']);
  if (!res.ok) return null;
  for (const o of objects(JSON.parse(res.out || 'null')))
    if (String(o.id ?? o.stageId ?? o.stage_id ?? o.uuid) === id)
      return typeof o.status === 'string' ? o.status : null;
  return null;
}

async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

if (!run('gh', ['auth', 'status']).ok)
  fail('gh is not logged in to GitHub, run `gh auth login`');
if (!run('git', ['ls-remote', '--exit-code', '--tags', 'origin', tag]).ok)
  fail(`${tag} is not on origin yet, run \`just tag\` first`);

if (isLive()) {
  console.log(`>> ${spec} is already on npm`);
} else {
  // 1. the Release workflow stages the package, after lint and tests
  let ci = releaseRun();
  for (let i = 0; !ci && i < 60; i++) {
    if (i === 0) console.log(`>> waiting for the Release run of ${tag}`);
    await sleep(10_000);
    ci = releaseRun();
  }
  if (!ci) fail(`no Release run for ${tag} after 10 minutes`);
  if (ci.status !== 'completed') {
    console.log(`>> following ${ci.url}`);
    run(
      'gh',
      [
        'run',
        'watch',
        String(ci.databaseId),
        '--repo',
        repo,
        '--interval',
        '15',
      ],
      { inherit: true },
    );
    ci = releaseRun();
  }
  if (ci.conclusion !== 'success')
    fail(`the Release run ended as ${ci.conclusion}: ${ci.url}`);

  // 2. the staged package
  if (!run('npm', ['whoami']).ok) {
    console.log('>> npm is not logged in, opening the login');
    if (!run('npm', ['login', '--auth-type=web'], { inherit: true }).ok)
      fail('npm login failed');
  }
  let id = null;
  let list = null;
  for (let i = 0; !id && i < 30; i++) {
    const res = run('npm', ['stage', 'list', pkg.name, '--json']);
    if (res.ok) {
      list = JSON.parse(res.out || 'null');
      id = stageId(list);
    }
    if (!id && isLive()) break;
    if (!id) await sleep(10_000);
  }
  if (!id && !isLive()) {
    console.log(JSON.stringify(list, null, 2));
    id = await ask(`stage id of ${spec} (from the list above): `);
    if (!/^[\w-]+$/.test(id)) fail('no stage id given');
  }

  // 3. npm reviews a staged package before it can be approved. Approving
  // asks for 2FA before it checks the review, so wait here rather than
  // asking for 2FA on every try
  for (let i = 0; id && stageStatus(id) === 'validating'; i++) {
    if (i === 0)
      console.log(`>> waiting for npm's automated review of ${spec}`);
    if (i >= 120) fail(`npm is still reviewing ${spec} after 30 minutes`);
    await sleep(15_000);
  }

  // 4. approving publishes it; npm prints its login and 2FA link here
  if (id && !isLive()) {
    for (let i = 1; ; i++) {
      console.log(`>> approving stage ${id} (${spec})`);
      const res = await runShown('npm', ['stage', 'approve', id]);
      if (res.ok || isLive()) break;
      if (!REVIEW_PENDING.test(res.text) || i >= REVIEW_MAX_TRIES)
        fail('npm stage approve failed; run `just release` again to retry');
      console.log(
        `>> npm's automated review of ${spec} is still running, ` +
          `trying again in ${REVIEW_RETRY_MS / 1000} s`,
      );
      await sleep(REVIEW_RETRY_MS);
    }
  }

  // 5. the registry can take a little while to serve a new version
  for (let i = 0; !isLive(); i++) {
    if (i === 0) console.log(`>> waiting for npm to serve ${spec}`);
    if (i >= 120) fail(`${spec} is still not on npm after 10 minutes`);
    await sleep(5_000);
  }
  console.log(`>> ${spec} is on npm`);
}

// 6. the Announce workflow holds the Discord webhook secret
const release = gh(['release', 'view', tag, '--json', 'isDraft']);
if (!release.ok) fail(`there is no GitHub release for ${tag}: ${release.err}`);
if (!JSON.parse(release.out).isDraft && !forceAnnounce) {
  console.log(
    `>> the ${tag} release is already public, so it was announced; ` +
      '--force-announce posts again',
  );
  process.exit(0);
}

const started = Date.now();
if (!gh(['workflow', 'run', 'announce.yml', '-f', `tag=${tag}`]).ok)
  fail('could not start the Announce workflow');
let announce = null;
for (let i = 0; !announce && i < 30; i++) {
  await sleep(4_000);
  const res = gh([
    'run',
    'list',
    '--workflow',
    'announce.yml',
    '--event',
    'workflow_dispatch',
    '--limit',
    '5',
    '--json',
    'databaseId,createdAt,url',
  ]);
  if (res.ok)
    announce = JSON.parse(res.out).find(
      r => Date.parse(r.createdAt) >= started - 60_000,
    );
}
if (!announce) fail('the Announce run did not show up; check the Actions tab');
console.log(`>> following ${announce.url}`);
const watched = run(
  'gh',
  [
    'run',
    'watch',
    String(announce.databaseId),
    '--repo',
    repo,
    '--exit-status',
    '--interval',
    '5',
  ],
  { inherit: true },
);
if (!watched.ok) fail(`the Announce run failed: ${announce.url}`);
console.log(`>> released and announced ${pkg.name} ${tag}`);
