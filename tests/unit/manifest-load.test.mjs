import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

test("los scripts del manifest se cargan en orden sin excepciones", () => {
  const { api, scripts } = loadExtension();
  assert.ok(scripts.length >= 5, "debe haber varios scripts de background");
  for (const name of ["GraphQLParser", "PostExtractor", "PostDispatcher", "TelegramClient", "StatsManager", "HtmlUrlClassifier"]) {
    assert.ok(api[name], `falta el global ${name}`);
  }
});
