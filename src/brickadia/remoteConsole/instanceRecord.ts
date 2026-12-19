/** A running instance's `RemoteConsole/instances/<pid>.txt` record. */
export interface InstanceRecord {
  pid: number;
  /** console port */
  port: number;
  /** -RemoteConsoleName, or empty */
  name: string;
  /** full path of its log file */
  log: string;
  /** full path of its key file, or empty if the key was on the command line */
  keyfile: string;
  /** Unix time in seconds when the console started */
  started: number;
  /** every key in the file, including ones this client doesn't know */
  fields: Record<string, string>;
}

const INT = /^\d+$/;

/**
 * Parse an instance record. Returns null while the file is still being
 * written (the last line has no line break) or when `pid` or `port` is missing.
 */
export function parseInstanceRecord(text: string): InstanceRecord | null {
  if (!text.endsWith('\n')) return null;

  const fields: Record<string, string> = Object.create(null);
  for (const line of text.split('\n')) {
    const entry = line.endsWith('\r') ? line.slice(0, -1) : line;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    fields[entry.slice(0, eq)] = entry.slice(eq + 1);
  }

  if (!INT.test(fields.pid ?? '') || !INT.test(fields.port ?? '')) return null;
  return {
    pid: Number(fields.pid),
    port: Number(fields.port),
    name: fields.name ?? '',
    log: fields.log ?? '',
    keyfile: fields.keyfile ?? '',
    started: INT.test(fields.started ?? '') ? Number(fields.started) : 0,
    fields,
  };
}
