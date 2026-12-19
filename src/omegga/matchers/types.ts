import type { LogLineInfo } from '@/plugin';
import type Omegga from '@omegga/server';
export type MatchGenerator<T> = (omegga: Omegga) => {
  // logMatch is null when the line is not a log line of its own: not a
  // generic console log, or a later line of a message with line breaks
  pattern(
    line: string,
    logMatch: RegExpMatchArray | null,
    info?: LogLineInfo,
  ): T | null | void;
  callback(match: T): void;
};
