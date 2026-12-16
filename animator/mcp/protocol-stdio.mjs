//! Newline-delimited stdio framing for the animator MCP server.
//!
//! One request per line in, one response line out, in order, flushed before the
//! next request is read. The loop ends cleanly at EOF, including a final
//! request line that carries no trailing newline, and it writes nothing to
//! stdout for notifications or blank lines. Reads are lossy UTF-8 decoded, the
//! same as the previous server, so invalid bytes become a parse error instead
//! of a crash.
//!
//! `maxRequestBytes` is an opt-in request-size bound (0 = unbounded, which is
//! the parity default). When it is set, an oversized request is answered with
//! one `Invalid Request` error and the rest of that line is discarded instead
//! of being buffered without limit.

import { once } from 'node:events';

import { ERROR_CODES } from './protocol.mjs';

export const OVERSIZED_REQUEST_MESSAGE = 'Invalid Request: request exceeds the size bound';

/**
 * Run the protocol loop over any byte-chunk readable and line-oriented writable.
 *
 * @param {object} options Loop wiring.
 * @param {AsyncIterable<Uint8Array|string>} options.input Byte chunks, as `process.stdin` yields.
 * @param {{write: (text: string) => unknown, once?: Function}} options.output Response sink.
 * @param {{handleLine: (line: string) => Promise<string|null>}} options.session Protocol session.
 * @param {number} [options.maxRequestBytes=0] Request line bound in bytes; 0 disables it.
 * @returns {Promise<void>} Resolves at EOF after every response is written.
 */
export async function runStdio({ input, output, session, maxRequestBytes = 0 }) {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let buffer = '';
  let dropped = false;

  async function write(text) {
    const accepted = output.write(`${text}\n`);
    if (accepted === false && typeof output.once === 'function') {
      await once(output, 'drain');
    }
  }

  async function emit(line) {
    if (maxRequestBytes > 0 && Buffer.byteLength(line, 'utf8') > maxRequestBytes) {
      await write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: ERROR_CODES.invalid_request, message: OVERSIZED_REQUEST_MESSAGE },
        }),
      );
      return;
    }
    const response = await session.handleLine(line);
    if (response !== null && response !== undefined) await write(response);
  }

  async function feed(text) {
    let start = 0;
    while (true) {
      const newline = text.indexOf('\n', start);
      if (newline === -1) {
        if (dropped) return;
        buffer += text.slice(start);
        if (maxRequestBytes > 0 && buffer.length > maxRequestBytes) {
          buffer = '';
          dropped = true;
          await write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: ERROR_CODES.invalid_request, message: OVERSIZED_REQUEST_MESSAGE },
            }),
          );
        }
        return;
      }
      if (dropped) {
        dropped = false;
      } else {
        buffer += text.slice(start, newline);
        await emit(buffer);
      }
      buffer = '';
      start = newline + 1;
    }
  }

  for await (const chunk of input) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    await feed(text);
  }
  await feed(decoder.decode());
  if (buffer.length > 0) await emit(buffer);
}
