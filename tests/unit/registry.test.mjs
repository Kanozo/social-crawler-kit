import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

/**
 * Registro de adaptadores (`SC.registry`). El core no conoce plataformas:
 * todo adaptador de prueba aquí es ficticio y no referencia ninguna red real.
 */
function loadRegistry() {
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/core/registry.js"],
  });
  return ctx.SC.registry;
}

/** Constructor de un adaptador ficticio válido; `overrides` permite romperlo a propósito. */
function makeAdapter(overrides = {}) {
  return {
    id: "ficticio",
    label: "Red Ficticia",
    hosts: ["ficticio.test"],
    parse: () => [],
    extract: () => [],
    normalize: () => null,
    validate: () => ({ valid: true }),
    dedupKey: (post) => `ficticio:${post && post.id}`,
    ...overrides,
  };
}

test("registry: expone las funciones públicas del contrato", () => {
  const registry = loadRegistry();
  for (const fn of ["register", "get", "list", "enabled"]) {
    assert.equal(typeof registry[fn], "function", `falta ${fn}`);
  }
});

test("registry: registra un adaptador válido y se recupera con get", () => {
  const registry = loadRegistry();
  const adapter = makeAdapter();
  registry.register(adapter);

  const stored = registry.get("ficticio");
  assert.ok(stored, "get debe devolver el adaptador registrado");
  assert.equal(stored.id, "ficticio");
  assert.equal(stored.label, "Red Ficticia");
  assert.deepEqual([...stored.hosts], ["ficticio.test"]);
});

test("registry: normaliza los campos opcionales del adaptador", () => {
  const registry = loadRegistry();
  registry.register(makeAdapter());

  const stored = registry.get("ficticio");
  assert.equal(stored.network, null);
  assert.equal(stored.dom, null);
  assert.equal(stored.legacyPayload, null);
  assert.equal(stored.settleMs, null);
  assert.equal(stored.enabled, true);
  assert.equal(registry.get("ficticio").label, "Red Ficticia");
});

test("registry: label por defecto es el id", () => {
  const registry = loadRegistry();
  const adapter = makeAdapter({ id: "sinlabel" });
  delete adapter.label;
  registry.register(adapter);

  assert.equal(registry.get("sinlabel").label, "sinlabel");
});

test("registry: list incluye el adaptador registrado", () => {
  const registry = loadRegistry();
  registry.register(makeAdapter());

  const all = registry.list();
  assert.equal(all.length, 1);
  assert.equal(all[0].id, "ficticio");
});

test("registry: get de un id desconocido devuelve undefined", () => {
  const registry = loadRegistry();
  assert.equal(registry.get("noexiste"), undefined);
  assert.deepEqual([...registry.list()], []);
});

test("registry: register rechaza lo que no es un objeto", () => {
  const registry = loadRegistry();
  assert.throws(
    () => registry.register(null),
    /SC\.registry\.register: adapter debe ser un objeto/
  );
  assert.throws(
    () => registry.register("ficticio"),
    /SC\.registry\.register: adapter debe ser un objeto/
  );
});

test("registry: register exige un id no vacío", () => {
  const registry = loadRegistry();
  const sinId = makeAdapter();
  delete sinId.id;
  assert.throws(() => registry.register(sinId), /id/);

  assert.throws(() => registry.register(makeAdapter({ id: "" })), /id/);
  assert.throws(() => registry.register(makeAdapter({ id: 42 })), /id/);
});

test("registry: register rechaza ids duplicados", () => {
  const registry = loadRegistry();
  registry.register(makeAdapter());
  assert.throws(
    () => registry.register(makeAdapter()),
    /adaptador duplicado "ficticio"/
  );
});

test("registry: register exige las funciones obligatorias del contrato", () => {
  for (const key of ["parse", "extract", "normalize", "validate", "dedupKey"]) {
    const registry = loadRegistry();
    const adapter = makeAdapter();
    delete adapter[key];
    assert.throws(
      () => registry.register(adapter),
      (err) => {
        assert.match(err.message, new RegExp(`adapter\\.${key} es obligatorio`));
        return true;
      },
      `debe exigir adapter.${key}`
    );
  }
});

test("registry: register rechaza funciones obligatorias que no son funciones", () => {
  const registry = loadRegistry();
  assert.throws(
    () => registry.register(makeAdapter({ parse: "no soy una función" })),
    /adapter\.parse es obligatorio/
  );
});

test("registry: enabled es true para un adaptador habilitado", () => {
  const registry = loadRegistry();
  registry.register(makeAdapter());
  assert.equal(registry.enabled("ficticio"), true);
});

test("registry: enabled es false si el adaptador no existe", () => {
  const registry = loadRegistry();
  assert.equal(registry.enabled("noexiste"), false);
});

test("registry: enabled es false si el adaptador declara enabled:false", () => {
  const registry = loadRegistry();
  registry.register(makeAdapter({ enabled: false }));
  assert.equal(registry.enabled("ficticio"), false);
});

test("registry: enabled es false si la config desactiva la plataforma", () => {
  const registry = loadRegistry();
  registry.register(makeAdapter());
  assert.equal(
    registry.enabled("ficticio", { platforms: { ficticio: { enabled: false } } }),
    false
  );
});

test("registry: enabled respeta la config aunque el adaptador esté activo", () => {
  const registry = loadRegistry();
  registry.register(makeAdapter());
  assert.equal(
    registry.enabled("ficticio", { platforms: { ficticio: { enabled: true } } }),
    true
  );
  // Una config sin la plataforma no la desactiva.
  assert.equal(registry.enabled("ficticio", { platforms: {} }), true);
  assert.equal(registry.enabled("ficticio", {}), true);
});
