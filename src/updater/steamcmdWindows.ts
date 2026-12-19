import Logger from '@/logger';
import { STEAM_DIR, STEAMCMD_PATH } from '@/softconfig';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const STEAMCMD_ZIP_URL =
  'https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip';

// steamcmd replaces itself on the first runs and exits non-zero while it does
const SELF_UPDATE_ATTEMPTS = 3;

/**
 * The tar.exe that ships with Windows (10 1803+) reads zip files. Named by
 * path because a Git for Windows or MSYS tar earlier on PATH cannot.
 */
function systemTar() {
  return path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'tar.exe',
  );
}

/** Download steamcmd.exe into STEAM_DIR and let it update itself. */
export async function installSteamcmdWindows() {
  fs.mkdirSync(STEAM_DIR, { recursive: true });

  if (!fs.existsSync(STEAMCMD_PATH)) {
    const zip = path.join(STEAM_DIR, 'steamcmd.zip');
    if (!fs.existsSync(zip)) {
      Logger.logp('Downloading', STEAMCMD_ZIP_URL.yellow);
      const res = await fetch(STEAMCMD_ZIP_URL);
      if (!res.ok)
        throw new Error(`steamcmd download failed: HTTP ${res.status}`);
      // written whole, so an interrupted download leaves no partial zip behind
      fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    }

    Logger.logp('Extracting steamcmd');
    const tar = spawnSync(systemTar(), ['-xf', zip, '-C', STEAM_DIR], {
      stdio: 'inherit',
    });
    if (tar.error || tar.status !== 0 || !fs.existsSync(STEAMCMD_PATH)) {
      // a corrupt zip would otherwise fail the same way on every start
      fs.rmSync(zip, { force: true });
      throw new Error(
        `Extracting ${zip} failed: ${tar.error?.message ?? `tar exited with ${tar.status}`}`,
      );
    }
    fs.rmSync(zip, { force: true });
  }

  Logger.logp('Checking steamcmd for updates...');
  for (let attempt = 1; attempt <= SELF_UPDATE_ATTEMPTS; attempt++) {
    const run = spawnSync(STEAMCMD_PATH, ['+login', 'anonymous', '+quit'], {
      stdio: 'inherit',
    });
    if (run.error) throw run.error;
    if (run.status === 0) return;
    Logger.verbose(
      `steamcmd exited with ${run.status} while updating (attempt ${attempt})`,
    );
  }
  throw new Error('steamcmd did not finish updating itself');
}
