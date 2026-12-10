"""Tests for VPS hardening (allowlist, bucket, go2rtc bind) and /api/v1/* agent API."""
from __future__ import annotations

import json
import os
import tempfile
import time

from aiohttp.test_utils import TestClient, TestServer

from petkit_local.ai.pets import PetRegistry
from petkit_local.devices.ble import BLERegistry
from petkit_local.devices.registry import DeviceRegistry
from petkit_local.events import codes
from petkit_local.events.store import EventStore
from petkit_local.http.bucket import create_bucket_app
from petkit_local.http.middleware.allowlist import (
    normalize_device_token, parse_allowed_devices,
)
from petkit_local.http.server import create_app
from petkit_local.media.go2rtc import Go2rtc, render_config
from petkit_local.web.hub import EventHub
from petkit_local.web.panel import create_panel_app


class _FakeBridge:
    def __init__(self, connected: bool = False) -> None:
        self._client = object() if connected else None
        self.sent: list[tuple[int, str, object]] = []

    async def publish_to_device(self, device, suffix, payload):
        self.sent.append((device.petkit_id, suffix, payload))


async def _mk_client(app) -> TestClient:
    c = TestClient(TestServer(app))
    await c.start_server()
    return c


def _seed_three_devices(reg: DeviceRegistry):
    t5 = reg.get_or_create(101, "t5", serial_number="SN_T5_001")
    t5.mac = "84:FC:14:10:83:EB"
    t5.online = True
    t5.state = {"sandWeight": 3200, "boxFull": 0, "petInTime": 0, "ip": "192.168.1.189", "streamAvailable": True}

    d4sh = reg.get_or_create(102, "d4sh", serial_number="SN_D4SH_001")
    d4sh.mac = "0C:CD:B4:46:37:46"
    d4sh.online = True
    d4sh.state = {"food1": 2, "food2": 2, "ip": "192.168.1.186"}

    w7h = reg.get_or_create(103, "w7h", serial_number="SN_W7H_001")
    w7h.mac = "14:0A:02:73:C5:D5"
    w7h.online = False
    w7h.state = {"ip": "192.168.1.196"}

    return t5, d4sh, w7h


async def test_v1_auth_and_health():
    reg = DeviceRegistry()
    _seed_three_devices(reg)
    cfg = {
        "api_url": "http://petkit-dev.jackh.cloud/6/",
        "api_token": "super-secret-token",
        "public_url": "https://petkit.jackh.cloud",
        "media_root": "",
    }
    app = create_panel_app(reg, BLERegistry(), EventHub(), cfg, _FakeBridge())
    c = await _mk_client(app)
    try:
        # Health probe is unauthenticated
        r = await c.get("/api/v1/health")
        assert r.status == 200
        assert (await r.json())["ok"] is True

        # Protected routes reject missing/bad tokens
        assert (await c.get("/api/v1/devices")).status == 401
        assert (await c.get("/api/v1/devices", headers={"Authorization": "Bearer wrong"})).status == 401

        # Valid token succeeds
        headers = {"Authorization": "Bearer super-secret-token"}
        r = await c.get("/api/v1/devices", headers=headers)
        assert r.status == 200
        body = await r.json()
        assert body["ok"] is True
        assert body["count"] == 3
        assert body["online_count"] == 2

        # Resolve by category and codename
        r_litter = await c.get("/api/v1/devices/litter", headers=headers)
        assert r_litter.status == 200
        litter = (await r_litter.json())["device"]
        assert litter["id"] == 101
        assert litter["category"] == "litter"
        assert "dump_litter" not in litter["safe_actions"]
        assert "maintenance_start" not in litter["safe_actions"]
        assert litter["live_stream"]["available"] is True
        assert litter["live_stream"]["public_live_url"] == "https://petkit.jackh.cloud/live/stream.html?src=101"
        assert litter["live_stream"]["always_on"] is False

        r_feeder = await c.get("/api/v1/devices/d4sh", headers=headers)
        assert r_feeder.status == 200
        assert (await r_feeder.json())["device"]["id"] == 102
    finally:
        await c.close()


async def test_v1_feed_guardrails():
    reg = DeviceRegistry()
    t5, d4sh, _ = _seed_three_devices(reg)
    cfg = {
        "api_url": "http://petkit-dev.jackh.cloud/6/",
        "api_token": "tok",
        "feed_max_portions_per_call": 3,
        "feed_max_portions_per_6h": 5,
    }
    app = create_panel_app(reg, BLERegistry(), EventHub(), cfg, _FakeBridge(connected=False))
    c = await _mk_client(app)
    headers = {"Authorization": "Bearer tok"}
    try:
        # Non-feeder rejected
        r = await c.post(f"/api/v1/devices/{t5.petkit_id}/feed", json={"hopper1": 1}, headers=headers)
        assert r.status == 400

        # Exceeds per-call cap (3)
        r = await c.post(f"/api/v1/devices/{d4sh.petkit_id}/feed", json={"hopper1": 2, "hopper2": 2}, headers=headers)
        assert r.status == 400
        assert "per-call safety cap" in (await r.json())["error"]

        # Valid feed #1 (3 portions)
        r = await c.post(f"/api/v1/devices/{d4sh.petkit_id}/feed", json={"hopper1": 2, "hopper2": 1}, headers=headers)
        assert r.status == 200
        body = await r.json()
        assert body["ok"] is True
        assert body["used_6h"] == 3
        assert body["remaining_6h"] == 2
        assert len(d4sh.command_queue) == 1
        assert d4sh.command_queue[-1]["params"]["amount1"] == 2
        assert d4sh.command_queue[-1]["params"]["amount2"] == 1

        # Valid feed #2 (2 portions -> hits 5/5)
        r = await c.post("/api/v1/devices/feeder/feed", json={"hopper1": 2}, headers=headers)
        assert r.status == 200
        assert (await r.json())["remaining_6h"] == 0

        # Feed #3 exceeds rolling 6h cap -> 429
        r = await c.post("/api/v1/devices/feeder/feed", json={"hopper1": 1}, headers=headers)
        assert r.status == 429
        body = await r.json()
        assert body["ok"] is False
        assert body["used_6h"] == 5
        assert body["remaining_6h"] == 0
    finally:
        await c.close()


async def test_v1_clean_and_fountain_guardrails():
    reg = DeviceRegistry()
    t5, _, w7h = _seed_three_devices(reg)
    app = create_panel_app(reg, BLERegistry(), EventHub(), {"api_token": "tok"}, _FakeBridge())
    c = await _mk_client(app)
    headers = {"Authorization": "Bearer tok"}
    try:
        # Destructive litter action blocked with 403
        r = await c.post(f"/api/v1/devices/{t5.petkit_id}/clean", json={"action": "dump_litter"}, headers=headers)
        assert r.status == 403

        # Cat currently inside -> 409 Conflict for clean/level
        t5.state["petInTime"] = 42
        r = await c.post("/api/v1/devices/litter/clean", json={"action": "clean"}, headers=headers)
        assert r.status == 409
        assert "cat currently detected" in (await r.json())["error"]

        # Once cat leaves -> succeeds
        t5.state["petInTime"] = 0
        r = await c.post("/api/v1/devices/litter/clean", json={"action": "clean"}, headers=headers)
        assert r.status == 200
        assert (await r.json())["action"] == "cleaning_start"
        assert len(t5.command_queue) == 1

        # Fountain safe action + flow_mode
        r = await c.post(f"/api/v1/devices/{w7h.petkit_id}/fountain", json={"action": "flush"}, headers=headers)
        assert r.status == 200
        assert (await r.json())["results"][0]["action"] == "fountain_flush"

        r = await c.post("/api/v1/devices/fountain/fountain", json={"flow_mode": "intermittent"}, headers=headers)
        assert r.status == 200
        assert (await r.json())["results"][0]["flow_mode"] == "intermittent"

        # reset_filter blocked via agent API
        r = await c.post("/api/v1/devices/fountain/fountain", json={"action": "reset_filter"}, headers=headers)
        assert r.status == 403
    finally:
        await c.close()


async def test_v1_cat_inside_override_needs_its_own_secret():
    reg = DeviceRegistry()
    t5, d4sh, _ = _seed_three_devices(reg)
    cfg = {"api_token": "tok", "api_override_token": "human-only"}
    app = create_panel_app(reg, BLERegistry(), EventHub(), cfg, _FakeBridge())
    c = await _mk_client(app)
    headers = {"Authorization": "Bearer tok"}
    url = "/api/v1/devices/litter/clean"
    try:
        t5.state["petInTime"] = 42

        # Unforced: still 409, and it says an override exists.
        r = await c.post(url, json={"action": "clean"}, headers=headers)
        assert r.status == 409
        body = await r.json()
        assert body["cat_inside"] is True and body["override_available"] is True

        # The Bearer token alone cannot force.
        r = await c.post(url, json={"action": "clean", "force": True}, headers=headers)
        assert r.status == 403
        r = await c.post(url, json={"action": "clean", "force": True},
                         headers={**headers, "X-Petkit-Override": "wrong"})
        assert r.status == 403
        assert len(t5.command_queue) == 0

        # A truthy string is not `true`.
        r = await c.post(url, json={"action": "clean", "force": "true"},
                         headers={**headers, "X-Petkit-Override": "human-only"})
        assert r.status == 409

        # The right secret forces it through.
        r = await c.post(url, json={"action": "level", "force": True},
                         headers={**headers, "X-Petkit-Override": "human-only"})
        assert r.status == 200
        body = await r.json()
        assert body["override"] is True and body["action"] == "level_litter"
        assert len(t5.command_queue) == 1

        # The override secret is not a substitute for the Bearer token.
        r = await c.post(url, json={"action": "clean", "force": True},
                         headers={"X-Petkit-Override": "human-only"})
        assert r.status == 401

        # Device documents expose the lock and the feed cap as reads.
        r = await c.get("/api/v1/devices/litter", headers=headers)
        assert (await r.json())["device"]["cat_inside"] is True
        r = await c.post(f"/api/v1/devices/{d4sh.petkit_id}/feed",
                         json={"hopper1": 1, "hopper2": 1}, headers=headers)
        assert r.status == 200
        r = await c.get(f"/api/v1/devices/{d4sh.petkit_id}", headers=headers)
        cap = (await r.json())["device"]["feed_cap"]
        assert cap["used_6h"] == 2 and cap["max_per_call"] == 3
        assert cap["remaining_6h"] == cap["max_per_6h"] - 2
        assert 0 < cap["reset_in_sec"] <= 6 * 3600
    finally:
        await c.close()


async def test_v1_cat_inside_override_disabled_without_a_secret():
    reg = DeviceRegistry()
    t5, _, _ = _seed_three_devices(reg)
    app = create_panel_app(reg, BLERegistry(), EventHub(), {"api_token": "tok"}, _FakeBridge())
    c = await _mk_client(app)
    try:
        t5.state["petInTime"] = 42
        r = await c.post("/api/v1/devices/litter/clean", json={"action": "clean", "force": True},
                         headers={"Authorization": "Bearer tok", "X-Petkit-Override": ""})
        assert r.status == 403
        body = await r.json()
        assert body["override_available"] is False
        assert len(t5.command_queue) == 0
    finally:
        await c.close()


async def test_v1_pets_summary_events_and_latest_media():
    with tempfile.TemporaryDirectory() as tmp:
        media_root = os.path.join(tmp, "media")
        os.makedirs(os.path.join(media_root, "t5"), exist_ok=True)
        waste_jpg = os.path.join(media_root, "t5", "waste_1.jpg")
        with open(waste_jpg, "wb") as f:
            f.write(b"\xff\xd8\xff\xe0fakejpeg")

        store = EventStore(os.path.join(tmp, "petkit.db"))
        await store.connect()
        pets = PetRegistry(store, os.path.join(tmp, "faces"))
        mochi = await pets.create("Mochi", device_ids=[101], weight=4500)

        now = time.time() - 60
        ev_id = await store.upsert_event({
            "event_uid": "visit-1",
            "device_id": 101,
            "device_type": "t5",
            "event_type": "10",
            "event_kind": codes.KIND_TOILET,
            "ts": now,
            "pet_id": mochi["id"],
            "related_event": "evt_1",
            "content_json": json.dumps({
                "time_in": now - 75,
                "time_out": now,
                "pet_weight": 4520,
                "toiletEvent": 1,
            }),
        })
        await store.upsert_event({
            "event_uid": "eat-1",
            "device_id": 102,
            "device_type": "d4sh",
            "event_type": "4",
            "event_kind": codes.KIND_FEEDING,
            "ts": now - 300,
            "pet_id": mochi["id"],
            "related_event": "evt_eat_1",
            "content_json": json.dumps({"start_time": now - 320}),
        })
        await store.upsert_event({
            "event_uid": "drink-1",
            "device_id": 103,
            "device_type": "w7h",
            "event_type": "2",
            "event_kind": codes.KIND_DRINKING,
            "ts": now - 600,
            "pet_id": mochi["id"],
            "related_event": "evt_drink_1",
            "content_json": json.dumps({"start_time": now - 630}),
        })
        await store.upsert_media({
            "file_id": "m-waste-1",
            "event_id": ev_id,
            "device_id": 101,
            "related_event": "evt_1",
            "category": "wasteCheck",
            "status": "ready",
            "media_path": waste_jpg,
        })

        reg = DeviceRegistry()
        _seed_three_devices(reg)
        cfg = {
            "api_token": "tok",
            "media_root": media_root,
            "data_dir": tmp,
            "public_url": "https://petkit.jackh.cloud",
        }
        app = create_panel_app(
            reg, BLERegistry(), EventHub(), cfg, _FakeBridge(),
            event_store=store, pet_registry=pets,
        )
        c = await _mk_client(app)
        headers = {"Authorization": "Bearer tok"}
        try:
            r = await c.get("/api/v1/pets/summary?days=7", headers=headers)
            assert r.status == 200
            summary = await r.json()
            assert summary["ok"] is True
            assert len(summary["pets"]) == 1
            p0 = summary["pets"][0]
            assert p0["name"] == "Mochi"
            assert p0["toilet_visits"] == 1
            assert p0["eating_events"] == 1
            assert p0["drinking_events"] == 1
            assert p0["weight_stats"]["latest"] == 4520.0
            assert p0["avg_toilet_duration_sec"] == 75.0

            r = await c.get("/api/v1/events?days=3&device=litter&pet=mochi", headers=headers)
            assert r.status == 200
            ev_body = await r.json()
            assert ev_body["count"] == 1
            assert ev_body["events"][0]["pet_name"] == "Mochi"
            assert ev_body["events"][0]["media"]["waste"] == ["t5/waste_1.jpg"]
            assert ev_body["events"][0]["public_media"]["waste"] == ["https://petkit.jackh.cloud/api/v1/media/t5/waste_1.jpg"]

            r = await c.get("/api/v1/media/latest?device=litter&kind=waste", headers=headers)
            assert r.status == 200
            latest = await r.json()
            assert latest["ok"] is True
            assert latest["path"] == "t5/waste_1.jpg"
            assert latest["kind"] == "waste"

            # Fetch actual image bytes via authenticated /api/v1/media/
            r_unauth = await c.get(latest["media_api_path"])
            assert r_unauth.status == 401
            r_img = await c.get(latest["media_api_path"], headers=headers)
            assert r_img.status == 200
            assert (await r_img.read()).startswith(b"\xff\xd8\xff")
        finally:
            await c.close()
            await store.close()


async def test_allowlist_middleware_and_bucket():
    assert normalize_device_token("0C:CD:B4:46:37:46") == "0ccdb4463746"
    assert parse_allowed_devices("0C:CD:B4:46:37:46, SN_123") == frozenset({"0ccdb4463746", "sn_123"})

    reg = DeviceRegistry()
    t5, _, _ = _seed_three_devices(reg)
    app = create_app(reg, {
        "api_url": "http://petkit-dev.jackh.cloud/6/",
        "allowed_devices": "84:FC:14:10:83:EB",
    })
    c = await _mk_client(app)
    try:
        # Allowed device (resolved via registry ID -> matching MAC)
        r_ok = await c.get(
            "/6/t5/dev_syncTime",
            headers={"X-Device": f"id={t5.petkit_id}&type=T5"},
        )
        assert r_ok.status == 200

        # Unknown device rejected with 403
        r_no = await c.get(
            "/6/t5/dev_syncTime",
            headers={"X-Device": "id=999999&type=T5"},
        )
        assert r_no.status == 403
    finally:
        await c.close()

    with tempfile.TemporaryDirectory() as tmp:
        bapp = create_bucket_app(tmp, registry=reg, allowed_devices="84:FC:14:10:83:EB")
        bc = await _mk_client(bapp)
        try:
            r_ok = await bc.put(f"/t5/{t5.petkit_id}/eventImage/clip.jpg", data=b"abc")
            assert r_ok.status == 200
            r_no = await bc.put("/t5/999999/eventImage/clip.jpg", data=b"abc")
            assert r_no.status == 403
        finally:
            await bc.close()


def test_go2rtc_custom_api_listen():
    yaml = render_config({"101": "http://192.168.1.189/main.flv?audio=1"}, "/tmp/g.log", api_listen="0.0.0.0:1984")
    assert "listen: '0.0.0.0:1984'" in yaml
    g = Go2rtc(DeviceRegistry(), data_dir="/tmp", api_listen="0.0.0.0:1984")
    assert g._local_api_addr == "127.0.0.1:1984"


async def test_v1_units_preference_is_shared_and_persisted(tmp_path):
    """The portal and the iOS app render from one stored preference, and the
    Bearer token (all the app holds) may set it: it changes display only."""
    settings_path = tmp_path / "settings_overrides.json"
    cfg = {"api_token": "tok", "public_url": "", "media_root": "",
           "settings_path": str(settings_path)}
    live = {"units": "metric"}
    app = create_panel_app(DeviceRegistry(), BLERegistry(), EventHub(), cfg, _FakeBridge(),
                           live_config=live)
    c = await _mk_client(app)
    headers = {"Authorization": "Bearer tok"}
    try:
        assert (await c.get("/api/v1/preferences")).status == 401
        body = await (await c.get("/api/v1/preferences", headers=headers)).json()
        assert body["units"] == "metric" and body["display"]["pet_weight"] == "kg"

        r = await c.post("/api/v1/preferences", headers=headers, json={"units": "ca"})
        body = await r.json()
        assert r.status == 200 and body["units"] == "ca"
        # Canadian practice is mixed: pounds for the cat, grams for its food.
        assert body["display"] == {"pet_weight": "lb", "litter_weight": "kg", "food": "g",
                                   "temperature": "°C", "water": "mL", "air": "m³"}
        assert live["units"] == "ca"
        assert json.loads(settings_path.read_text())["units"] == "ca"

        r = await c.post("/api/v1/preferences", headers=headers, json={"units": "imperial"})
        assert r.status == 400 and live["units"] == "ca"
    finally:
        await c.close()
