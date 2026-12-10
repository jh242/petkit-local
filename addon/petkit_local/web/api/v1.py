"""Authenticated, agent-safe `/api/v1/*` REST API for external integrations & MCP.

Designed primarily for `jackh-mcp` (calling over localhost / Docker network)
and Apple Shortcuts. Unlike the Home Assistant Ingress panel routes, every
endpoint here (except `/api/v1/health`) enforces a constant-time Bearer token
check whenever `cfg["api_token"]` is configured, and every write route applies
explicit safety guardrails:

* Destructive actions (`dump_litter`, `maintenance_start`, consumable resets)
  and on-device firmware patchers are NOT exposed on `/api/v1/*`.
* Manual feeding enforces both a per-call portion ceiling and a rolling 6-hour
  total portion cap per device.
* Litter box motor actions (`clean`, `level`) refuse with HTTP 409 if the
  device currently reports a cat inside (`petInTime` / `petIn`).
* That refusal is OURS, not the firmware's, and it reads the last state report
  we merged -- so it can be wrong (a misdetection) or stale. A human can force
  past it with `"force": true` plus the separate `X-Petkit-Override` secret.
  The Bearer token alone never can, so an agent holding only `api_token`
  cannot bypass the lock. The firmware's own pause-on-pet (`safeWarn`) still
  applies to a forced cycle.
"""
from __future__ import annotations

import hmac
import json
import logging
import time
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import quote

from aiohttp import web

from petkit_local.devices import defaults
from petkit_local.devices.base import Device, Refused
from petkit_local.events import codes, decode, ingest
from petkit_local.ha.categories import get_entities_for_device
from petkit_local.ha.commands import (
    ALL_ACTIONS, FOUNTAIN_ACTIONS, LITTER_ACTIONS, _feed, handle_ha_command,
)
from petkit_local.media.go2rtc import stream_urls_with_rtsp
from petkit_local.utils.coerce import to_float, to_int
from petkit_local.utils.const import DEVICE_TYPES_FEEDER_DUAL, device_display_name
from petkit_local.utils.dicts import dig_path
from petkit_local.utils.timeutil import DATE_FORMAT, local_day_bounds
from petkit_local.web.api._common import (
    _deliver, _json_body, _pet_fields, _pets_by_id,
)
from petkit_local.web.api.devices import DESTRUCTIVE_ACTIONS, _state_doc
from petkit_local.web.api.media import (
    _has_media, _session_media_urls, api_media_file, api_media_thumb,
)
from petkit_local.web.api.settings import persist_overrides
from petkit_local.web.portal import request_auth
from petkit_local.web.appkeys import (
    BRIDGE, CFG, EVENT_STORE, FEED_GUARD, GO2RTC, HUB, PET_REGISTRY, REGISTRY,
)

log = logging.getLogger(__name__)

DEFAULT_FEED_MAX_PER_CALL = 3
DEFAULT_FEED_MAX_PER_6H = 8
FEED_WINDOW_SECONDS = 6 * 3600

MAX_SUMMARY_DAYS = 90
MAX_EVENT_DAYS = 30
MAX_EVENT_LIMIT = 200

SAFE_LITTER_ACTIONS: dict[str, str] = {
    "clean": "cleaning_start",
    "cleaning_start": "cleaning_start",
    "deodorize": "deodorize",
    "level": "level_litter",
    "level_litter": "level_litter",
    "light": "light",
    "pause": "pause",
    "resume": "resume",
    "reset": "reset",
}

MOTOR_LITTER_ACTIONS = frozenset({"cleaning_start", "level_litter"})

SAFE_FOUNTAIN_ACTIONS: dict[str, str] = {
    "flush": "fountain_flush",
    "fountain_flush": "fountain_flush",
    "refill": "fountain_refill",
    "fountain_refill": "fountain_refill",
    "water_change": "fountain_water_change",
    "fountain_water_change": "fountain_water_change",
    "pause": "pause_fountain",
    "pause_fountain": "pause_fountain",
    "resume": "resume_fountain",
    "resume_fountain": "resume_fountain",
}

VALID_FLOW_MODES = frozenset({
    "do_not_flow", "continuous", "intermittent", "motion_activated",
})


class FeedRateLimiter:
    """In-memory rolling 6-hour portion cap per feeder device."""

    def __init__(self, window_seconds: int = FEED_WINDOW_SECONDS) -> None:
        self._window = window_seconds
        self._history: dict[int, list[tuple[float, int]]] = {}

    def _prune(self, device_id: int, now: float) -> list[tuple[float, int]]:
        cutoff = now - self._window
        entries = [e for e in self._history.get(device_id, []) if e[0] > cutoff]
        self._history[device_id] = entries
        return entries

    def used(self, device_id: int, now: float | None = None) -> int:
        ts = time.time() if now is None else now
        return sum(p for _, p in self._prune(device_id, ts))

    def next_reset_seconds(self, device_id: int, now: float | None = None) -> int:
        ts = time.time() if now is None else now
        entries = self._prune(device_id, ts)
        if not entries:
            return 0
        oldest = min(t for t, _ in entries)
        return max(0, int((oldest + self._window) - ts))

    def record(self, device_id: int, portions: int, now: float | None = None) -> None:
        ts = time.time() if now is None else now
        entries = self._prune(device_id, ts)
        entries.append((ts, portions))


def _check_auth(request: web.Request) -> web.Response | None:
    """Allow a valid Bearer `api_token` or a signed-in portal session.

    With neither an API token nor a portal password configured, the API is as
    open as the rest of the panel (HA Ingress / LAN installs).
    """
    if request_auth(request) is None:
        return web.json_response({"ok": False, "error": "unauthorized"}, status=401)
    return None


#: Header carrying the human-only override secret (`cfg["api_override_token"]`).
OVERRIDE_HEADER = "X-Petkit-Override"


def _override_enabled(request: web.Request) -> bool:
    return bool((request.app[CFG].get("api_override_token") or "").strip())


def _check_override(request: web.Request) -> str | None:
    """Why a `force` request may NOT skip the cat-inside lock, or None if it may.

    Deliberately a second secret rather than a flag on the Bearer token: the
    Bearer token is what `jackh-mcp` and Shortcuts hold, and the point of the
    override is that only a person looking at the box can use it.
    """
    expected = (request.app[CFG].get("api_override_token") or "").strip()
    if not expected:
        return "override is not enabled on this server (no api_override_token configured)"
    if request_auth(request) == "session":
        # A signed-in browser is a person at the portal, who held the
        # override button; the secret's presence is what switches it on.
        return None
    provided = request.headers.get(OVERRIDE_HEADER, "").strip()
    if not provided:
        return f"override requires the {OVERRIDE_HEADER} header"
    if not hmac.compare_digest(provided, expected):
        return "override token rejected"
    return None


def _feed_limits(cfg: Any) -> tuple[int, int]:
    """(max portions per call, max portions per rolling 6h), never below 1."""
    max_per_call = to_int(cfg.get("feed_max_portions_per_call"), DEFAULT_FEED_MAX_PER_CALL) or DEFAULT_FEED_MAX_PER_CALL
    max_per_6h = to_int(cfg.get("feed_max_portions_per_6h"), DEFAULT_FEED_MAX_PER_6H) or DEFAULT_FEED_MAX_PER_6H
    return max_per_call, max_per_6h


def _feed_cap_status(d: Device, guard: "FeedRateLimiter | None", cfg: Any) -> dict[str, Any] | None:
    """The rolling feed cap as a READ, so a UI can show `X/8` before a feed.

    Until this existed the numbers came back only on the feed response, which
    left an always-visible meter with nothing to read after a page load.
    """
    if not d.is_feeder or guard is None:
        return None
    max_per_call, max_per_6h = _feed_limits(cfg)
    used = guard.used(d.petkit_id)
    return {
        "used_6h": used,
        "remaining_6h": max(0, max_per_6h - used),
        "max_per_6h": max_per_6h,
        "max_per_call": max_per_call,
        "reset_in_sec": guard.next_reset_seconds(d.petkit_id),
    }


def _device_category(d: Device) -> str:
    if d.is_litter:
        return "litter"
    if d.is_feeder:
        return "feeder"
    if d.is_water_fountain:
        return "fountain"
    if d.is_purifier:
        return "purifier"
    return "other"


def _resolve_device_ref(registry, ref: str) -> Device | None:
    """Resolve a device by numeric ID, codename (`t5`/`w7h`/`d4sh`), or category."""
    if not ref:
        return None
    text = ref.strip()
    did = to_int(text, None)
    if did is not None:
        return registry.get(did)
    low = text.lower()
    for d in registry.all():
        if d.device_type.lower() == low or _device_category(d) == low:
            return d
        if d.serial_number and d.serial_number.lower() == low:
            return d
    return None


def _public_media_url(public_url: str, rel_path: str | None) -> str | None:
    if not public_url or not rel_path:
        return None
    encoded = quote(rel_path.lstrip("/"), safe="/")
    return f"{public_url.rstrip('/')}/api/v1/media/{encoded}"


def _live_stream_info(d: Device, go2rtc: Any, public_url: str) -> dict[str, Any]:
    streams = stream_urls_with_rtsp(d, go2rtc)
    available = bool(streams.get("rtsp") or (d.state or {}).get("streamAvailable"))
    mse_path = f"/live/stream.html?src={d.petkit_id}" if available else None
    public_live = f"{public_url.rstrip('/')}{mse_path}" if (public_url and mse_path) else None
    return {
        "available": available,
        "rtsp_url": streams.get("rtsp"),
        "mse_path": mse_path,
        "public_live_url": public_live,
        # The server is holding this stream open (`live_always_on`), so a
        # viewer joins a running stream: clients start live without asking.
        "always_on": bool(available and getattr(go2rtc, "always_on", False)),
    }


def _serialize_device(d: Device, go2rtc: Any, public_url: str,
                      include_detail: bool = False,
                      feed_guard: "FeedRateLimiter | None" = None,
                      cfg: Any = None) -> dict[str, Any]:
    entities = get_entities_for_device(d)
    doc = _state_doc(d)
    sensors: dict[str, Any] = {}
    all_entities: list[dict[str, Any]] = []
    safe_actions: list[str] = []

    for e in entities:
        val = dig_path(doc, e.value_path)
        if e.component in ("sensor", "binary_sensor") and val is not None:
            sensors[e.key] = {
                "name": e.name,
                "value": val,
                "unit": e.unit,
                "binary": e.component == "binary_sensor",
            }
        elif e.component == "button" and e.key in ALL_ACTIONS and e.key not in DESTRUCTIVE_ACTIONS:
            safe_actions.append(e.key)
        if include_detail:
            all_entities.append({
                "component": e.component,
                "key": e.key,
                "name": e.name,
                "value": val,
                "unit": e.unit,
                "settable": e.is_settable,
            })

    out: dict[str, Any] = {
        "id": d.petkit_id,
        "type": d.device_type,
        "name": device_display_name(d.device_type),
        "category": _device_category(d),
        "sn": d.serial_number,
        "mac": d.mac,
        "firmware": d.firmware,
        "online": d.online,
        "mqtt_connected": d.mqtt_connected,
        "last_seen": d.last_seen,
        # What the portal needs to give honest queue feedback: the API can only
        # say "queued", so pickup is reported when this drains to 0 on the
        # device's next heartbeat. MQTT-connected devices are sent to directly.
        "transport": "mqtt" if d.mqtt_connected else "heartbeat",
        "pending_commands": len(d.command_queue),
        "last_heartbeat": d.last_heartbeat or None,
        "last_state_report": d.last_state_report or None,
        "is_camera": d.is_camera,
        "is_feeder": d.is_feeder,
        "is_litter": d.is_litter,
        "is_fountain": d.is_water_fountain,
        "supports_ai": d.supports_ai,
        "sensors": sensors,
        "safe_actions": safe_actions,
        "live_stream": _live_stream_info(d, go2rtc, public_url) if d.is_camera else None,
    }
    if d.is_litter:
        out["cat_inside"] = _cat_in_litter_box(d)
    if d.is_feeder:
        out["feed_cap"] = _feed_cap_status(d, feed_guard, cfg or {})
        out["dual_hopper"] = d.device_type.lower() in DEVICE_TYPES_FEEDER_DUAL
    if include_detail:
        out["settings"] = d.config.get("settings", {})
        out["schedules"] = defaults.schedule_targets(d)
        out["capabilities"] = {
            ct: (ct in d.enabled_capabilities()) for ct in d.CAPABILITY_TYPES
        } if d.is_camera else None
        out["entities"] = all_entities
    return out


async def _load_sessions_for_days(
    request: web.Request,
    days: int,
    *,
    device_id: int | None = None,
    pet_id: int | None = None,
) -> tuple[list[dict[str, Any]], str, str]:
    """Load grouped timeline sessions across the last `days` local calendar days."""
    store = request.app.get(EVENT_STORE)
    if store is None:
        return [], "", ""

    today = datetime.now().date()
    sessions: list[dict[str, Any]] = []
    start_label = (today - timedelta(days=days - 1)).strftime(DATE_FORMAT)
    end_label = today.strftime(DATE_FORMAT)

    for offset in range(days):
        day_str = (today - timedelta(days=offset)).strftime(DATE_FORMAT)
        start_ts, end_ts, _ = local_day_bounds(day_str)
        rows = await store.query_timeline(
            device_id=device_id, start_ts=start_ts, end_ts=end_ts, limit=2000,
        )
        day_sessions = ingest.group_sessions(rows)
        if pet_id is not None:
            day_sessions = [s for s in day_sessions if s.get("pet_id") == pet_id]
        sessions.extend(day_sessions)

    sessions.sort(key=lambda s: s.get("display_ts") or s.get("ts") or 0, reverse=True)
    return sessions, start_label, end_label


def _resolve_pet_filter(pets: dict[int, dict[str, Any]], raw_pet: str | None) -> int | None:
    """Resolve `?pet=` by numeric ID or case-insensitive pet name."""
    if not raw_pet:
        return None
    text = raw_pet.strip()
    pid = to_int(text, None)
    if pid is not None:
        return pid
    low = text.lower()
    for p_id, pet in pets.items():
        if (pet.get("name") or "").strip().lower() == low:
            return p_id
    return -1  # non-matching sentinel so caller gets empty result rather than all pets


def _format_session(s: dict[str, Any], reg: Any, pets: dict[int, dict[str, Any]],
                    media_root: str, public_url: str) -> dict[str, Any]:
    dev = reg.get(s.get("device_id"))
    device_type = s.get("device_type") or (dev.device_type if dev else None)
    content = s.get("content") or {}
    slots = _session_media_urls(s.get("media") or [], media_root)
    label = (
        None if s["kind"] == "visit"
        else decode.event_label(s.get("event_type"), content, device_type, s.get("state"))
    )
    out: dict[str, Any] = {
        "id": s["id"],
        "kind": s["kind"],
        "event_kind": s.get("event_kind"),
        "event_type": s.get("event_type"),
        "related_event": s.get("related_event"),
        "device_id": s.get("device_id"),
        "device_type": device_type,
        "device_name": device_display_name(dev.device_type) if dev else (device_type or ""),
        "ts": s.get("ts"),
        "display_ts": s.get("display_ts") or s.get("ts"),
        "pet_id": s.get("pet_id"),
        **_pet_fields(pets, s.get("pet_id")),
        "label": label,
        "duration_sec": s.get("duration_sec"),
        "weight": s.get("weight"),
        "bits": decode.summary_bits(s.get("event_type"), content),
        "media": slots if _has_media(slots) else None,
    }
    if public_url and out["media"]:
        m = out["media"]
        out["public_media"] = {
            "snapshot_url": _public_media_url(public_url, m.get("snapshot_url")),
            "highlight_url": _public_media_url(public_url, m.get("highlight_url")),
            "playback_url": _public_media_url(public_url, m.get("playback_url")),
            "waste": [_public_media_url(public_url, p) for p in m.get("waste") or []],
            "health": [_public_media_url(public_url, p) for p in m.get("health") or []],
        }
    return out


# --- Handlers ---------------------------------------------------------------

async def api_v1_health(request: web.Request) -> web.Response:
    """Unauthenticated liveness probe for Docker/Caddy healthchecks."""
    return web.json_response({"ok": True, "service": "petkit-local"})


#: What each preset shows, by kind of quantity. Values on the wire never change
#: (grams, °C, mL, m³, as the devices report them); this is the contract both
#: the portal and the iOS app render from, so a new kind is added HERE first.
#: "ca" is Canadian practice, which is mixed: people weigh themselves and their
#: pets in pounds but buy food by the gram and read °C.
UNIT_PRESETS: dict[str, dict[str, str]] = {
    "metric": {"pet_weight": "kg", "litter_weight": "kg", "food": "g",
               "temperature": "°C", "water": "mL", "air": "m³"},
    "ca": {"pet_weight": "lb", "litter_weight": "kg", "food": "g",
           "temperature": "°C", "water": "mL", "air": "m³"},
    "us": {"pet_weight": "lb", "litter_weight": "lb", "food": "oz",
           "temperature": "°F", "water": "fl oz", "air": "ft³"},
}


def _units(request: web.Request) -> str:
    value = (request.app.get("live_config") or {}).get("units") or "metric"
    return value if value in UNIT_PRESETS else "metric"


async def api_v1_preferences(request: web.Request) -> web.Response:
    """GET/POST the display preferences shared by every client (`units`).

    On /api/v1 rather than the session-only settings route because the iOS
    app, which holds only the Bearer token, renders from the same preference.
    It is display-only: nothing a device does changes with it.
    """
    if (denied := _check_auth(request)) is not None:
        return denied
    if request.method == "POST":
        body = await _json_body(request)
        units = body.get("units") if isinstance(body, dict) else None
        if units not in UNIT_PRESETS:
            return web.json_response(
                {"ok": False, "error": f"units must be one of {', '.join(UNIT_PRESETS)}"},
                status=400)
        live = request.app.get("live_config")
        if not isinstance(live, dict):
            return web.json_response({"ok": False, "error": "not writable"}, status=400)
        live["units"] = units
        persist_overrides(request, {"units": units})
    units = _units(request)
    return web.json_response({"ok": True, "units": units, "display": UNIT_PRESETS[units],
                              "presets": UNIT_PRESETS})


async def api_v1_devices(request: web.Request) -> web.Response:
    denied = _check_auth(request)
    if denied:
        return denied
    reg = request.app[REGISTRY]
    go2rtc = request.app.get(GO2RTC)
    public_url = request.app[CFG].get("public_url", "")
    guard = request.app.get(FEED_GUARD)
    cfg = request.app[CFG]
    devices = [_serialize_device(d, go2rtc, public_url, include_detail=False,
                                 feed_guard=guard, cfg=cfg) for d in reg.all()]
    online = sum(1 for d in devices if d["online"])
    return web.json_response({
        "ok": True,
        "count": len(devices),
        "online_count": online,
        "devices": devices,
    })


async def api_v1_device_detail(request: web.Request) -> web.Response:
    denied = _check_auth(request)
    if denied:
        return denied
    reg = request.app[REGISTRY]
    d = _resolve_device_ref(reg, request.match_info["id"])
    if d is None:
        return web.json_response({"ok": False, "error": "device not found"}, status=404)
    go2rtc = request.app.get(GO2RTC)
    public_url = request.app[CFG].get("public_url", "")
    return web.json_response({
        "ok": True,
        "device": _serialize_device(d, go2rtc, public_url, include_detail=True,
                                    feed_guard=request.app.get(FEED_GUARD),
                                    cfg=request.app[CFG]),
    })


async def api_v1_pets(request: web.Request) -> web.Response:
    denied = _check_auth(request)
    if denied:
        return denied
    if request.app.get(PET_REGISTRY) is None:
        return web.json_response({"ok": False, "error": "pet registry not available"}, status=400)
    pets_map = await _pets_by_id(request)
    pets = [
        {
            "id": p["id"],
            "name": p.get("name"),
            "weight": p.get("weight"),
            "device_ids": p.get("device_ids") or [],
            "face_count": len(p.get("faces") or []),
        }
        for p in pets_map.values()
    ]
    return web.json_response({"ok": True, "count": len(pets), "pets": pets})


async def api_v1_pets_summary(request: web.Request) -> web.Response:
    denied = _check_auth(request)
    if denied:
        return denied
    if request.app.get(EVENT_STORE) is None:
        return web.json_response({"ok": False, "error": "event store not available"}, status=400)

    days = max(1, min(MAX_SUMMARY_DAYS, to_int(request.query.get("days"), 7) or 7))
    pets_map = await _pets_by_id(request)
    sessions, start_label, end_label = await _load_sessions_for_days(request, days)

    stats: dict[int, dict[str, Any]] = {}
    for pid, pet in pets_map.items():
        stats[pid] = {
            "pet_id": pid,
            "name": pet.get("name"),
            "profile_weight": pet.get("weight"),
            "toilet_visits": 0,
            "_durations": [],
            "_weights": [],
            "eating_events": 0,
            "drinking_events": 0,
            "pet_detections": 0,
            "last_seen_ts": None,
            "last_toilet_ts": None,
        }

    unattributed = {
        "toilet_visits": 0,
        "eating_events": 0,
        "drinking_events": 0,
        "other_events": 0,
    }

    for s in sessions:
        pid = s.get("pet_id")
        ek = s.get("event_kind") or ""
        kind = s.get("kind") or ""
        ts = s.get("display_ts") or s.get("ts")
        is_toilet = kind == "visit" or ek == codes.KIND_TOILET
        is_eat = ek == codes.KIND_FEEDING
        is_drink = ek == codes.KIND_DRINKING
        is_pet_detect = ek == codes.KIND_PET

        if pid is None or pid not in stats:
            if is_toilet:
                unattributed["toilet_visits"] += 1
            elif is_eat:
                unattributed["eating_events"] += 1
            elif is_drink:
                unattributed["drinking_events"] += 1
            else:
                unattributed["other_events"] += 1
            continue

        row = stats[pid]
        if ts is not None and (row["last_seen_ts"] is None or ts > row["last_seen_ts"]):
            row["last_seen_ts"] = ts
        if is_toilet:
            row["toilet_visits"] += 1
            if ts is not None and (row["last_toilet_ts"] is None or ts > row["last_toilet_ts"]):
                row["last_toilet_ts"] = ts
            dur = to_float(s.get("duration_sec"), None)
            if dur is not None and dur >= 0:
                row["_durations"].append(dur)
            w = to_float(s.get("weight"), None)
            if w is not None and w > 0:
                row["_weights"].append((ts or 0.0, w))
        elif is_eat:
            row["eating_events"] += 1
        elif is_drink:
            row["drinking_events"] += 1
        elif is_pet_detect:
            row["pet_detections"] += 1

    pets_out: list[dict[str, Any]] = []
    for row in stats.values():
        durs = row.pop("_durations")
        weights = row.pop("_weights")
        row["avg_toilet_duration_sec"] = round(sum(durs) / len(durs), 1) if durs else None
        if weights:
            weights.sort(key=lambda pair: pair[0])
            vals = [w for _, w in weights]
            row["weight_stats"] = {
                "latest": vals[-1],
                "min": min(vals),
                "max": max(vals),
                "avg": round(sum(vals) / len(vals), 1),
                "samples": len(vals),
            }
        else:
            row["weight_stats"] = None
        pets_out.append(row)

    return web.json_response({
        "ok": True,
        "days": days,
        "start_date": start_label,
        "end_date": end_label,
        "total_sessions": len(sessions),
        "pets": pets_out,
        "unattributed": unattributed,
    })


async def api_v1_events(request: web.Request) -> web.Response:
    denied = _check_auth(request)
    if denied:
        return denied
    if request.app.get(EVENT_STORE) is None:
        return web.json_response({"ok": False, "error": "event store not available"}, status=400)

    days = max(1, min(MAX_EVENT_DAYS, to_int(request.query.get("days"), 3) or 3))
    limit = max(1, min(MAX_EVENT_LIMIT, to_int(request.query.get("limit"), 50) or 50))
    filt = (request.query.get("filter") or "all").strip()

    reg = request.app[REGISTRY]
    did: int | None = None
    raw_device = (request.query.get("device") or "").strip()
    if raw_device:
        resolved = _resolve_device_ref(reg, raw_device)
        if resolved is None:
            return web.json_response({
                "ok": True, "days": days, "count": 0, "events": [],
                "note": f"no device matching {raw_device!r}",
            })
        did = resolved.petkit_id

    pets_map = await _pets_by_id(request)
    pet_id = _resolve_pet_filter(pets_map, request.query.get("pet"))
    if pet_id == -1:
        return web.json_response({
            "ok": True, "days": days, "count": 0, "events": [],
            "note": f"no pet matching {request.query.get('pet')!r}",
        })

    sessions, start_label, end_label = await _load_sessions_for_days(
        request, days, device_id=did, pet_id=pet_id,
    )
    filtered = [s for s in sessions if ingest.matches_filter(s, filt)]

    media_root = request.app[CFG].get("media_root", "")
    public_url = request.app[CFG].get("public_url", "")
    items = [
        _format_session(s, reg, pets_map, media_root, public_url)
        for s in filtered[:limit]
    ]
    return web.json_response({
        "ok": True,
        "days": days,
        "start_date": start_label,
        "end_date": end_label,
        "total_matching": len(filtered),
        "count": len(items),
        "events": items,
    })


def _pick_image_from_media(media: dict[str, Any] | None, kind: str) -> tuple[str, str] | None:
    """Return `(rel_path, resolved_kind)` from formatted media slots."""
    if not media:
        return None
    if kind == "waste":
        waste = media.get("waste") or []
        return (waste[0], "waste") if waste else None
    if kind == "health":
        health = media.get("health") or []
        return (health[0], "health") if health else None
    if kind in ("poster", "snapshot"):
        path = media.get("poster_url") or media.get("snapshot_url")
        return (path, "snapshot") if path else None
    # kind == "any": prefer poster/snapshot, then waste, then health, then highlight/playback thumb
    for slot_kind, candidate in (
        ("snapshot", media.get("snapshot_url")),
        ("poster", media.get("poster_url")),
        ("waste", (media.get("waste") or [None])[0]),
        ("health", (media.get("health") or [None])[0]),
        ("video_thumb", media.get("highlight_url") or media.get("playback_url")),
    ):
        if candidate:
            return candidate, slot_kind
    return None


async def api_v1_media_latest(request: web.Request) -> web.Response:
    """Find the newest still snapshot/waste/health image matching optional filters."""
    denied = _check_auth(request)
    if denied:
        return denied
    if request.app.get(EVENT_STORE) is None:
        return web.json_response({"ok": False, "error": "event store not available"}, status=400)

    days = max(1, min(MAX_EVENT_DAYS, to_int(request.query.get("days"), 7) or 7))
    kind = (request.query.get("kind") or "any").strip().lower()
    if kind not in ("any", "snapshot", "poster", "waste", "health"):
        return web.json_response({"ok": False, "error": f"invalid kind {kind!r}"}, status=400)

    reg = request.app[REGISTRY]
    did: int | None = None
    raw_device = (request.query.get("device") or "").strip()
    if raw_device:
        resolved = _resolve_device_ref(reg, raw_device)
        if resolved is None:
            return web.json_response({"ok": False, "error": f"no device matching {raw_device!r}"}, status=404)
        did = resolved.petkit_id

    pets_map = await _pets_by_id(request)
    pet_id = _resolve_pet_filter(pets_map, request.query.get("pet"))
    if pet_id == -1:
        return web.json_response({"ok": False, "error": f"no pet matching {request.query.get('pet')!r}"}, status=404)

    sessions, _, _ = await _load_sessions_for_days(request, days, device_id=did, pet_id=pet_id)
    media_root = request.app[CFG].get("media_root", "")
    public_url = request.app[CFG].get("public_url", "")

    for s in sessions:
        formatted = _format_session(s, reg, pets_map, media_root, public_url)
        picked = _pick_image_from_media(formatted.get("media"), kind)
        if picked is not None:
            rel_path, resolved_kind = picked
            encoded = quote(rel_path.lstrip("/"), safe="/")
            return web.json_response({
                "ok": True,
                "path": rel_path,
                "kind": resolved_kind,
                "event_id": formatted["id"],
                "device_id": formatted["device_id"],
                "device_name": formatted["device_name"],
                "pet_id": formatted["pet_id"],
                "pet_name": formatted["pet_name"],
                "ts": formatted["display_ts"],
                "label": formatted["label"],
                "media_api_path": f"/api/v1/media/{encoded}",
                "thumb_api_path": f"/api/v1/media/thumb/{encoded}",
                "public_url": _public_media_url(public_url, rel_path),
            })

    return web.json_response({"ok": False, "error": "no matching snapshot found"}, status=404)


async def api_v1_media_file(request: web.Request) -> web.StreamResponse:
    denied = _check_auth(request)
    if denied:
        return denied
    return await api_media_file(request)


async def api_v1_media_thumb(request: web.Request) -> web.StreamResponse:
    denied = _check_auth(request)
    if denied:
        return denied
    return await api_media_thumb(request)


async def api_v1_feed(request: web.Request) -> web.Response:
    """Dispense food portions with per-call and rolling 6-hour safety caps."""
    denied = _check_auth(request)
    if denied:
        return denied
    reg = request.app[REGISTRY]
    d = _resolve_device_ref(reg, request.match_info["id"])
    if d is None:
        return web.json_response({"ok": False, "error": "device not found"}, status=404)
    if not d.is_feeder:
        return web.json_response({"ok": False, "error": f"device {d.petkit_id} is not a feeder"}, status=400)

    body = await _json_body(request)
    is_dual = d.device_type.lower() in DEVICE_TYPES_FEEDER_DUAL

    if is_dual:
        raw1 = body.get("hopper1", body.get("amount1", 0))
        raw2 = body.get("hopper2", body.get("amount2", 0))
    else:
        raw1 = body.get("portions", body.get("amount", body.get("hopper1", 0)))
        raw2 = 0

    if isinstance(raw1, bool) or isinstance(raw2, bool):
        return web.json_response({"ok": False, "error": "portion amounts must be integers"}, status=400)
    a1 = to_int(raw1, None)
    a2 = to_int(raw2, None)
    if a1 is None or a2 is None or a1 < 0 or a2 < 0:
        return web.json_response({"ok": False, "error": "portion amounts must be non-negative integers"}, status=400)
    total = a1 + a2
    if total <= 0:
        return web.json_response({"ok": False, "error": "must request at least 1 portion"}, status=400)

    max_per_call, max_per_6h = _feed_limits(request.app[CFG])

    if total > max_per_call:
        return web.json_response({
            "ok": False,
            "error": f"refused: requested {total} portions exceeds per-call safety cap ({max_per_call})",
            "max_per_call": max_per_call,
        }, status=400)

    guard: FeedRateLimiter = request.app[FEED_GUARD]
    used_6h = guard.used(d.petkit_id)
    if used_6h + total > max_per_6h:
        return web.json_response({
            "ok": False,
            "error": (
                f"refused: rolling 6-hour safety cap exceeded "
                f"({used_6h} already dispensed + {total} requested > {max_per_6h})"
            ),
            "used_6h": used_6h,
            "remaining_6h": max(0, max_per_6h - used_6h),
            "max_per_6h": max_per_6h,
            "reset_in_sec": guard.next_reset_seconds(d.petkit_id),
        }, status=429)

    # Single-hopper feeders scale by 10 per portion (see ha/commands.py).
    wire_a1 = a1 if is_dual else a1 * 10
    suffix, envelope = _feed(d, wire_a1, a2)
    reg.save()
    resp = await _deliver(request.app[HUB], request.app.get(BRIDGE), d, suffix, envelope, "auto")
    guard.record(d.petkit_id, total)
    new_used = guard.used(d.petkit_id)

    delivered = "heartbeat-queue"
    try:
        delivered = json.loads(resp.text).get("delivered", delivered)
    except Exception:
        pass

    return web.json_response({
        "ok": True,
        "delivered": delivered,
        "device_id": d.petkit_id,
        "hopper1": a1,
        "hopper2": a2 if is_dual else 0,
        "used_6h": new_used,
        "remaining_6h": max(0, max_per_6h - new_used),
        "max_per_6h": max_per_6h,
    })


def _cat_in_litter_box(d: Device) -> bool:
    """True when the litter box currently reports cat occupancy."""
    state = d.state or {}
    if to_int(state.get("petInTime"), 0) > 0:
        return True
    if bool(state.get("petIn")):
        return True
    return False


async def api_v1_clean(request: web.Request) -> web.Response:
    """Trigger a safe litter box action (blocks destructive actions & checks cat presence)."""
    denied = _check_auth(request)
    if denied:
        return denied
    reg = request.app[REGISTRY]
    d = _resolve_device_ref(reg, request.match_info["id"])
    if d is None:
        return web.json_response({"ok": False, "error": "device not found"}, status=404)
    if not d.is_litter:
        return web.json_response({"ok": False, "error": f"device {d.petkit_id} is not a litter box"}, status=400)

    body = await _json_body(request)
    requested = str(body.get("action", "clean")).strip().lower()
    action_key = SAFE_LITTER_ACTIONS.get(requested)
    if not action_key:
        return web.json_response({
            "ok": False,
            "error": f"action {requested!r} is not permitted via agent API",
            "allowed_actions": sorted({"clean", "deodorize", "level", "light", "pause", "resume", "reset"}),
        }, status=403)

    # `force` must be the JSON literal true: a truthy string is how a lock
    # gets bypassed by a client that only meant to send a form field.
    force = body.get("force") is True
    overridden = False
    if action_key in MOTOR_LITTER_ACTIONS and _cat_in_litter_box(d):
        if not force:
            return web.json_response({
                "ok": False,
                "error": "refused: cat currently detected in litter box",
                "device_id": d.petkit_id,
                "action": action_key,
                "cat_inside": True,
                "override_available": _override_enabled(request),
            }, status=409)
        why_not = _check_override(request)
        if why_not:
            return web.json_response({
                "ok": False,
                "error": f"refused: {why_not}",
                "device_id": d.petkit_id,
                "action": action_key,
                "cat_inside": True,
                "override_available": _override_enabled(request),
            }, status=403)
        overridden = True
        log.warning("cat-inside lock OVERRIDDEN for %s on device %s (petInTime=%r petIn=%r)",
                    action_key, d.petkit_id,
                    (d.state or {}).get("petInTime"), (d.state or {}).get("petIn"))

    fn = LITTER_ACTIONS[action_key]
    suffix, envelope = fn(d)
    resp = await _deliver(request.app[HUB], request.app.get(BRIDGE), d, suffix, envelope, "auto")
    delivered = "heartbeat-queue"
    try:
        delivered = json.loads(resp.text).get("delivered", delivered)
    except Exception:
        pass
    return web.json_response({
        "ok": True,
        "delivered": delivered,
        "device_id": d.petkit_id,
        "action": action_key,
        "override": overridden,
    })


async def api_v1_fountain(request: web.Request) -> web.Response:
    """Trigger a safe fountain action or update `flow_mode`."""
    denied = _check_auth(request)
    if denied:
        return denied
    reg = request.app[REGISTRY]
    d = _resolve_device_ref(reg, request.match_info["id"])
    if d is None:
        return web.json_response({"ok": False, "error": "device not found"}, status=404)
    if not d.is_water_fountain:
        return web.json_response({"ok": False, "error": f"device {d.petkit_id} is not a water fountain"}, status=400)

    body = await _json_body(request)
    action_raw = body.get("action")
    flow_mode = body.get("flow_mode")

    if not action_raw and not flow_mode:
        return web.json_response({
            "ok": False,
            "error": "provide 'action' or 'flow_mode'",
            "allowed_actions": sorted({"flush", "refill", "water_change", "pause", "resume"}),
            "allowed_flow_modes": sorted(VALID_FLOW_MODES),
        }, status=400)

    results: list[dict[str, Any]] = []

    if action_raw:
        action_key = SAFE_FOUNTAIN_ACTIONS.get(str(action_raw).strip().lower())
        if not action_key:
            return web.json_response({
                "ok": False,
                "error": f"action {action_raw!r} is not permitted via agent API",
                "allowed_actions": sorted({"flush", "refill", "water_change", "pause", "resume"}),
            }, status=403)
        suffix, envelope = FOUNTAIN_ACTIONS[action_key](d)
        resp = await _deliver(request.app[HUB], request.app.get(BRIDGE), d, suffix, envelope, "auto")
        delivered = "heartbeat-queue"
        try:
            delivered = json.loads(resp.text).get("delivered", delivered)
        except Exception:
            pass
        results.append({"action": action_key, "delivered": delivered})

    if flow_mode:
        mode = str(flow_mode).strip().lower()
        if mode not in VALID_FLOW_MODES:
            return web.json_response({
                "ok": False,
                "error": f"invalid flow_mode {flow_mode!r}",
                "allowed_flow_modes": sorted(VALID_FLOW_MODES),
            }, status=400)
        ent = next((e for e in get_entities_for_device(d) if e.key == "flow_mode"), None)
        if ent is None:
            return web.json_response({
                "ok": False,
                "error": f"device {d.petkit_id} ({d.device_type}) does not support flow_mode",
            }, status=400)
        try:
            cmd = handle_ha_command(d, ent, mode)
        except Refused as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=400)
        reg.save()
        if cmd is not None:
            suffix, envelope = cmd
            resp = await _deliver(request.app[HUB], request.app.get(BRIDGE), d, suffix, envelope, "auto")
            delivered = "heartbeat-queue"
            try:
                delivered = json.loads(resp.text).get("delivered", delivered)
            except Exception:
                pass
            results.append({"flow_mode": mode, "delivered": delivered})

    return web.json_response({
        "ok": True,
        "device_id": d.petkit_id,
        "results": results,
    })
