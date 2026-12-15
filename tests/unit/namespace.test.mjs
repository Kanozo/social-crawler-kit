import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { loadExtension, extensionRoot } from "../helpers/load-extension.mjs";

/**
 * El espacio de nombres global `SC` (ADR-001) agrupa los módulos del núcleo.
 * Se carga en un contexto `vm` como lo haría el manifest de la extensión.
 */
function loadNamespace() {
  const { ctx } = loadExtension({ scripts: ["lib/core/namespace.js"] });
  return ctx;
}

test("namespace: expone el objeto global SC", () => {
  const ctx = loadNamespace();
  assert.equal(typeof ctx.SC, "object");
  assert.notEqual(ctx.SC, null);
});

test("namespace: SC.core es un objeto", () => {
  const ctx = loadNamespace();
  assert.equal(typeof ctx.SC.core, "object");
  assert.notEqual(ctx.SC.core, null);
});

test("namespace: SC.registry es un objeto", () => {
  const ctx = loadNamespace();
  assert.equal(typeof ctx.SC.registry, "object");
  assert.notEqual(ctx.SC.registry, null);
});

test("namespace: SC.sinks es un objeto", () => {
  const ctx = loadNamespace();
  assert.equal(typeof ctx.SC.sinks, "object");
  assert.notEqual(ctx.SC.sinks, null);
});

test("namespace: SC.pipeline es un objeto", () => {
  const ctx = loadNamespace();
  assert.equal(typeof ctx.SC.pipeline, "object");
  assert.notEqual(ctx.SC.pipeline, null);
});

test("namespace: es idempotente y no pisa objetos ya existentes en SC", () => {
  const ctx = loadNamespace();
  // Simula un módulo cargado antes que ya dejó algo en SC.
  vm.runInContext("SC.core.marca = 'previa';", ctx);

  const code = fs.readFileSync(path.join(extensionRoot(), "lib/core/namespace.js"), "utf8");
  vm.runInContext(code, ctx);

  assert.equal(vm.runInContext("SC.core.marca", ctx), "previa");
});
