#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Reconocimiento pasivo de Threads para Social Crawler (SPEC-012 / platform-recon).

Uso:
    python3 scripts/recon_threads.py \
      --profile /ruta/perfil/firefox \
      --output .scratch/raw/threads-real \
      --home \
      --profile-url https://www.threads.com/@usuario \
      --post-url https://www.threads.com/@usuario/post/CODIGO \
      --search "cuba" --search "#Fidel"

Requisitos Art. X (constitución de Social Crawler):
- El inicio de sesión en Threads lo hace una persona con antelación; este script NUNCA
  escribe usuario/contraseña ni 2FA.
- Ritmo humano: esperas de ~3 s entre acciones y scroll limitado (configurable con --scrolls).
- Ante captcha/checkpoint/"actividad inusual" se detiene y avisa; no se evaden bloqueos.
- Captura pasiva: solo lee respuestas de red que el navegador ya recibe; no emite peticiones
  propias a Threads.

Guardado:
- Las respuestas JSON/texto/JS de Threads (threads.com / threads.net, cualquier subdominio)
  se guardan como archivos JSON en --output con timestamp UTC. Cero secretos: no se escriben
  cookies, tokens ni credenciales.
"""
import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from urllib.parse import quote

from playwright.sync_api import sync_playwright

DEFAULT_OUTPUT = "/tmp/opencode/threads-raw"
SCROLL_MAX = 8
SCROLL_PX = 800
WAIT_SECONDS = 3
BLOCKED_WORDS = [
    "captcha", "verifica", "verificar", "checkpoint", "actividad inusual",
    "robot", "unusual activity", "suspicious", "bloqueado", "bloqueo",
    "try again later", "something went wrong",
]
THREADS_RE = re.compile(
    r"https?://(?:[a-z0-9-]+\.)?threads\.(?:com|net)(?:/|$)", re.IGNORECASE
)


def parse_args():
    parser = argparse.ArgumentParser(
        description="Reconocimiento pasivo de Threads para Social Crawler (SPEC-012)."
    )
    parser.add_argument(
        "--profile",
        required=True,
        help="Ruta al perfil persistente de Firefox para Playwright.",
    )
    parser.add_argument(
        "--output",
        default=DEFAULT_OUTPUT,
        help=f"Directorio de salida para capturas (default: {DEFAULT_OUTPUT}).",
    )
    parser.add_argument(
        "--home",
        action="store_true",
        help="Visitar la página principal de Threads.",
    )
    parser.add_argument(
        "--profile-url",
        action="append",
        default=[],
        help="URL de perfil de Threads a visitar (puede repetirse).",
    )
    parser.add_argument(
        "--post-url",
        action="append",
        default=[],
        help="URL de post de Threads a visitar (puede repetirse).",
    )
    parser.add_argument(
        "--url",
        action="append",
        default=[],
        help="URL genérica de Threads a visitar (puede repetirse).",
    )
    parser.add_argument(
        "--search",
        action="append",
        default=[],
        help="Término de búsqueda (palabras o etiquetas; acepta #tag). Puede repetirse.",
    )
    parser.add_argument(
        "--scrolls",
        type=int,
        default=SCROLL_MAX,
        help=f"Número de scrolls por visita (default: {SCROLL_MAX}).",
    )
    return parser.parse_args()


def ensure_output_dir(path):
    os.makedirs(path, exist_ok=True)


def utc_stamp():
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def safe_name(text):
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", text or "")
    cleaned = cleaned.strip("._-")
    return cleaned[:80] or "capture"


def save_capture(output_dir, kind, url, payload, meta=None, seq=None):
    ensure_output_dir(output_dir)
    stamp = utc_stamp()
    if seq is None:
        name = f"{stamp}_{kind}_{safe_name(url)}.json"
    else:
        name = f"{stamp}_{seq:04d}_{kind}_{safe_name(url)}.json"
    path = os.path.join(output_dir, name)
    data = {
        "captured_at_utc": datetime.now(timezone.utc).isoformat(),
        "kind": kind,
        "url": url,
        "payload": payload,
        "meta": meta or {},
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return path


def is_threads_url(url):
    return bool(THREADS_RE.match(url or ""))


def is_capture_content_type(content_type):
    ct = (content_type or "").lower()
    return ("json" in ct) or ("text" in ct) or ("javascript" in ct)


def detect_blocked(page):
    try:
        title = (page.title() or "").lower()
    except Exception:
        title = ""
    try:
        body_text = (page.inner_text("body") or "").lower()
    except Exception:
        body_text = ""
    haystack = f"{title}\n{body_text}"
    for word in BLOCKED_WORDS:
        if word.lower() in haystack:
            return word, title, body_text[:500]
    return None, title, body_text[:500]


def build_visits(args):
    visits = []
    if args.home:
        visits.append(("home", "https://www.threads.com/"))
    for url in args.profile_url:
        visits.append(("perfil", url))
    for url in args.post_url:
        visits.append(("post", url))
    for term in args.search:
        search_url = (
            f"https://www.threads.com/search?q={quote(term, safe='')}&serp_type=default"
        )
        visits.append(("busqueda", search_url))
    for url in args.url:
        visits.append(("url", url))
    return visits


def attach_response_listener(page, captured):
    def on_response(response):
        try:
            req = response.request
            url = response.url or ""
            if not is_threads_url(url):
                return
            headers = response.headers or {}
            ct = headers.get("content-type", "")
            if not is_capture_content_type(ct):
                return
            try:
                payload = response.text()
            except Exception:
                return
            captured.append(
                {
                    "url": url,
                    "status": response.status,
                    "content_type": ct,
                    "method": req.method,
                    "request_post_data": (req.post_data or "")[:2000],
                    "body": payload,
                }
            )
        except Exception:
            # Captura pasiva: nunca romper la navegación por un error de lectura.
            return

    page.on("response", on_response)


def visit_url(page, kind, url, args, captured):
    print(f"[visit] {kind}: {url}")
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
    except Exception as exc:
        print(f"[warn] goto falló para {url}: {exc}", file=sys.stderr)
    time.sleep(WAIT_SECONDS)

    blocked, title, body_preview = detect_blocked(page)
    if blocked:
        print(
            f"[blocked] Detectado posible bloqueo ('{blocked}') en {url}. "
            "Deteniendo captura (Art. X).",
            file=sys.stderr,
        )
        save_capture(
            args.output,
            "blocked",
            url,
            {"blocked_word": blocked, "title": title, "body_preview": body_preview},
            meta={"kind": kind},
        )
        return 1

    scrolls = max(0, int(args.scrolls))
    for i in range(scrolls):
        try:
            page.evaluate(
                "(px) => window.scrollBy({top: px, left: 0, behavior: 'instant'})",
                SCROLL_PX,
            )
        except Exception as exc:
            print(f"[warn] scroll falló ({i + 1}/{scrolls}): {exc}", file=sys.stderr)
        time.sleep(WAIT_SECONDS)
        blocked, title, body_preview = detect_blocked(page)
        if blocked:
            print(
                f"[blocked] Detectado posible bloqueo ('{blocked}') tras scroll en {url}. "
                "Deteniendo captura (Art. X).",
                file=sys.stderr,
            )
            save_capture(
                args.output,
                "blocked",
                url,
                {
                    "blocked_word": blocked,
                    "title": title,
                    "body_preview": body_preview,
                    "scroll_index": i + 1,
                },
                meta={"kind": kind},
            )
            return 1
    return 0


def main():
    args = parse_args()
    ensure_output_dir(args.output)
    visits = build_visits(args)
    if not visits:
        print(
            "No se especificaron URLs. Usa --home, --profile-url, --post-url, --search o --url.",
            file=sys.stderr,
        )
        return 2

    captured = []
    saved = 0
    with sync_playwright() as p:
        context = p.firefox.launch_persistent_context(
            user_data_dir=args.profile,
            headless=False,
        )
        try:
            page = context.pages[0] if context.pages else context.new_page()
            attach_response_listener(page, captured)
            for kind, url in visits:
                rc = visit_url(page, kind, url, args, captured)
                if rc != 0:
                    return rc
        finally:
            # Guardar capturas de red antes de cerrar.
            for idx, entry in enumerate(captured):
                meta = {
                    "index": idx,
                    "status": entry.get("status"),
                    "content_type": entry.get("content_type"),
                    "method": entry.get("method"),
                }
                save_capture(
                    args.output, "network", entry.get("url", ""), entry, meta=meta, seq=idx
                )
                saved += 1
            try:
                context.close()
            except Exception:
                pass

    print(f"Capturas guardadas: {saved} en {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
