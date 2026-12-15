import test from "node:test";
import assert from "node:assert/strict";
import { loadFixture } from "../helpers/fixtures.mjs";

test("loadFixture lanza error claro cuando no existe la fixture", async () => {
  await assert.rejects(
    loadFixture("facebook", "no-existe"),
    /no se encontró la fixture/,
    "debe fallar con mensaje descriptivo"
  );
});
