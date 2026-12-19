/*
  Brickadia remote console protocol types
  See omegga-servers/brickadia_remote.md for the full spec
*/

/** The only protocol version this client speaks. */
export const PROTOCOL_VERSION = 4;

/** Message type bytes, sent by the instance. */
export const InstanceMessage = {
  Hello: 'H',
  Verdict: 'V',
  Log: 'L',
  Gap: 'G',
  Answer: 'A',
  Blob: 'B',
  Completions: 'C',
} as const;

/** Message type bytes, sent by the tool (us). */
export const ToolMessage = {
  Key: 'K',
  Request: 'R',
  Query: 'Q',
} as const;

/** Which log lines the instance sends after the handshake. */
export const LogStart = {
  /** the oldest line still in memory */
  Oldest: 0,
  /** only new lines */
  New: 1,
  /** start at `line`, with a Gap first if it is no longer in memory */
  FromLine: 2,
  /** no log, except lines logged by our own requests */
  None: 3,
} as const;
export type LogStart = (typeof LogStart)[keyof typeof LogStart];

export const AnswerStatus = {
  Ok: 0,
  /** unknown command, or the script raised an error */
  Failed: 1,
  UnknownVerb: 2,
  /** no such world, the game is still starting, nothing rendered... */
  Unavailable: 3,
} as const;
export type AnswerStatus = (typeof AnswerStatus)[keyof typeof AnswerStatus];

export const Verbosity = {
  Fatal: 1,
  Error: 2,
  Warning: 3,
  Display: 4,
  Log: 5,
  Verbose: 6,
  VeryVerbose: 7,
} as const;

export type Verb =
  | 'exec'
  | 'eval'
  | 'info'
  | 'screenshot'
  | 'screenshot-data'
  | 'quit';

/** `server` picks a server or standalone world, `client` a client world */
export type WorldSelector = 'server' | 'client';

export interface HelloFrame {
  version: number;
  nonce: Uint8Array;
  pid: number;
}

export interface VerdictFrame {
  accepted: boolean;
  /** number of the next log line */
  line?: number;
  /** milliseconds since the game thread last ran */
  idle_ms?: number;
  /** game version and machine name, for display */
  build?: string;
}

export interface LogFrame {
  line: number;
  /** execution number of the request that logged it, or 0 */
  execution: number;
  verbosity: number;
  category: string;
  message: string;
}

export interface GapFrame {
  /** number of skipped lines */
  lines: number;
}

export interface AnswerFrame {
  request: number;
  status: number;
  execution: number;
  value: unknown;
}

export interface BlobFrame {
  request: number;
  data: Uint8Array;
}

export interface CompletionEntry {
  name: string;
  /** the variable's value, or empty for a command */
  value: string;
  help: string;
}

export interface Completions {
  offset: number;
  total: number;
  entries: CompletionEntry[];
}

/** The map returned by the `info` verb. */
export interface InstanceInfo {
  name: string;
  log: string;
  line: number;
  /** starting, menu, loading or world */
  state: string;
  world?: string | null;
  // only with a game world
  /** server, listen, client or standalone */
  netmode?: string;
  gameport?: number;
  pendingbricks?: number;
  players?: number;
}
