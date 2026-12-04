/**
 * How the server talks to a child process it started for one job (`isolated.ts`, `isolated-child.ts`): a frame is two
 * 4-byte little-endian lengths (header, body), that many bytes of JSON (the header) and then the body. The server's request
 * and the child's answer are frames. A frame that is shorter than it says, because the writer died, is not a frame. No
 * dependency on Bun or Node, so both sides share it.
 */

/** The child's exit when the shell that starts it could not set the kernel limits (`ulimit`): it never ran the job. */
export const LIMITS_FAILED = 97;
/** The child's exit when its input ended before the frame did (the server is gone, or was killed). */
export const INPUT_CUT = 3;

/** The longest header either side accepts; the data of a job goes in the body. */
export const MAX_HEADER_BYTES = 4096;

/** The parts of a frame in the order they are written, so that a large body is not copied into one buffer first. */
export function frameParts(
  header: unknown,
  body: Uint8Array = new Uint8Array(0),
): [lengths: Uint8Array, header: Uint8Array, body: Uint8Array] {
  const json = new TextEncoder().encode(JSON.stringify(header));
  if (json.length > MAX_HEADER_BYTES) {
    throw new RangeError("The header of a frame is too long.");
  }
  const lengths = new Uint8Array(8);
  const view = new DataView(lengths.buffer);
  view.setUint32(0, json.length, true);
  view.setUint32(4, body.length, true);
  return [lengths, json, body];
}

/** A frame read back, or null when the bytes are not exactly one (too short or too long, a header that is not JSON). */
export function decodeFrame(
  bytes: Uint8Array,
): { header: unknown; body: Uint8Array } | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(0, true);
  const bodyLength = view.getUint32(4, true);
  if (
    headerLength > MAX_HEADER_BYTES ||
    8 + headerLength + bodyLength !== bytes.length
  ) {
    return null;
  }
  let header: unknown;
  try {
    header = JSON.parse(
      new TextDecoder().decode(bytes.subarray(8, 8 + headerLength)),
    );
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return null;
  }
  return { header, body: bytes.subarray(8 + headerLength) };
}
