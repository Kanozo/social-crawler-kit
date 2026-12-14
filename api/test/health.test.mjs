/**
 * GET /v1/health — Tests.
 * Server real con SQLite en memoria (vía config con path temporal).
 */

import { test, before, after } from "node:test";
import assert from "node:assert";
import { createServer } from "../helpers/server.mjs";

const PORT = 18787;

let server;

before(async () => {
  server = await createServer(PORT);
});

after(async () => {
  await server.close();
});

test("GET /v1/health → 200 { ok: true, version }", async () => {
  const res = await server.inject({
    method: "GET",
    url: "/v1/health"
  });

  assert.strictEqual(res.statusCode, 200);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, true);
  assert.strictEqual(typeof body.version, "string");
});

test("GET /v1/health con Bearer → añade targets: []", async () => {
  const res = await server.inject({
    method: "GET",
    url: "/v1/health",
    headers: {
      authorization: "Bearer test-key-that-does-not-matter"
    }
  });

  assert.strictEqual(res.statusCode, 200);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, true);
  assert.deepStrictEqual(body.targets, []);
});

test("GET /v1/health sin Bearer → 200 (no requiere auth)", async () => {
  const res = await server.inject({
    method: "GET",
    url: "/v1/health"
  });

  assert.strictEqual(res.statusCode, 200);
});
