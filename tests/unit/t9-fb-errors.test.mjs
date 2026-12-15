import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

test("T9 B-06: LIVE_STORAGE_KEYS no vigila fb_errors", () => {
  const document = { addEventListener: () => {}, getElementById: () => ({ value: "", trim: () => "", checked: false }) };
  const { api } = loadExtension({ scripts: ["popup.js"], globals: { document } });
  assert.ok(Array.isArray(api.LIVE_STORAGE_KEYS), "LIVE_STORAGE_KEYS debe existir");
  assert.ok(!api.LIVE_STORAGE_KEYS.includes("fb_errors"), "fb_errors debe haber sido quitado de LIVE_STORAGE_KEYS (B-06)");
});
