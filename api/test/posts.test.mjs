/**
 * POST /v1/posts — Tests de autenticación y validación.
 * Server real con SQLite en memoria.
 */

import { test, before, after } from "node:test";
import assert from "node:assert";
import { createServer } from "../helpers/server.mjs";

const PORT = 18788;

let server;

before(async () => {
  server = await createServer(PORT);
});

after(async () => {
  await server.close();
});

test("POST /v1/posts sin auth → 401", async () => {
  const res = await server.inject({
    method: "POST",
    url: "/v1/posts",
    payload: { records: [] }
  });

  assert.strictEqual(res.statusCode, 401);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.code, "E_AUTH");
});

test("POST /v1/posts con body válido → 200 { results }", async () => {
  const res = await server.inject({
    method: "POST",
    url: "/v1/posts",
    headers: {
      authorization: "Bearer test-key"
    },
    payload: {
      records: [
        {
          schema: "social-crawler/post@2",
          platform: "facebook",
          id: "12345",
          key: "facebook:12345",
          url: "https://example.com/post/12345",
          captured_at: "2026-01-01T00:00:00.000Z",
          author: { id: "1", handle: "test", name: "Test User" },
          metrics: { likes: 0, replies: 0 },
          media: [],
          source: { via: "network" }
        }
      ]
    }
  });

  assert.strictEqual(res.statusCode, 200);
  const body = JSON.parse(res.payload);
  assert.ok(body.results);
});

test("POST /v1/posts con body inválido → 400 con ruta del campo", async () => {
  const res = await server.inject({
    method: "POST",
    url: "/v1/posts",
    headers: {
      authorization: "Bearer test-key"
    },
    payload: {
      records: [
        {
          // Falta platform (requerido)
          schema: "social-crawler/post@2",
          id: "12345",
          key: "facebook:12345",
          url: "https://example.com/post/12345",
          captured_at: "2026-01-01T00:00:00.000Z",
          author: { id: "1" },
          metrics: {},
          media: [],
          source: { via: "network" }
        }
      ]
    }
  });

  assert.strictEqual(res.statusCode, 400);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.code, "E_VALIDATION");
  assert.ok(typeof body.error === "string" && body.error.length > 0);
});

test("POST /v1/posts body > 200 registros → 413", async () => {
  const records = Array.from({ length: 201 }, (_, i) => ({
    schema: "social-crawler/post@2",
    platform: "facebook",
    id: String(i),
    key: `facebook:${i}`,
    url: `https://example.com/${i}`,
    captured_at: "2026-01-01T00:00:00.000Z",
    author: { id: String(i) },
    metrics: {},
    media: [],
    source: { via: "network" }
  }));

  const res = await server.inject({
    method: "POST",
    url: "/v1/posts",
    headers: {
      authorization: "Bearer test-key"
    },
    payload: { records }
  });

  assert.strictEqual(res.statusCode, 413);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.code, "E_TOO_LARGE");
});

test("POST /v1/posts body sin records → 400", async () => {
  const res = await server.inject({
    method: "POST",
    url: "/v1/posts",
    headers: {
      authorization: "Bearer test-key"
    },
    payload: { targets: ["sqlite-local"] }
  });

  assert.strictEqual(res.statusCode, 400);
});
