// Building console commands out of names and values from plugins and the web
// ui. These are functions rather than Omegga methods because safe plugins
// borrow Omegga's methods without the ones those call (see
// injectOmeggaPrototypes).

/** whether {@link quoteArg} accepts a value */
export function canQuote(value: string): boolean {
  return !/["\r\n]/.test(String(value));
}

/**
 * A plugin-provided name or id as one quoted console argument. A quote would
 * end the argument early, so it is refused like a line break.
 */
export function quoteArg(value: string): string {
  if (!canQuote(value))
    throw new Error(
      `Console argument has a quote or line break: ${JSON.stringify(String(value))}`,
    );
  return `"${value}"`;
}

/**
 * One console command built from arguments. A line break in any of them would
 * end the command and run the rest as another, so it is refused.
 */
export function singleCommand(command: string): string {
  if (/[\r\n]/.test(command))
    throw new Error(
      `Console command has a line break: ${JSON.stringify(command)}`,
    );
  return command;
}

/** Writes one console command built from arguments; see {@link singleCommand}. */
export function sendCommand(
  omegga: { writeln: (line: string) => void },
  command: string,
) {
  omegga.writeln(singleCommand(command));
}
