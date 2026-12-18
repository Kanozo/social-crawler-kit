#!/usr/bin/env bash
# recon-facebook.sh — runbook del /recon autenticado (SPEC-034 §4.2)
# ==================================================================
# Requiere: sesión del propietario cargada en agent-browser (login manual
# o cookies exportadas por el propietario; el login NUNCA se automatiza,
# Art. X). Ritmo humano, una sesión corta, sin tocar Reels (ADR-010 §4).
#
# Salidas (raw) en tmp-recon/: cada superficie deja
#   <superficie>.raw.html        (document.documentElement.outerHTML)
#   <superficie>.net.txt         (peticiones GraphQL observadas)
# y luego se sanea con:
#   node scripts/sanitize-fixture.mjs tmp-recon/<s>.raw.html \
#        tests/fixtures/facebook/dom/<s>.html
#
# Uso: bash scripts/recon-facebook.sh <paso>   (pasos: check|home|groups|
# group-feed|destination|network)
set -uo pipefail
RAW=/home/z/my-project/work/tmp-recon
mkdir -p "$RAW"

check() {
  agent-browser get url
  agent-browser eval "JSON.stringify({feed: !!document.querySelector('div[role=\"feed\"]'), login: !!document.querySelector('#login_form'), user: document.cookie.indexOf('c_user=')>=0})"
}

snap_html() { # $1 = nombre de superficie
  agent-browser eval "document.documentElement.outerHTML" --json > "$RAW/$1.raw.json"
  python3 -c "
import json,sys
d = json.load(open('$RAW/$1.raw.json'))
open('$RAW/$1.raw.html','w').write(d['data']['result'])
print('$1:', len(d['data']['result']), 'chars')"
}

# paso home: feed del home, contenedor e ítems
home() {
  agent-browser open https://www.facebook.com/
  agent-browser wait --load networkidle || true
  agent-browser wait 3000
  check
  agent-browser eval "JSON.stringify({
    feed: !!document.querySelector('div[role=\"feed\"]'),
    feedCount: document.querySelectorAll('div[role=\"feed\"]').length,
    articles: document.querySelectorAll('div[role=\"article\"]').length,
    articleParent: (document.querySelector('div[role=\"article\"]')||{}).parentElement===document.querySelector('div[role=\"feed\"]'),
    main: !!document.querySelector('[role=\"main\"]'),
    reelVideo: !!document.querySelector('div[role=\"feed\"] video'),
    h1: (document.querySelector('h1')||{}).textContent||null })"
  snap_html home
  network home
}

# paso groups: menú «Grupos» del sitio (clic humano, sin URLs fabricadas)
groups() {
  agent-browser find text "Groups" click || agent-browser find role link click --name "Grupos"
  agent-browser wait 3000
  check
  agent-browser eval "JSON.stringify({
    url: location.pathname,
    searchInputs: [...document.querySelectorAll('input')].map(i=>({type:i.type,aria:i.getAttribute('aria-label'),placeholder:i.placeholder})).filter(i=>i.type==='search'||/buscar|search|group/i.test(i.aria||'')||/grupo/i.test(i.placeholder||'')),
    groupLinks: [...document.querySelectorAll('a[href*=\"/groups/\"]')].slice(0,5).map(a=>({href:a.pathname,label:(a.getAttribute('aria-label')||a.textContent||'').slice(0,60)})) })"
  snap_html groups
  network groups
}

# paso group-feed: elegir un resultado de grupo del buscador (clic) y ver su feed
group-feed() {
  # Requiere haber ejecutado `groups` y conocer el ref del resultado.
  agent-browser wait 3000
  check
  agent-browser eval "JSON.stringify({
    feed: !!document.querySelector('div[role=\"feed\"]'),
    articles: document.querySelectorAll('div[role=\"article\"]').length,
    groupHeader: !!document.querySelector('[role=\"main\"] h1, [role=\"main\"] [role=\"heading\"]') })"
  snap_html group-feed
  network group-feed
}

# paso destination: abrir el destino público configurado por el propietario
# (URL que da el propietario; es la excepción de ADR-010 §1b)
destination() {
  local url="${1:-}"
  [ -z "$url" ] && { echo "uso: recon-facebook.sh destination <url-del-destino>"; return 2; }
  agent-browser open "$url"
  agent-browser wait --load networkidle || true
  agent-browser wait 3000
  check
  agent-browser eval "JSON.stringify({
    feed: !!document.querySelector('div[role=\"feed\"]'),
    articles: document.querySelectorAll('div[role=\"article\"]').length,
    main: !!document.querySelector('[role=\"main\"]'),
    scrollables: [...document.querySelectorAll('div')].filter(d=>d.scrollHeight>d.clientHeight+200 && /auto|scroll/.test(getComputedStyle(d).overflowY)).length })"
  snap_html destination-page
  network destination
}

# red: nombres de operación GraphQL observados (para §4.8 hueco de grupos)
network() { # $1 = etiqueta
  agent-browser network requests --filter graphql > "$RAW/$1.net.txt" 2>/dev/null || true
  grep -o 'fb_api_req_friendly_name[^,}"]*"[^"]*"' "$RAW/$1.net.txt" 2>/dev/null | sort -u | head -40 || true
}

case "${1:-}" in
  check) check ;;
  home) home ;;
  groups) groups ;;
  group-feed) group-feed ;;
  destination) shift; destination "$@" ;;
  network) shift; network "${1:-actual}" ;;
  *) echo "pasos: check | home | groups | group-feed | destination <url> | network <etiqueta>"; exit 2 ;;
esac
