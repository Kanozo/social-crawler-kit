# ADR-002 — Esquema canónico `post@2`, `native` y payload legacy congelado

- Estado: **Aceptada** · Fecha: 2026-11-08

## Contexto
FB e IG producen esquemas distintos (`author`/`user`, `reaction_count`/`like_count`, `text`/`caption`).
Cuatro redes nuevas multiplicarían la divergencia. Además existe un consumidor externo (*reaper*) que
espera el payload actual de Telegram (`fb-<id>.json`, `ig-<id>.json`).

## Decisión
1. Todo post se normaliza a **`social-crawler/post@2`** (`schemas/post.v2.schema.json`): `platform`, `id`,
   `key=platform:id`, `url`, `kind`, `author`, `text`, `posted_at` (UTC), `captured_at`, `metrics`
   (`likes, replies, reposts, quotes, shares, views, saves`, `null` si se desconoce), `media[]`, `hashtags`,
   `mentions`, `reply_to`, `original`, `comments[]`, `context`, `sponsored`, `source`, y **`native`**
   (payload nativo de la plataforma, opcional por configuración).
2. El sink **local** siempre escribe `post@2`. El sink **Telegram** tiene `payload: "legacy" | "canonical"`:
   - `legacy` (por defecto para FB/IG): idéntico byte a byte en claves a hoy (contrato con *reaper*).
   - Las redes nuevas usan `canonical` (no hay legacy que proteger).
3. Los adaptadores FB/IG exponen `legacyPayload(native, post)`; el core no sabe cómo es.
4. Fechas canónicas en **UTC** ISO-8601 (`2026-11-08T12:43:00Z`). El legacy conserva su hora de La Habana sin offset.

## Consecuencias
(+) Un único formato para análisis y para el JSON local; (+) `native` evita perder datos específicos.
(−) Doble trabajo de normalización en FB/IG (legacy + canónico) hasta que *reaper* migre; (−) tests de contrato obligatorios para el legacy.
