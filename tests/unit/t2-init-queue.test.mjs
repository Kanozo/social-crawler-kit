import test from "node:test";
import assert from "node:assert/strict";
import { backgroundScripts, loadExtension } from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts({ includeBackground: false });

const CFG = {
  delivery: { telegram: { token: "", chatId: "" } },
  session: { settleMs: 100 },
};

test("T2 B-09: init() no vacia la cola ni el buffer de comentarios", () => {
  const { api } = loadExtension({ scripts: SCRIPTS, storage: { fb_seen_urls: [] } });
  const D = api.PostDispatcher;
  assert.equal(typeof D.queueLength, "function", "falta queueLength() en PostDispatcher");

  D.init(CFG);
  D.enqueue({ id: "1", text: "hola", author: { id: "9", name: "N", url: "u" } }, "https://www.facebook.com/x/posts/1");
  assert.equal(D.queueLength(), 1, "la cola tiene 1 item despues de enqueue");

  // Segunda inicializacion (como hace SET_CONFIG en background.js): no debe vaciar la cola.
  D.init(CFG);
  assert.equal(D.queueLength(), 1, "init() no vacia la cola de posts pendientes");
});
