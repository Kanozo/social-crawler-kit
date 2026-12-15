import test from "node:test";
import assert from "node:assert/strict";
import { redact } from "../../scripts/sanitize-fixture.mjs";

test("redacta token de bot de Telegram", () => {
  const fake = "1234567890:AA" + "x".repeat(33);
  const { out, counts } = redact(`url https://api.telegram.org/bot${fake}/sendMessage`);
  assert.ok(!out.includes(fake));
  assert.equal(counts["telegram-bot-token"], 1);
});

test("redacta claves JSON sensibles sin tocar ids numéricos grandes ni el resto", () => {
  const src = '{"fb_dtsg":"abc","post_id":122231620508585205,"nested":{"accessJwt":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlc2ln","ok":true}}';
  const { out } = redact(src);
  assert.ok(out.includes('"post_id":122231620508585205'), "no debe alterar ids grandes");
  assert.ok(out.includes('"fb_dtsg":"REDACTED"'));
  assert.ok(out.includes('"accessJwt":"REDACTED"'));
  assert.ok(out.includes('"ok":true'));
});

test("redacta parámetros en formularios y URLs", () => {
  const { out } = redact("fb_api_req_friendly_name=Q&fb_dtsg=NAabc123&lsd=xyz&__user=100&av=100&x=1");
  assert.ok(out.includes("fb_dtsg=REDACTED") && out.includes("lsd=REDACTED") && out.includes("__user=REDACTED"));
  assert.ok(out.includes("fb_api_req_friendly_name=Q") && out.includes("x=1"));
});

test("redacta Bearer", () => {
  const { out } = redact('{"h":"Bearer AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%3Dzzzz"}');
  assert.ok(out.includes("Bearer REDACTED"));
});

test("es idempotente y no marca lo ya redactado", () => {
  const once = redact('{"token":"s3cr3t","lsd=":1} fb_dtsg=abc').out;
  const twice = redact(once);
  assert.equal(twice.out, once);
  assert.deepEqual(twice.counts, {});
});

test("texto normal queda intacto", () => {
  const src = '{"text":"Hola ñandú 😀","author":{"name":"Ana"}}';
  const { out, counts } = redact(src);
  assert.equal(out, src);
  assert.deepEqual(counts, {});
});
