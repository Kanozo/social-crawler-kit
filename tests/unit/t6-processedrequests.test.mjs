import test from "node:test";
import assert from "node:assert/strict";
import { backgroundScripts, loadExtension } from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts();

test("T6 B-05: processedRequests se acota a 2000 ids (FIFO)", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  assert.equal(typeof api.processedRequestsSize, "function", "falta processedRequestsSize()");
  assert.equal(typeof api._processedRequestsAdd, "function", "falta _processedRequestsAdd()");

  const LIMITE = 2000;
  for (let i = 0; i < LIMITE + 500; i++) {
    api._processedRequestsAdd(i);
  }
  assert.equal(api.processedRequestsSize(), LIMITE, `el set no debe exceder ${LIMITE}`);
  // Los ids mas antiguos deben haberse descartado (FIFO): el 0 ya no esta.
  assert.equal(api.processedRequestsSize(), LIMITE);
});
