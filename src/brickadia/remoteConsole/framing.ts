/*
  Remote console framing
  Each frame is a u32 LE size (type + payload bytes), a type byte (an ASCII
  letter) and one MessagePack map
*/

import { decode, encode } from '@msgpack/msgpack';

const MIB = 1024 * 1024;

/** Largest frame (size field) a tool may send. */
export const MAX_TOOL_FRAME = MIB;
/** Largest `Key` frame (size field), the first one a tool sends. */
export const MAX_KEY_FRAME = 128;
/** Largest frame (size field) an instance may send (screenshots). */
export const MAX_INSTANCE_FRAME = 64 * MIB;

const HEADER = 4;

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

export interface Frame {
  /** message type letter */
  type: string;
  payload: Record<string, unknown>;
}

/**
 * Encode one frame. Throws a FrameError when it is over `maxSize`, so an
 * oversized request fails locally instead of getting us disconnected.
 */
export function encodeFrame(
  type: string,
  payload: Record<string, unknown>,
  maxSize = MAX_TOOL_FRAME,
): Buffer {
  if (type.length !== 1 || type.charCodeAt(0) > 0x7f)
    throw new FrameError(`invalid message type ${JSON.stringify(type)}`);
  const body = encode(payload, { ignoreUndefined: true });
  const size = body.length + 1;
  if (size > maxSize)
    throw new FrameError(`frame of ${size} bytes is over ${maxSize} bytes`);
  const frame = Buffer.allocUnsafe(HEADER + size);
  frame.writeUInt32LE(size, 0);
  frame[HEADER] = type.charCodeAt(0);
  frame.set(body, HEADER + 1);
  return frame;
}

/**
 * Turns a byte stream into frames. Chunks are kept as a list until a whole
 * frame is in, so a large frame arriving in many small chunks is copied once.
 */
export class FrameDecoder {
  #chunks: Buffer[] = [];
  #length = 0;
  /** size field of the frame being read, once its header is in */
  #size: number | null = null;
  #maxSize: number;

  constructor(maxSize = MAX_INSTANCE_FRAME) {
    this.#maxSize = maxSize;
  }

  /** Bytes received but not yet returned as a frame. */
  get buffered() {
    return this.#length;
  }

  /**
   * Add a chunk and return the frames it completed. Throws a FrameError on a
   * malformed or oversized frame; the stream can't be resynced after that.
   */
  push(chunk: Uint8Array): Frame[] {
    if (chunk.length === 0) return [];
    this.#chunks.push(
      Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length),
    );
    this.#length += chunk.length;

    const frames: Frame[] = [];
    for (;;) {
      if (this.#size === null) {
        if (this.#length < HEADER) break;
        const size = this.#flatten().readUInt32LE(0);
        if (size < 1) throw new FrameError('empty frame');
        if (size > this.#maxSize)
          throw new FrameError(
            `frame of ${size} bytes is over ${this.#maxSize} bytes`,
          );
        this.#size = size;
      }
      if (this.#length < HEADER + this.#size) break;

      const buf = this.#flatten();
      const end = HEADER + this.#size;
      frames.push(parseFrame(buf.subarray(HEADER, end)));
      const rest = buf.subarray(end);
      this.#chunks = rest.length ? [rest] : [];
      this.#length = rest.length;
      this.#size = null;
    }
    return frames;
  }

  #flatten(): Buffer {
    if (this.#chunks.length > 1)
      this.#chunks = [Buffer.concat(this.#chunks, this.#length)];
    return this.#chunks[0];
  }
}

/** Parse the type byte and payload of one frame (everything after size). */
function parseFrame(body: Buffer): Frame {
  const type = String.fromCharCode(body[0]);
  let payload: unknown;
  try {
    payload = decode(body.subarray(1));
  } catch (err) {
    throw new FrameError(
      `bad MessagePack in '${type}' frame: ${(err as Error).message}`,
    );
  }
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    payload instanceof Uint8Array
  )
    throw new FrameError(`'${type}' frame payload is not a map`);
  return { type, payload: payload as Record<string, unknown> };
}
