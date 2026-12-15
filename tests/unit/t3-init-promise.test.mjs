import test from "node:test";
import assert from "node:assert/strict";
import { backgroundScripts, loadExtension } from "../helpers/load-extension.mjs";

// Sin `background.js`: estos tests ejercitan el dispatcher, no el orquestador.
const SCRIPTS = backgroundScripts({ includeBackground: false });

const CFG = {
  delivery: { telegram: { token: "", chatId: "" } },
  session: { settleMs: 99999 }, // settle muy largo: no dispara _processItem en los tests
};

test("T3 B-04: init() devuelve una promesa y tras await init() el dedup usa _seen cargado", async () => {
  const { api } = loadExtension({
    scripts: SCRIPTS,
    storage: { fb_seen_urls: ["facebook.com/x/posts/1"] },
  });
  const D = api.PostDispatcher;
  const p = D.init(CFG);
  assert.ok(p && typeof p.then === "function", "init() debe devolver una promesa");
  await p;

  // URL ya vista en _seen (cargada desde storage): no se encola.
  D.enqueue({ id: "1", text: "hola", author: { id: "9", name: "N", url: "u" } }, "facebook.com/x/posts/1");
  assert.equal(D.queueLength(), 0, "URL ya vista no se encola de nuevo (dedup persistente)");

  // URL nueva: sí se encola.
  D.enqueue({ id: "2", text: "mundo", author: { id: "9", name: "N", url: "u" } }, "facebook.com/x/posts/2");
  assert.equal(D.queueLength(), 1, "URL nueva sí se encola");
});

test("T3 B-04: _persistSeen con debounce ~1s no satura storage", async () => {
  const { api, browser } = loadExtension({
    scripts: SCRIPTS,
    storage: { fb_seen_urls: [] },
  });
  const D = api.PostDispatcher;
  await D.init(CFG);

  D._persistSeen();
  D._persistSeen();
  D._persistSeen();

  await new Promise((r) => setTimeout(r, 1200));
  const stored = await browser.storage.local.get("fb_seen_urls");
  assert.ok(Array.isArray(stored.fb_seen_urls), "fb_seen_urls se persiste tras el debounce");
});
