"""The web portal: its sign-in, its session cookie, and the built SPA.

The portal (`addon/portal/`, React + Base UI, built by the Dockerfile's Node
stage into `web/portal_dist/`) is served at `/portal/`, or at `/` with
`portal_root` (the stock panel then moves to `/admin/`), and talks ONLY to
`/api/v1/*` for everyday use, so every guardrail the agent API enforces (feed
caps, the cat-inside lock, no destructive actions) holds for it too. Its admin
pages (schedules, settings, patchers, setup) call the classic `/api/*` routes
the Admin Console uses, which only a signed-in session reaches.

Authentication is the design doc's "dual auth" (WEB_PORTAL_DESIGN.md §3.4):

* A browser signs in with the panel password and gets `petkit_session`, an
  HMAC-signed, HttpOnly, SameSite=Lax cookie with a 30-day lifetime. On the
  VPS that password is the plaintext already in `.panel_password`.
* Scripts and `jackh-mcp` keep using `Authorization: Bearer <api_token>`,
  which reaches `/api/v1/*` and nothing else: the classic `/api/*` routes the
  portal's admin pages call are session-only.

When the password is set (`portal_password`), EVERY route on the web port
except the sign-in itself, the SPA's static shell and `/api/v1/health`
requires one of the two. That covers the stock panel at `/` (the portal's
"Admin Console") as well, which is what lets the reverse proxy drop its own
`basic_auth`. With no password configured — an HA Ingress or LAN install —
nothing here changes how the panel is reached.

A browser session is a person, so it may use the cat-inside override when the
override secret is configured (`web/api/v1.py::_check_override`); a Bearer
token never can without also sending `X-Petkit-Override`.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import os
import secrets
import time
from collections import deque
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from aiohttp import web

from petkit_local.utils.jsonio import atomic_write_text
from petkit_local.web.appkeys import CFG, PORTAL_KEY, PORTAL_LOGIN_FAILURES

log = logging.getLogger(__name__)

SESSION_COOKIE = "petkit_session"
SESSION_TTL = 30 * 86400

#: Built SPA. Absent in a source checkout until `npm run build` in addon/portal.
PORTAL_DIST = Path(__file__).parent / "portal_dist"

#: Failed sign-ins allowed in LOGIN_WINDOW before the endpoint answers 429.
#: Global rather than per address: behind Caddy every request comes from
#: 127.0.0.1, so a per-address limit would be no limit at all.
LOGIN_MAX_FAILURES = 10
LOGIN_WINDOW = 600

AuthKind = Literal["open", "bearer", "session"]

_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


# --- session key + cookie ---------------------------------------------------

def load_session_key(data_dir: str | None) -> bytes:
    """The server's cookie-signing secret, persisted so a restart keeps sessions.

    Falls back to a per-process key when there is nowhere to persist it (tests,
    a read-only data dir); every session then ends at the next restart, which
    is safe, merely inconvenient.
    """
    if data_dir:
        path = Path(data_dir) / "portal_session.key"
        try:
            text = path.read_text(encoding="utf-8").strip()
            if len(text) >= 32:
                return text.encode()
        except OSError:
            pass
        key = secrets.token_hex(32)
        try:
            atomic_write_text(str(path), key)
            os.chmod(path, 0o600)
            return key.encode()
        except OSError as e:
            log.warning("portal: cannot persist session key at %s (%s); sessions end on restart",
                        path, e)
            return key.encode()
    return secrets.token_hex(32).encode()


def _signing_key(app: web.Application) -> bytes:
    """Cookie key bound to the CURRENT password: changing it signs everyone out."""
    password = (app[CFG].get("portal_password") or "").encode()
    return hmac.new(app[PORTAL_KEY], b"petkit-portal\0" + password, hashlib.sha256).digest()


def make_session_value(app: web.Application, now: float | None = None) -> str:
    exp = int((time.time() if now is None else now) + SESSION_TTL)
    nonce = secrets.token_hex(8)
    body = f"{exp}.{nonce}"
    sig = hmac.new(_signing_key(app), body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def session_is_valid(app: web.Application, value: str | None, now: float | None = None) -> bool:
    if not value or not (app[CFG].get("portal_password") or "").strip():
        return False
    parts = value.split(".")
    if len(parts) != 3:
        return False
    exp_s, nonce, sig = parts
    if not exp_s.isdigit():
        return False
    expected = hmac.new(_signing_key(app), f"{exp_s}.{nonce}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return False
    return int(exp_s) > (time.time() if now is None else now)


# --- who is asking ----------------------------------------------------------

def login_required(app: web.Application) -> bool:
    return bool((app[CFG].get("portal_password") or "").strip())


def _bearer_ok(request: web.Request) -> bool:
    expected = (request.app[CFG].get("api_token") or "").strip()
    if not expected:
        return False
    parts = request.headers.get("Authorization", "").split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return False
    return hmac.compare_digest(parts[1].strip(), expected)


def request_auth(request: web.Request) -> AuthKind | None:
    """How this request is authenticated, or None if it is not.

    `open` means nothing is configured to check (no API token, no portal
    password): the pre-existing LAN / Ingress behaviour.
    """
    if _bearer_ok(request):
        return "bearer"
    if session_is_valid(request.app, request.cookies.get(SESSION_COOKIE)):
        return "session"
    cfg = request.app[CFG]
    if not (cfg.get("api_token") or "").strip() and not login_required(request.app):
        return "open"
    return None


def _is_secure(request: web.Request) -> bool:
    if request.secure or request.headers.get("X-Forwarded-Proto", "").lower() == "https":
        return True
    return str(request.app[CFG].get("public_url") or "").startswith("https://")


def _cross_origin(request: web.Request) -> bool:
    """A cookie-carrying write from another origin (CSRF), judged by `Origin`.

    SameSite=Lax already keeps the cookie off cross-SITE posts, but every
    subdomain of the same registrable domain is the same site; `Origin` is what
    tells them apart. A request with no `Origin` is not a browser form post.
    """
    origin = request.headers.get("Origin")
    if not origin:
        return False
    host = request.headers.get("X-Forwarded-Host") or request.host
    return (urlsplit(origin).netloc or "").lower() != (host or "").lower()


# --- middleware ---------------------------------------------------------------

def portal_at_root(app: web.Application) -> bool:
    return bool(app[CFG].get("portal_root"))


def _exempt(app: web.Application, path: str) -> bool:
    """Routes reachable without signing in."""
    if path.startswith("/api/v1/"):
        # /api/v1 checks for itself (`v1._check_auth`), accepting a session too.
        return True
    # The static shell renders the sign-in page; it holds no data.
    if path in ("/portal", "/portal/") or path.startswith("/portal/assets/"):
        return True
    if portal_at_root(app) and (path == "/" or path.startswith("/assets/")):
        return True
    return path in ("/portal/api/login", "/portal/api/session", "/portal/api/logout")


def _portal_path(app: web.Application) -> str:
    return "/" if portal_at_root(app) else "/portal/"


@web.middleware
async def portal_gate(request: web.Request, handler):
    if request.method not in _SAFE_METHODS and _cross_origin(request) \
            and request.cookies.get(SESSION_COOKIE):
        return web.json_response({"ok": False, "error": "cross-origin request refused"}, status=403)
    if not login_required(request.app) or _exempt(request.app, request.path):
        return await handler(request)
    kind = request_auth(request)
    if kind == "session":
        return await handler(request)
    if kind == "bearer":
        # The API token is an agent's credential and reaches `/api/v1/*` only,
        # where the feed cap, the cat-inside lock and "no destructive actions"
        # are enforced. Everything else on this port is the admin surface
        # (raw commands, patchers, proxy mode, device removal) and is for a
        # signed-in person.
        return web.json_response(
            {"ok": False, "error": "the API token only reaches /api/v1; sign in for this route"},
            status=403)
    if request.method == "GET" and "/api/" not in request.path:
        raise web.HTTPFound(_portal_path(request.app) + "#/login")
    return web.json_response({"ok": False, "error": "unauthorized"}, status=401)


# --- handlers -------------------------------------------------------------------

def _override_configured(app: web.Application) -> bool:
    return bool((app[CFG].get("api_override_token") or "").strip())


async def portal_session(request: web.Request) -> web.Response:
    kind = request_auth(request)
    cfg = request.app[CFG]
    return web.json_response({
        "ok": True,
        "authenticated": kind is not None,
        "auth": kind,
        "login_required": login_required(request.app),
        # An API token with no password leaves the browser no way in at all.
        "login_configured": login_required(request.app) or not (cfg.get("api_token") or "").strip(),
        "override_available": kind == "session" and _override_configured(request.app),
        "public_url": cfg.get("public_url") or "",
        # Where the stock panel (the portal's Admin Console) lives, from the root.
        "admin_path": "admin/" if portal_at_root(request.app) else "",
    })


async def portal_login(request: web.Request) -> web.Response:
    app = request.app
    expected = (app[CFG].get("portal_password") or "").strip()
    if not expected:
        return web.json_response({"ok": False, "error": "sign-in is not configured on this server"},
                                 status=400)
    failures: deque[float] = app[PORTAL_LOGIN_FAILURES]
    now = time.time()
    while failures and failures[0] < now - LOGIN_WINDOW:
        failures.popleft()
    if len(failures) >= LOGIN_MAX_FAILURES:
        return web.json_response({"ok": False, "error": "too many attempts, try again in a few minutes"},
                                 status=429)
    try:
        body = await request.json()
    except Exception:
        body = {}
    provided = str((body or {}).get("password") or "") if isinstance(body, dict) else ""
    if not provided or not hmac.compare_digest(provided.encode(), expected.encode()):
        failures.append(now)
        log.warning("portal: failed sign-in (%d in the last %ds)", len(failures), LOGIN_WINDOW)
        await asyncio.sleep(0.5)
        return web.json_response({"ok": False, "error": "wrong password"}, status=401)
    resp = web.json_response({"ok": True})
    resp.set_cookie(SESSION_COOKIE, make_session_value(app), max_age=SESSION_TTL, path="/",
                    httponly=True, secure=_is_secure(request), samesite="Lax")
    log.info("portal: signed in")
    return resp


async def portal_logout(request: web.Request) -> web.Response:
    resp = web.json_response({"ok": True})
    resp.del_cookie(SESSION_COOKIE, path="/")
    return resp


async def api_v1_auth_check(request: web.Request) -> web.Response:
    """For the reverse proxy's `forward_auth` in front of go2rtc's `/live/*`."""
    if request_auth(request) is None:
        return web.json_response({"ok": False, "error": "unauthorized"}, status=401)
    return web.json_response({"ok": True})


_MISSING = """<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>PetKit portal</title>
<body style="background:#08090a;color:#f3f4f6;font:14px system-ui;padding:40px">
<h1 style="font-size:16px">The portal has not been built</h1>
<p>Run <code>npm ci &amp;&amp; npm run build</code> in <code>addon/portal</code>, or build the Docker
image, which does it for you. The stock panel is unaffected.</p>
</body></html>"""


async def portal_index(request: web.Request) -> web.StreamResponse:
    index = PORTAL_DIST / "index.html"
    if not index.is_file():
        return web.Response(text=_MISSING, content_type="text/html",
                            headers={"Cache-Control": "no-cache"})
    return web.FileResponse(index, headers={"Cache-Control": "no-cache"})


async def portal_redirect(request: web.Request) -> web.StreamResponse:
    raise web.HTTPFound(_portal_path(request.app))


async def _immutable_assets(request: web.Request, response: web.StreamResponse) -> None:
    # Vite puts a content hash in every asset name, so the bytes behind a URL
    # never change.
    if request.path.startswith(("/portal/assets/", "/assets/")) and response.status == 200:
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"


def setup_portal(app: web.Application) -> None:
    """Register the portal's routes, session key and gate on the panel app."""
    app[PORTAL_KEY] = load_session_key(app[CFG].get("data_dir"))
    app[PORTAL_LOGIN_FAILURES] = deque()
    app.middlewares.append(portal_gate)
    app.on_response_prepare.append(_immutable_assets)
    root = portal_at_root(app)
    app.router.add_get("/portal", portal_redirect)
    app.router.add_get("/portal/", portal_redirect if root else portal_index)
    if root:
        app.router.add_get("/", portal_index)
    app.router.add_get("/portal/api/session", portal_session)
    app.router.add_post("/portal/api/login", portal_login)
    app.router.add_post("/portal/api/logout", portal_logout)
    app.router.add_get("/api/v1/auth/check", api_v1_auth_check)
    assets = PORTAL_DIST / "assets"
    if assets.is_dir():
        app.router.add_static("/assets" if root else "/portal/assets", str(assets))
