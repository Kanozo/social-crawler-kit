#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Reconocimiento pasivo de Pinterest para Social Crawler (SPEC-020 / platform-recon).

Uso:
    python recon_pinterest.py --profile /ruta/perfil/firefox --home --search cuba --url https://es.pinterest.com/pin/123/

Requisitos Art. X (constitución de Social Crawler):
- El inicio de sesión de Pinterest lo hace una persona con antelación; este script NUNCA
  escribe usuario/contraseña ni 2FA.
- Ritmo humano: esperas de ~3 s entre acciones y scroll limitado (configurable con --scrolls).
- Ante captcha/checkpoint/"actividad inusual" se detiene y avisa; no se evaden bloqueos.
- Captura pasiva: solo lee respuestas de red que el navegador ya recibe; no emite peticiones
  propias a Pinterest.

Guardado:
- Las respuestas JSON/texto de Pinterest (cualquier subdominio regional o ccTLD) se guardan
  como archivos JSON en --output con timestamp UTC. Cero secretos: no se escriben cookies,
  tokens ni credenciales.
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

DEFAULT_OUTPUT = "/tmp/opencode/pinterest-raw"
SCROLL_MAX = 8
SCROLL_PX = 800
WAIT_SECONDS = 3
# Palabras/frases que indican bloqueo o verificación. Ante cualquiera: parar y avisar.
BLOCKED_WORDS = [
    "captcha",
    "verifica",
    "verificar",
    "checkpoint",
    "actividad inusual",
    "robot",
    "unusual activity",
    "suspicious",
    "bloqueado",
    "bloqueo",
]
# Reconoce dominios Pinterest: ccTLD/subdominios regionales (es.pinterest.com, pinterest.co.uk, etc.).
PINTEREST_RE = re.compile(
    r"https?://(?:[a-z]{2,3}\.)?pinterest\.(?:com(?:\.[a-z]{2})?|[a-z]{2}(?:\.[a-z]{2})?)/",
    re.IGNORECASE,
)


def is_pinterest_url(url):
    """Devuelve True si la URL pertenece a un dominio de Pinterest."""
    return PINTEREST_RE.search(url) is not None


def utc_now_iso():
    """Timestamp UTC compacto para nombres de archivo/capturas."""
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def save_capture(output_dir, kind, url, payload, meta):
    """Escribe una captura en JSON. No incluye secretos (cookies/tokens/credenciales)."""
    os.makedirs(output_dir, exist_ok=True)
    stamp = utc_now_iso()
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", url)[:80]
    name = f"{stamp}_{kind}_{safe}.json"
    path = os.path.join(output_dir, name)
    data = {
        "captured_at_utc": stamp,
        "kind": kind,
        "url": url,
        "payload": payload,
        "meta": meta,
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return path


def looks_blocked(title, body):
    """Detecta señales de bloqueo/captcha/checkpoint en el texto visible."""
    text = " ".join([title or "", body or ""]).lower()
    return any(w in text for w in BLOCKED_WORDS)


def page_body_text(page):
    """Obtiene texto del body sin romper el flujo ante errores de lectura."""
    try:
        return page.locator("body").inner_text() or ""
    except Exception:
        return ""


def check_blocked(page, output_dir, url, kind, extra_meta=None):
    """Si detecta bloqueo, guarda captura 'blocked' y devuelve True."""
    title = page.title() or ""
    body_text = page_body_text(page)
    if looks_blocked(title, body_text):
        print("BLOQUEO DETECTADO: captcha/checkpoint/actividad inusual. Se detiene la captura.")
        meta = {"kind": kind}
        if extra_meta:
            meta.update(extra_meta)
        save_capture(
            output_dir,
            "blocked",
            url,
            {"title": title, "body_preview": body_text[:500]},
            meta,
        )
        return True
    return False


def build_urls(args):
    """Construye la lista secuencial de URLs a visitar según los argumentos."""
    urls_to_visit = []
    if args.home:
        # --home añade el home al inicio de la secuencia.
        urls_to_visit.append(("home", "https://es.pinterest.com/"))
    if args.username:
        urls_to_visit.append(("perfil", f"https://www.pinterest.com/{args.username}/"))
    for term in args.search:
        urls_to_visit.append(
            (
                "busqueda",
                f"https://es.pinterest.com/search/pins/?q={quote(term, safe='')}&rs=typed",
            )
        )
    for url in args.url:
        urls_to_visit.append(("url", url))
    return urls_to_visit


def main():
    parser = argparse.ArgumentParser(
        description="Reconocimiento pasivo de Pinterest (Playwright + Firefox)."
    )
    parser.add_argument(
        "--profile",
        required=True,
        help="Directorio del perfil de Firefox ya logueado en Pinterest.",
    )
    parser.add_argument(
        "--output",
        default=DEFAULT_OUTPUT,
        help="Directorio de salida para capturas JSON.",
    )
    parser.add_argument(
        "--username",
        help="Usuario de Pinterest cuyo perfil se visitará.",
    )
    parser.add_argument(
        "--search",
        action="append",
        default=[],
        help="Término de búsqueda (puede repetirse).",
    )
    parser.add_argument(
        "--url",
        action="append",
        default=[],
        help="URL de Pinterest a visitar (puede repetirse, ej. home o pin individual).",
    )
    parser.add_argument(
        "--home",
        action="store_true",
        help="Visitar el home de Pinterest (https://es.pinterest.com/) al inicio.",
    )
    parser.add_argument(
        "--scrolls",
        type=int,
        default=SCROLL_MAX,
        help=f"Número de scrolls por página (default {SCROLL_MAX}).",
    )
    args = parser.parse_args()

    urls_to_visit = build_urls(args)
    if not urls_to_visit:
        print("Especifica --home, --username, --search y/o --url al menos una vez.")
        sys.exit(2)

    captured = []

    def on_response(response):
        """Captura pasiva de respuestas JSON/texto de Pinterest. Guarda body completo."""
        try:
            url = response.url
            if not is_pinterest_url(url):
                return
            ct = (response.headers.get("content-type") or "").lower()
            if "json" not in ct and "text" not in ct:
                return
            body = response.body()
            try:
                payload = body.decode("utf-8", errors="replace")
            except Exception:
                return
            # Guardamos el body completo para análisis posterior en fixtures.
            captured.append(
                {
                    "url": url,
                    "status": response.status,
                    "content_type": ct,
                    "body": payload,
                }
            )
        except Exception:
            # Nunca romper la página/navegación por un fallo de captura.
            pass

    with sync_playwright() as p:
        # Perfil persistente: el login lo hizo una persona (Art. X). headless=False.
        context = p.firefox.launch_persistent_context(
            user_data_dir=args.profile,
            headless=False,
        )
        page = context.new_page()
        page.on("response", on_response)
        try:
            for kind, url in urls_to_visit:
                print(f"[{kind}] {url}")
                # Navegación con espera de DOM; timeout amplio para redes lentas.
                page.goto(url, wait_until="domcontentloaded", timeout=60000)
                time.sleep(WAIT_SECONDS)

                # Detectar bloqueo antes de interactuar.
                if check_blocked(page, args.output, url, kind):
                    return 1

                # Scroll secuencial con ritmo humano.
                for i in range(args.scrolls):
                    page.evaluate(f"window.scrollBy(0, {SCROLL_PX})")
                    time.sleep(WAIT_SECONDS)
                    # Detectar bloqueo tras cada scroll.
                    if check_blocked(
                        page, args.output, url, kind, extra_meta={"scroll": i + 1}
                    ):
                        return 1

            # Guardar todas las respuestas capturadas como kind=network.
            saved = 0
            for idx, entry in enumerate(captured):
                save_capture(
                    args.output,
                    "network",
                    entry["url"],
                    entry,
                    {
                        "index": idx,
                        "status": entry["status"],
                        "content_type": entry["content_type"],
                    },
                )
                saved += 1
            print(f"Capturas guardadas: {saved} en {args.output}")
            return 0
        finally:
            # Cerrar contexto para liberar el perfil.
            context.close()


if __name__ == "__main__":
    sys.exit(main())
