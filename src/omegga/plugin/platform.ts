export type PlatformSupport = 'supported' | 'unsupported' | 'unknown';

/**
 * Omegga's name for a system: node's `process.platform`, except `windows`
 * for `win32`, which is a 64-bit system despite the name. `win32` is still
 * accepted wherever a plugin names a system, as npm users write it.
 */
export function platformName(nodePlatform: string = process.platform) {
  return nodePlatform === 'win32' ? 'windows' : nodePlatform;
}

/** the system omegga is running on, by {@link platformName} */
export const PLATFORM = platformName();

/**
 * Whether a plugin's `os` list (plugin.json) allows a platform. Same rules as
 * npm's `os` field: `!name` excludes one, and a list with any plain name
 * allows only the names it lists. A plugin without a valid list hasn't said,
 * which is `unknown`.
 */
export function platformSupport(
  os: unknown,
  platform: string = PLATFORM,
): PlatformSupport {
  if (
    !Array.isArray(os) ||
    os.length === 0 ||
    !os.every(name => typeof name === 'string')
  )
    return 'unknown';

  const excluded = os
    .filter(name => name.startsWith('!'))
    .map(name => platformName(name.slice(1)));
  if (excluded.includes(platform)) return 'unsupported';
  const allowed = os
    .filter(name => !name.startsWith('!'))
    .map(name => platformName(name));
  if (allowed.length === 0 || allowed.includes(platform)) return 'supported';
  return 'unsupported';
}
