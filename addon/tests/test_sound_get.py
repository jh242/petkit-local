"""`dev_sound_get` serves the sounds the panel uploaded, from the DEVICE app."""
from __future__ import annotations

import json
import os

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from petkit_local.devices.base import Device
from petkit_local.http.handlers import stubs


async def test_dev_sound_get_lists_uploaded_sounds_from_the_device_app(tmp_path, monkeypatch):
    """The device app keeps its config under "config", the panel under "cfg";
    the sound store read only "cfg", so every dev_sound_get raised KeyError and
    the middleware answered an empty list — no device ever saw a custom sound."""
    dev = Device(device_type="d4sh", petkit_id=42, serial_number="SN42")
    monkeypatch.setattr(stubs, "request_device", lambda request: dev)
    d = tmp_path / "sounds" / "42"
    os.makedirs(d)
    (d / "sounds.json").write_text(json.dumps(
        [{"id": 1, "name": "bell", "filename": "sound_1.mp3", "size": 3, "digest": "x"}]))

    app = web.Application()
    app["config"] = {"bucket_endpoint": "https://oss.example", "data_dir": str(tmp_path)}
    app.router.add_get("/6/d4sh/dev_sound_get", stubs.handle_sound_get)
    client = TestClient(TestServer(app))
    await client.start_server()
    try:
        r = await client.get("/6/d4sh/dev_sound_get")
        assert r.status == 200
        body = await r.json()
        assert body["result"][0]["url"] == "https://oss.example/sounds/42/sound_1.mp3"
    finally:
        await client.close()
