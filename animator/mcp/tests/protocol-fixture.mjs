#!/usr/bin/env node
//! Isolated fixture entry for the process-level protocol tests.
//!
//! It imports the real `main` from `../server.mjs` and injects a stub document
//! owner, so end-to-end stdin/stdout behaviour (exit codes, EOF, stderr) is
//! checked without a document store, without a browser bridge, and without any
//! product environment switch for the factory. `server.mjs` still owns the
//! framing, the protocol table and every diagnostic; only the owner is stubbed.
//!
//! Usage: `node tests/protocol-fixture.mjs [default|bridge|leaky|ceiling]`

import { main } from '../server.mjs';

const scenario = process.argv[2] ?? 'default';

function text(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

const owner = {
  async call(name, args) {
    if (name === 'animator_open') return text({ ok: true, revision: 0, tool: name, args });
    if (name === 'animator_preview') {
      return {
        content: [
          { type: 'text', text: '{"ok":true}' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        ],
      };
    }
    return {
      content: [
        {
          type: 'text',
          text: '{"ok":false,"revision":0,"error":{"code":"not_loaded","message":"no document loaded"}}',
        },
      ],
      isError: true,
    };
  },
  async close() {
    if (scenario === 'leaky') {
      process.stderr.write(`closing with ${process.env.AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET}\n`);
    }
  },
};

const options = { factory: owner };
if (scenario === 'ceiling') options.maxRequestBytes = 1024;
process.exitCode = await main(options);
