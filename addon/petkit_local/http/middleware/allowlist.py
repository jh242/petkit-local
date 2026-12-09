"""Optional device allowlist middleware for VPS / internet-facing deployments.

When `config["allowed_devices"]` is empty (the default), this middleware is a
no-op so LAN installs and initial onboarding behave identically to upstream.

When set to a comma-separated list of device IDs, serial numbers, or MAC
addresses (with or without `:`/`-`), requests to `/6/*` must match at least one
entry — either directly from `X-Device` / form body / query string, or via the
registered `Device` matching the caller's numeric ID. Unlisted callers receive
HTTP 403 and never reach the device handlers or proxy upstream.
"""
from __future__ import annotations

import logging
import re

from aiohttp import web

from petkit_local.http.middleware import API_PREFIX, Handler

log = logging.getLogger(__name__)

_MAC_SEP_RE = re.compile(r"[:\-]")


def normalize_device_token(value: object) -> str:
    """Normalize an ID, serial, or MAC token for case/separator-insensitive match."""
    text = str(value or "").strip().lower()
    if not text:
        return ""
    stripped = _MAC_SEP_RE.sub("", text)
    if len(stripped) == 12 and all(c in "0123456789abcdef" for c in stripped):
        return stripped
    return text


def parse_allowed_devices(raw: str | None) -> frozenset[str]:
    """Parse a comma-separated allowlist string into normalized tokens."""
    if not raw:
        return frozenset()
    tokens = (normalize_device_token(part) for part in str(raw).split(","))
    return frozenset(t for t in tokens if t)


def device_matches_allowlist(allowed: frozenset[str], *,
                             petkit_id: object = None,
                             serial: object = None,
                             mac: object = None) -> bool:
    """True when any supplied identity field matches `allowed`."""
    if not allowed:
        return True
    for candidate in (petkit_id, serial, mac):
        tok = normalize_device_token(candidate)
        if tok and tok in allowed:
            return True
    return False


def _candidate_tokens(request: web.Request) -> set[str]:
    """Extract normalized ID, serial, and MAC candidates from the request."""
    tokens: set[str] = set()
    x_dev = request.get("x_device") or {}
    form = request.get("form") or {}
    query = request.query

    for source in (x_dev, form, query):
        for key in ("id", "deviceId", "sn", "mac", "btMac"):
            tok = normalize_device_token(source.get(key))
            if tok:
                tokens.add(tok)

    # Also check the registry if the request carries a known numeric ID — many
    # routine polls send only `X-Device: id=...` without repeating MAC/SN.
    registry = request.app.get("registry")
    if registry is not None:
        raw_id = x_dev.get("id") or form.get("id") or query.get("deviceId") or query.get("id")
        try:
            did = int(raw_id) if raw_id is not None else None
        except (TypeError, ValueError):
            did = None
        if did is not None:
            dev = registry.get(did)
            if dev is not None:
                for val in (dev.petkit_id, dev.serial_number, dev.mac):
                    tok = normalize_device_token(val)
                    if tok:
                        tokens.add(tok)
    return tokens


@web.middleware
async def allowlist_middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Block unlisted devices on `/6/*` when `allowed_devices` is configured."""
    if not request.path.startswith(API_PREFIX):
        return await handler(request)

    cfg = request.app.get("config") or {}
    allowed = parse_allowed_devices(cfg.get("allowed_devices", ""))
    if not allowed:
        return await handler(request)

    candidates = _candidate_tokens(request)
    if candidates & allowed:
        return await handler(request)

    log.warning("Allowlist rejected %s %s from %s (candidates=%s)",
                request.method, request.path, request.remote, sorted(candidates))
    return web.json_response({"error": "device not in allowlist"}, status=403)
