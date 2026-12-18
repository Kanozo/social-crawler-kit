/**
 * namespace.js
 * ============
 * Espacio de nombres global de Social Crawler (ADR-001).
 *
 * La extensión usa scripts clásicos (sin bundler ni módulos ES): todos los
 * módulos cuelgan del objeto global `SC`. Cada script se limita a crear sus
 * propias ramas sin pisar las de los demás, de modo que el orden de carga del
 * manifest solo importa porque `namespace.js` debe ir primero.
 *
 *   SC.core      — configuración, esquema y utilidades del núcleo
 *   SC.registry  — registro de adaptadores de plataforma
 *   SC.pipeline  — validación, dedup y settle
 *   SC.sinks     — destinos de entrega (Telegram, JSON local, API)
 *   SC.navigation — tareas y motor de navegación acotada (SPEC-031, ADR-010)
 */
/* global SC */
var SC = SC || {};
SC.core = SC.core || {};
SC.registry = SC.registry || {};
SC.sinks = SC.sinks || {};
SC.pipeline = SC.pipeline || {};
SC.navigation = SC.navigation || {};
