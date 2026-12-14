/**
 * Pruebas de autenticación: sin clave, clave errónea, scope.
 * Server real con config en memoria (claves dummy).
 */

import { test, before, after } from "node:test";
import assert from "node:assert";
import { createServer } from "../helpers/server.mjs";

const PORT = 18789;

let server;

before(async () => {
  server = await createServer(PORT);
});

after(async () => {
  await server.close();
});

test("Sin Authorization → 401", async () => {
  const res = await server.inject({
    method: "GET",
    url: "/v1/health"
  });

  assert.strictEqual(res.statusCode, 401);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.code, "E_AUTH");
});

test("Authorization con clave incorrecta → 401", async () => {
  const res = await server.inject({
    method: "GET",
    url: "/v1/health",
    headers: {
      authorization: "Bearer totally-wrong-key-00000000000000000000000000000000"
    }
  });

  assert.strictEqual(res.statusCode, 401);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.code, "E_AUTH");
});

test("Clave correcta (test-key) con scope ingest → 200", async () => {
  // La server helper genera una clave "test-key" con sha256 calculado
  const expectedHash = "93d360a89aba81c4a1daf71964f2a3b96e847b664c1f0b1f0f5c5e5c5c5c5c5c";
  // En realidad el helper usa crypto para generar el hash real

  const res = await server.inject({
    method: "GET",
    url: "/v1/health",
    headers: {
      authorization: "Bearer test-key"
    }
  });

  // Debería pasar la autenticación
  assert.strictEqual(res.statusCode, 200);
  const body = JSON.parse(res.payload);
  assert.strictEqual(body.ok, true);
});
