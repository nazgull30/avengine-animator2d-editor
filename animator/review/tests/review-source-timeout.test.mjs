import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// The editor adapter is TypeScript with extensionless modules; resolve those
// relative imports so Node's built-in type stripping can load it directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && context.parentURL) {
        for (const extension of [".ts", ".tsx", ".mjs", ".js"]) {
          try {
            return nextResolve(`${specifier}${extension}`, context);
          } catch {
            /* try the next extension */
          }
        }
      }
      throw error;
    }
  },
});

const { collectEditorReviewFacts } = await import("../../editor/src/review/source.ts");

test("a stalled texture file read fails with the asset name instead of hanging", async () => {
  const revision = 4;
  const document = {
    schema_version: 6,
    name: "Stalled Texture Rig",
    textures: { body: "body.png" },
    clips: [],
  };
  const session = {
    disposed: false,
    loaded: true,
    revision,
    snapshot() {
      return { revision, document };
    },
    exportRon() {
      return { revision, document: JSON.stringify(document) };
    },
  };
  const images = {
    file(asset) {
      assert.equal(asset, "body");
      return {
        arrayBuffer() {
          return new Promise(() => {});
        },
      };
    },
  };
  await assert.rejects(
    collectEditorReviewFacts(session, images, { projectId: "p0", readTimeoutMs: 20 }),
    (error) => {
      assert.equal(error.name, "ReviewError");
      assert.equal(error.code, "render_failed");
      assert.match(error.message, /Texture "body" could not be read within 20 ms/);
      assert.equal(error.details.asset, "body");
      assert.equal(error.details.timeoutMs, 20);
      return true;
    },
  );
});
