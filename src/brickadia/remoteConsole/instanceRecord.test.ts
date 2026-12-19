import { describe, expect, it } from 'vitest';
import { parseInstanceRecord } from './instanceRecord';

const RECORD = [
  'pid=10000',
  'port=7795',
  'name=omegga',
  'log=/data/Saved/Logs/Brickadia.log',
  'keyfile=/data/Saved/RemoteConsole/key.txt',
  'started=1764189604',
  '',
].join('\n');

describe('parseInstanceRecord', () => {
  it('parses every known key', () => {
    expect(parseInstanceRecord(RECORD)).toMatchObject({
      pid: 10000,
      port: 7795,
      name: 'omegga',
      log: '/data/Saved/Logs/Brickadia.log',
      keyfile: '/data/Saved/RemoteConsole/key.txt',
      started: 1764189604,
    });
  });

  it('returns null while the last line has no line break', () => {
    expect(parseInstanceRecord(RECORD.slice(0, -1))).toBeNull();
    expect(parseInstanceRecord('')).toBeNull();
  });

  it('returns null without a valid pid or port', () => {
    expect(parseInstanceRecord('pid=1\n')).toBeNull();
    expect(parseInstanceRecord('pid=abc\nport=7795\n')).toBeNull();
  });

  it('keeps unknown keys, empty values, = in values and CRLF', () => {
    const record = parseInstanceRecord(
      'pid=1\r\nport=2\r\nname=\r\nlog=C:\\a=b\\Brickadia.log\r\nfuture=x\r\n',
    );
    expect(record).toMatchObject({
      pid: 1,
      port: 2,
      name: '',
      log: 'C:\\a=b\\Brickadia.log',
      keyfile: '',
      started: 0,
    });
    expect(record?.fields.future).toBe('x');
  });
});
