/**
 * DOM handler — Tests del handler SC_DOM y processDom (SPEC-016).
 * =============================================================
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension } from "../helpers/load-extension.mjs";

/** Scripts mínimos: core + config + dispatcher + sinks + pipeline + adaptador. */
const SCRIPTS_BASE = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/config.js",
  "lib/stats.js",
  "lib/post-dispatcher.js",
  "lib/sinks/sinks.js",
  "lib/core/pipeline.js",
];

function makeSinksDouble() {
  let dispatched = null;
  return {
    dispatched: () => dispatched,
    dispatch: function (item) {
      dispatched = item;
      return { results: {}, anyOk: true };
    },
  };
}

test("dom handler: processDom encola post@2 de X", async () => {
  const sinksDouble = makeSinksDouble();

  const { ctx } = loadExtension({
    scripts: SCRIPTS_BASE.concat(["lib/platforms/x/index.js"]),
    globals: {
      __SC_SINKS_DOUBLE__: sinksDouble,
    },
  });

  // Inyectar el doble en SC.sinks dentro del VM
  vm.runInContext(
    "SC.sinks = __SC_SINKS_DOUBLE__;",
    ctx
  );

  const PostDispatcher = vm.runInContext("PostDispatcher", ctx);

  // Simular post plano del DOM de X
  const domPostX = {
    platform: "x",
    via: "dom",
    id: "2122778046231105990",
    url: "https://x.com/ElNecio_Cuba/status/2122778046231105990",
    text: "Hola desde DOM",
    author: { name: "El Necio", handle: "ElNecio_Cuba" },
    posted_at: "2026-11-19T14:23:49.000Z",
    metrics: { likes: 42, replies: 3, reposts: 1 },
    media: [],
  };

  ctx.SC.pipeline.processDom("x", [domPostX], {
    via: "dom",
    page_url: "https://x.com/home",
    config: { enabled: true, delivery: { telegram: { token: "", chatId: "" } }, platforms: { x: { enabled: true } } },
  });

  // Drenar cola (settleMs grande por defecto en config de test)
  while (PostDispatcher._queue.length > 0) {
    await PostDispatcher._processItem(PostDispatcher._queue.shift());
  }

  const dispatched = sinksDouble.dispatched();
  assert.ok(dispatched, "SC.sinks.dispatch debio ser llamado");
  assert.equal(dispatched.platform, "x");
  assert.equal(dispatched.post.id, "2122778046231105990");
});

test("dom handler: Bluesky DOM pasa el gate", async () => {
  const sinksDouble = makeSinksDouble();

  const { ctx } = loadExtension({
    scripts: SCRIPTS_BASE.concat(["lib/platforms/bluesky/index.js"]),
    globals: {
      __SC_SINKS_DOUBLE__: sinksDouble,
    },
  });

  // Inyectar el doble en SC.sinks dentro del VM
  vm.runInContext(
    "SC.sinks = __SC_SINKS_DOUBLE__;",
    ctx
  );

  const PostDispatcher = vm.runInContext("PostDispatcher", ctx);

  const domPostBSKY = {
    platform: "bluesky",
    via: "dom",
    id: "abc123def456",
    url: "https://bsky.app/profile/user.bsky.social/post/abc123def456",
    text: "Post DOM Bluesky",
    author: { name: "Usuario", handle: "user.bsky.social" },
    posted_at: "2026-11-20T10:00:00.000Z",
    metrics: { likes: 10 },
    media: [],
  };

  ctx.SC.pipeline.processDom("bluesky", [domPostBSKY], {
    via: "dom",
    page_url: "https://bsky.app/",
    config: { enabled: true, delivery: { telegram: { token: "", chatId: "" } }, platforms: { bluesky: { enabled: true } } },
  });
  while (PostDispatcher._queue.length > 0) {
    await PostDispatcher._processItem(PostDispatcher._queue.shift());
  }

  const dispatched = sinksDouble.dispatched();
  assert.ok(dispatched, "SC.sinks.dispatch debio ser llamado para Bluesky DOM");
  assert.equal(dispatched.platform, "bluesky");
});
