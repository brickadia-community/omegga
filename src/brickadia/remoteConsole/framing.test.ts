import { encode } from '@msgpack/msgpack';
import { describe, expect, it } from 'vitest';
import {
  encodeFrame,
  FrameDecoder,
  FrameError,
  MAX_KEY_FRAME,
  MAX_TOOL_FRAME,
} from './framing';

const rawFrame = (type: string, body: Uint8Array) => {
  const head = Buffer.alloc(5);
  head.writeUInt32LE(body.length + 1, 0);
  head[4] = type.charCodeAt(0);
  return Buffer.concat([head, body]);
};

describe('encodeFrame', () => {
  it('writes size, type and the msgpack map', () => {
    const frame = encodeFrame('R', { request: 1, verb: 'info' });
    const body = encode({ request: 1, verb: 'info' });
    expect(frame.readUInt32LE(0)).toBe(body.length + 1);
    expect(frame[4]).toBe('R'.charCodeAt(0));
    expect(frame.subarray(5)).toEqual(Buffer.from(body));
  });

  it('leaves out undefined fields', () => {
    expect(encodeFrame('R', { request: 1, text: undefined })).toEqual(
      encodeFrame('R', { request: 1 }),
    );
  });

  it('refuses frames over the limit', () => {
    const text = 'x'.repeat(MAX_TOOL_FRAME);
    expect(() => encodeFrame('R', { text })).toThrow(FrameError);
    expect(() =>
      encodeFrame('K', { digest: new Uint8Array(200) }, MAX_KEY_FRAME),
    ).toThrow(FrameError);
  });

  it('allows a frame of exactly the limit', () => {
    // 1 type byte + 0xdb str32 header (5) + 1 map + 5 key ("text")
    const text = 'x'.repeat(MAX_TOOL_FRAME - 12);
    expect(encodeFrame('R', { text }).readUInt32LE(0)).toBe(MAX_TOOL_FRAME);
  });
});

describe('FrameDecoder', () => {
  it('decodes a frame split into single bytes', () => {
    const frame = encodeFrame('L', { line: 7, message: 'hello' });
    const decoder = new FrameDecoder();
    const out = [];
    for (const byte of frame) out.push(...decoder.push(Buffer.from([byte])));
    expect(out).toEqual([
      { type: 'L', payload: { line: 7, message: 'hello' } },
    ]);
    expect(decoder.buffered).toBe(0);
  });

  it('decodes many frames from one chunk, keeping a partial tail', () => {
    const frames = Array.from({ length: 50 }, (_, i) =>
      encodeFrame('L', { line: i }),
    );
    const all = Buffer.concat(frames);
    const decoder = new FrameDecoder();
    const out = decoder.push(all.subarray(0, all.length - 3));
    expect(out.map(f => f.payload.line)).toEqual([...Array(49).keys()]);
    expect(decoder.push(all.subarray(all.length - 3))).toEqual([
      { type: 'L', payload: { line: 49 } },
    ]);
  });

  it('rejects a frame over the limit from its header alone', () => {
    const decoder = new FrameDecoder(1000);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(1001, 0);
    expect(() => decoder.push(head)).toThrow(/over 1000 bytes/);
  });

  it('rejects empty frames, bad msgpack and non-map payloads', () => {
    expect(() => new FrameDecoder().push(Buffer.alloc(4))).toThrow(
      /empty frame/,
    );
    expect(() =>
      new FrameDecoder().push(rawFrame('L', Buffer.from([0xc1]))),
    ).toThrow(/bad MessagePack/);
    expect(() =>
      new FrameDecoder().push(rawFrame('L', encode([1, 2]))),
    ).toThrow(/not a map/);
    expect(() =>
      new FrameDecoder().push(rawFrame('L', Buffer.from([0x80, 0x00]))),
    ).toThrow(/bad MessagePack/);
  });
});
