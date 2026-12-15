import test from "node:test";
import assert from "node:assert/strict";
import { backgroundScripts, loadExtension } from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts({ includeBackground: false });

test("T7: fetchCaptions off por defecto -> enriquecimiento NO hace fetch propio a la red", async () => {
  let fetchCalls = 0;
  const { api } = loadExtension({
    scripts: SCRIPTS,
    globals: {
      fetch: async () => {
        fetchCalls++;
        throw new Error("fetch propio no permitido en tests");
      },
    },
  });
  const D = api.PostDispatcher;
  await D.init({ ...{ delivery: { telegram: { token: "", chatId: "" } } }, session: { settleMs: 100 } });

  const post = {
    id: "1",
    text: "hola",
    author: { id: "9", name: "N", url: "u" },
    attachments: [{ type: "Video", captions_url: "https://x/fake.srt" }],
  };
  D.enqueue(post, "https://www.facebook.com/x/posts/1");
  // Dejar pasar el settle para que _processItem se ejecute.
  await new Promise((r) => setTimeout(r, 300));

  assert.equal(fetchCalls, 0, "con fetchCaptions off no debe haber fetch propio");
  // captions_url debe seguir siendo string (no se convirtio a [] por _fetchText).
  assert.equal(post.attachments[0].captions_url, "https://x/fake.srt");
});

test("T7: DEFAULT_CONFIG tiene fetchCaptions en false", () => {
  const { api } = loadExtension({ scripts: ["lib/config.js"] });
  assert.equal(api.DEFAULT_CONFIG.session.fetchCaptions, false, "fetchCaptions desactivado por defecto");
});
