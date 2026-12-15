import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

/**
 * Registro y *dispatch* de sinks (`SC.sinks`, SPEC-004 T2).
 *
 * Todo se prueba con sinks DOBLES: objetos con `accept` espía. Nada de red y
 * nada de Telegram real (Art. VIII: la evidencia es el test).
 *
 * Las esperas se miden en fracciones de segundo (`retryBackoffSeconds: 0.01`)
 * para que los reintentos no hagan lenta la suite.
 */

/** Carga el módulo bajo prueba con los defaults del contrato disponibles. */
function loadSinks() {
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/config.js", "lib/sinks/sinks.js"],
  });
  return ctx.SC.sinks;
}

/** Espera real en milisegundos (solo para medir paralelismo/retryAfter). */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Crea una config mínima v3 con los sinks indicados habilitados.
 * @param {string[]} enabledIds
 * @param {object} [session] sobreescribe `config.session`
 */
function configWith(enabledIds, session = {}) {
  const delivery = {};
  for (const id of enabledIds) delivery[id] = { enabled: true };
  return {
    configVersion: 3,
    delivery,
    session: { maxRetries: 3, retryBackoffSeconds: 0.01, ...session },
  };
}

/**
 * Sink doble: `respond` decide el resultado de cada llamada.
 * `calls` queda accesible para las aserciones.
 *
 * @param {string} id
 * @param {(n: number, item: object) => object|Promise<object>} respond
 * @param {object} [extra] miembros adicionales (`init`, `flush`, …)
 */
function doubleSink(id, respond, extra = {}) {
  const sink = {
    id,
    calls: [],
    accept(item) {
      sink.calls.push(item);
      return respond(sink.calls.length, item);
    },
    ...extra,
  };
  return sink;
}

const ITEM = {
  platform: "ficticio",
  post: { id: "1" },
  native: { id: "1" },
  legacy: null,
  url: "https://ficticio.test/p/1",
};

test("sinks: el registro expone las funciones públicas del contrato", () => {
  const sinks = loadSinks();
  for (const fn of ["register", "get", "list", "enabled", "dispatch"]) {
    assert.equal(typeof sinks[fn], "function", `falta ${fn}`);
  }
});

test("sinks: registra un sink válido y se recupera con get/list", () => {
  const sinks = loadSinks();
  sinks.register(doubleSink("telegram", () => ({ ok: true })));

  const stored = sinks.get("telegram");
  assert.ok(stored, "get debe devolver el sink registrado");
  assert.equal(stored.id, "telegram");
  assert.deepEqual(
    plain(sinks.list().map((s) => s.id)),
    ["telegram"]
  );
  assert.equal(sinks.get("noexiste"), undefined);
});

test("sinks: register rechaza lo que no es un objeto", () => {
  const sinks = loadSinks();
  assert.throws(() => sinks.register(null), /sink debe ser un objeto/);
  assert.throws(() => sinks.register("telegram"), /sink debe ser un objeto/);
});

test("sinks: register exige un id no vacío", () => {
  const sinks = loadSinks();
  const sinId = doubleSink("", () => ({ ok: true }));
  delete sinId.id;
  assert.throws(() => sinks.register(sinId), /sink\.id/);
  assert.throws(() => sinks.register(doubleSink("", () => ({ ok: true }))), /sink\.id/);
  assert.throws(() => sinks.register(doubleSink("   ", () => ({ ok: true }))), /sink\.id/);
});

test("sinks: register exige accept", () => {
  const sinks = loadSinks();
  assert.throws(
    () => sinks.register({ id: "telegram" }),
    /sink\.accept es obligatorio/
  );
  assert.throws(
    () => sinks.register({ id: "telegram", accept: "no soy una función" }),
    /sink\.accept es obligatorio/
  );
});

test("sinks: register rechaza ids duplicados", () => {
  const sinks = loadSinks();
  sinks.register(doubleSink("local", () => ({ ok: true })));
  assert.throws(
    () => sinks.register(doubleSink("local", () => ({ ok: true }))),
    /sink duplicado "local"/
  );
});

test("sinks: enabled lee config.delivery[id].enabled", () => {
  const sinks = loadSinks();
  sinks.register(doubleSink("telegram", () => ({ ok: true })));

  assert.equal(sinks.enabled("telegram", configWith(["telegram"])), true);
  assert.equal(sinks.enabled("telegram", { delivery: { telegram: { enabled: false } } }), false);
  assert.equal(sinks.enabled("telegram", { delivery: {} }), false);
  assert.equal(sinks.enabled("telegram", {}), false);
  assert.equal(sinks.enabled("telegram", null), false);
  // La habilitación es por clave del sink, no por el estado de otro.
  assert.equal(sinks.enabled("telegram", configWith(["local"])), false);
});

test("sinks: dispatch entrega a todos los sinks habilitados, una vez cada uno", async () => {
  const sinks = loadSinks();
  const telegram = doubleSink("telegram", () => ({ ok: true }));
  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(telegram);
  sinks.register(local);

  const result = await sinks.dispatch(ITEM, configWith(["telegram", "local"]));

  assert.deepEqual(plain(result.results), { telegram: "ok", local: "ok" });
  assert.equal(result.anyOk, true);
  assert.equal(telegram.calls.length, 1);
  assert.equal(local.calls.length, 1);
  assert.equal(telegram.calls[0], ITEM);
});

test("sinks: CA-2 — si Telegram falla, local entrega y solo Telegram se reintenta", async () => {
  const sinks = loadSinks();
  const telegram = doubleSink("telegram", () => ({ ok: false, error: "boom" }));
  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(telegram);
  sinks.register(local);

  const result = await sinks.dispatch(ITEM, configWith(["telegram", "local"], { maxRetries: 3 }));

  assert.deepEqual(plain(result.results), { telegram: "fail", local: "ok" });
  assert.equal(result.anyOk, true);
  assert.equal(telegram.calls.length, 3, "telegram se reintenta hasta maxRetries intentos totales");
  assert.equal(local.calls.length, 1, "el sink que ya fue bien no se reintenta");
});

test("sinks: retriable:false no se reintenta aunque queden intentos", async () => {
  const sinks = loadSinks();
  const telegram = doubleSink("telegram", () => ({ ok: false, retriable: false }));
  sinks.register(telegram);

  const result = await sinks.dispatch(ITEM, configWith(["telegram"], { maxRetries: 3 }));

  assert.equal(result.results.telegram, "fail");
  assert.equal(result.anyOk, false);
  assert.equal(telegram.calls.length, 1);
});

test("sinks: si accept lanza en todos los intentos, el sink falla sin rechazar dispatch", async () => {
  const sinks = loadSinks();
  const telegram = doubleSink("telegram", () => {
    throw new Error("explotó");
  });
  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(telegram);
  sinks.register(local);

  const result = await sinks.dispatch(ITEM, configWith(["telegram", "local"], { maxRetries: 3 }));

  assert.equal(result.results.telegram, "fail");
  assert.equal(result.results.local, "ok", "un sink que revienta no cancela al otro");
  assert.equal(telegram.calls.length, 3);
});

test("sinks: un sink deshabilitado queda off y no se llama", async () => {
  const sinks = loadSinks();
  const telegram = doubleSink("telegram", () => ({ ok: true }));
  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(telegram);
  sinks.register(local);

  const result = await sinks.dispatch(ITEM, configWith(["local"]));

  assert.deepEqual(plain(result.results), { telegram: "off", local: "ok" });
  assert.equal(telegram.calls.length, 0);
  assert.equal(local.calls.length, 1);
});

test("sinks: sin config todos los sinks quedan off y no se llama a nadie", async () => {
  const sinks = loadSinks();
  const telegram = doubleSink("telegram", () => ({ ok: true }));
  sinks.register(telegram);

  const result = await sinks.dispatch(ITEM, null);

  assert.deepEqual(plain(result.results), { telegram: "off" });
  assert.equal(result.anyOk, false);
  assert.equal(telegram.calls.length, 0);
});

test("sinks: retryAfter fraccionario se respeta antes del siguiente intento", async () => {
  const sinks = loadSinks();
  const telegram = doubleSink("telegram", (call) =>
    call < 3 ? { ok: false, retryAfter: 0.01 } : { ok: true }
  );
  sinks.register(telegram);

  const started = Date.now();
  const result = await sinks.dispatch(
    ITEM,
    configWith(["telegram"], { maxRetries: 3, retryBackoffSeconds: 5 })
  );
  const elapsed = Date.now() - started;

  assert.equal(result.results.telegram, "ok");
  assert.equal(telegram.calls.length, 3);
  // Dos esperas de 10 ms cada una: nunca el backoff por defecto de 5 s.
  assert.ok(elapsed >= 15, `debe esperar retryAfter (esperó ${elapsed} ms)`);
  assert.ok(elapsed < 1000, `no debe usar retryBackoffSeconds (esperó ${elapsed} ms)`);
});

test("sinks: los sinks se ejecutan en paralelo (RF-2/RNF-1)", async () => {
  const sinks = loadSinks();
  const slow = (id) =>
    doubleSink(id, async () => {
      await sleep(50);
      return { ok: true };
    });
  sinks.register(slow("telegram"));
  sinks.register(slow("local"));

  const started = Date.now();
  const result = await sinks.dispatch(ITEM, configWith(["telegram", "local"]));
  const elapsed = Date.now() - started;

  assert.deepEqual(plain(result.results), { telegram: "ok", local: "ok" });
  assert.ok(elapsed < 95, `dos sinks de 50 ms en paralelo deben tardar ~50 ms (tardó ${elapsed} ms)`);
});

test("sinks: flush solo en los sinks que quedaron ok, y si lanza no cambia el resultado", async () => {
  const sinks = loadSinks();
  const flushed = [];

  const okSink = doubleSink("telegram", () => ({ ok: true }), {
    flush() {
      flushed.push("telegram");
    },
  });
  const failSink = doubleSink("local", () => ({ ok: false, retriable: false }), {
    flush() {
      flushed.push("local");
    },
  });
  const throwSink = doubleSink("api", () => ({ ok: true }), {
    flush() {
      flushed.push("api");
      throw new Error("flush roto");
    },
  });

  sinks.register(okSink);
  sinks.register(failSink);
  sinks.register(throwSink);

  const result = await sinks.dispatch(ITEM, configWith(["telegram", "local", "api"]));

  assert.deepEqual(plain(result.results), { telegram: "ok", local: "fail", api: "ok" });
  assert.deepEqual(flushed.sort(), ["api", "telegram"]);
});

test("sinks: init se llama una sola vez por sink y un init roto no impide aceptar", async () => {
  const sinks = loadSinks();
  let initCalls = 0;
  let brokenInitCalls = 0;

  sinks.register(
    doubleSink("telegram", () => ({ ok: true }), {
      init() {
        initCalls += 1;
      },
    })
  );
  sinks.register(
    doubleSink("local", () => ({ ok: true }), {
      init() {
        brokenInitCalls += 1;
        throw new Error("init roto");
      },
    })
  );

  await sinks.dispatch(ITEM, configWith(["telegram", "local"]));
  await sinks.dispatch(ITEM, configWith(["telegram", "local"]));

  assert.equal(initCalls, 1, "init se llama una vez por sink, no en cada dispatch");
  assert.equal(brokenInitCalls, 1);
});

test("sinks: sin init/flush definidos no rompe", async () => {
  const sinks = loadSinks();
  sinks.register({ id: "api", accept: () => ({ ok: true }) });

  const result = await sinks.dispatch(ITEM, configWith(["api"]));
  assert.deepEqual(plain(result.results), { api: "ok" });
  assert.equal(result.anyOk, true);
});

test("sinks: dos dispatch concurrentes esperan la misma inicialización", async () => {
  const sinks = loadSinks();
  let initCalls = 0;
  let ready = false;
  const seenReady = [];

  sinks.register(
    doubleSink(
      "telegram",
      () => {
        seenReady.push(ready);
        return { ok: true };
      },
      {
        async init() {
          initCalls += 1;
          await sleep(10);
          ready = true;
        },
      }
    )
  );

  const config = configWith(["telegram"]);
  const [a, b] = await Promise.all([
    sinks.dispatch(ITEM, config),
    sinks.dispatch(ITEM, config),
  ]);

  assert.deepEqual(plain(a.results), { telegram: "ok" });
  assert.deepEqual(plain(b.results), { telegram: "ok" });
  assert.equal(initCalls, 1, "init no se duplica con dispatch concurrentes");
  assert.deepEqual(seenReady, [true, true], "accept espera a que init termine");
});
