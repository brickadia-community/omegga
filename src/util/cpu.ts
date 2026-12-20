import { readFileSync } from 'node:fs';

/** CPU features the Linux game server needs, as `/proc/cpuinfo` names them */
export const GAME_CPU_FLAGS = ['avx2'];

/**
 * The flags in `/proc/cpuinfo` text: the first `flags` line, as a set. Null
 * when there is none (not x86, or not Linux).
 */
export function parseCpuFlags(cpuinfo: string): Set<string> | null {
  const line = cpuinfo.match(/^flags\s*:(.*)$/m);
  if (!line) return null;
  return new Set(line[1].trim().split(/\s+/));
}

/** The first `model name` in `/proc/cpuinfo` text, or null. */
export function parseCpuModel(cpuinfo: string): string | null {
  return cpuinfo.match(/^model name\s*:\s*(.+)$/m)?.[1].trim() ?? null;
}

/**
 * The game's CPU features this machine lacks, and its CPU's name. Null when
 * that can't be told (not Linux, or `/proc/cpuinfo` has no flags).
 */
export function missingCpuFlags(
  read: () => string = () => readFileSync('/proc/cpuinfo', 'utf8'),
): { missing: string[]; model: string | null } | null {
  if (process.platform !== 'linux') return null;
  let text: string;
  try {
    text = read();
  } catch {
    return null;
  }
  const flags = parseCpuFlags(text);
  if (!flags) return null;
  return {
    missing: GAME_CPU_FLAGS.filter(f => !flags.has(f)),
    model: parseCpuModel(text),
  };
}

/** The notice for a CPU without the game's features, or null when it has them. */
export function cpuNotice(
  check: ReturnType<typeof missingCpuFlags>,
): string | null {
  if (!check || check.missing.length === 0) return null;
  const cpu = check.model ? `This CPU (${check.model})` : 'This CPU';
  return `${cpu} has no ${check.missing.join(', ').toUpperCase()}, which the Brickadia server needs, so the game crashed with an illegal instruction (SIGILL). It needs a newer CPU: Intel since Haswell (2013), or AMD since Excavator (2015).`;
}
