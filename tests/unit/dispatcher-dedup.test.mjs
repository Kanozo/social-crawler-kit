import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

const D = loadExtension().api.PostDispatcher;

test("dedupKey: el mismo reel por dos URLs distintas da la misma clave", () => {
  const a = D._dedupKey({ permalink_url: "https://www.facebook.com/reel/2075166653360745" }, "");
  const b = D._dedupKey({ permalink_url: "https://web.facebook.com/reel/2075166653360745/?s=x" }, "");
  assert.equal(a, "fb-reel:2075166653360745");
  assert.equal(b, a);
});

test("dedupKey: reel reconstruido desde adjunto de vídeo; una foto NO genera clave de reel", () => {
  assert.equal(D._dedupKey({ attachments: [{ type: "Video", id: "999" }] }, ""), "fb-reel:999");
  const k = D._dedupKey({ permalink_url: "https://www.facebook.com/u/posts/1", attachments: [{ type: "Photo", id: "888" }] }, "");
  assert.equal(k, "facebook.com/u/posts/1");
});

test("dedupKey: URL canónica sin www, barra final ni hash", () => {
  assert.equal(D._dedupKey({}, "https://www.instagram.com/p/ABC/#x"), "instagram.com/p/abc");
});

test("dedupKey: sin nada → cadena vacía", () => {
  assert.equal(D._dedupKey({}, ""), "");
});

test("richness: vídeo .mp4 + avatar puntúa más que un post pelado", () => {
  const pobre = { author: { name: "A" } };
  const rico = { author: { name: "A", url: "u", avatar: "a" }, attachments: [{ url: "https://x/v.mp4", thumbnail_url: "t" }] };
  assert.ok(D._richness(rico) > D._richness(pobre));
});

test("validatePost: rechaza sin id, dominio ajeno y autor de relleno", () => {
  assert.equal(D.validatePost({}, "https://www.facebook.com/x/posts/1").valid, false);
  assert.equal(D.validatePost({ id: "1", author: { id: "9", name: "N", url: "u" } }, "https://evil.com/x").valid, false);
  assert.equal(D.validatePost({ id: "1", author: { id: "unknown", name: "Unknown" } }, "https://www.facebook.com/x/posts/1").valid, false);
  assert.equal(D.validatePost({ id: "1", text: "hola", author: { id: "9", name: "N", url: "https://www.facebook.com/n" } }, "https://www.facebook.com/n/posts/1").valid, true);
});

test("validatePost IG: acepta capture_failed (se enviará solo la URL)", () => {
  const r = D.validatePost({ platform: "instagram", id: "1", capture_failed: true }, "https://www.instagram.com/p/ABC/");
  assert.equal(r.valid, true);
});
