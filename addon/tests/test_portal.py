"""The web portal's sign-in, session cookie and auth gate (web/portal.py)."""
from __future__ import annotations

import tempfile
import time
from pathlib import Path

from aiohttp.test_utils import TestClient, TestServer

from petkit_local.devices.ble import BLERegistry
from petkit_local.devices.registry import DeviceRegistry
from petkit_local.web import portal
from petkit_local.web.hub import EventHub
from petkit_local.web.panel import create_panel_app


def _app(**cfg):
    reg = DeviceRegistry()
    t5 = reg.get_or_create(101, "t5", serial_number="SN_T5")
    t5.online = True
    t5.state = {"petInTime": 1}
    d4 = reg.get_or_create(102, "d4sh", serial_number="SN_D4")
    d4.online = True
    base = {"api_url": "", "media_root": "", "public_url": ""}
    base.update(cfg)
    return create_panel_app(reg, BLERegistry(), EventHub(), base, None), reg


async def _client(app) -> TestClient:
    c = TestClient(TestServer(app))
    await c.start_server()
    return c


async def _login(c: TestClient, password: str = "pw"):
    return await c.post("/portal/api/login", json={"password": password})


async def test_open_install_is_unchanged():
    """No password, no token: the HA Ingress / LAN behaviour, nothing gated."""
    app, _ = _app()
    c = await _client(app)
    try:
        assert (await c.get("/api/devices")).status == 200
        assert (await c.get("/api/v1/devices")).status == 200
        s = await (await c.get("/portal/api/session")).json()
        assert s["authenticated"] is True and s["auth"] == "open"
        assert s["login_required"] is False
        # Nothing to sign in with.
        assert (await _login(c)).status == 400
    finally:
        await c.close()


async def test_password_gates_everything_but_the_shell():
    app, _ = _app(portal_password="pw", api_token="tok")
    c = await _client(app)
    try:
        # The old panel and its API are behind the sign-in now.
        r = await c.get("/", allow_redirects=False)
        assert r.status == 302 and r.headers["Location"].startswith("/portal/")
        assert (await c.get("/api/devices")).status == 401
        assert (await c.get("/api/v1/devices")).status == 401
        assert (await c.get("/api/v1/auth/check")).status == 401
        # Reachable without signing in: health, the SPA shell, the session probe.
        assert (await c.get("/api/v1/health")).status == 200
        assert (await c.get("/portal/")).status == 200
        s = await (await c.get("/portal/api/session")).json()
        assert s["authenticated"] is False and s["login_required"] is True

        assert (await _login(c, "nope")).status == 401
        r = await _login(c)
        assert r.status == 200
        cookie = r.cookies[portal.SESSION_COOKIE]
        assert cookie["httponly"] and cookie["samesite"] == "Lax"

        assert (await c.get("/api/devices")).status == 200
        assert (await c.get("/api/v1/devices")).status == 200
        assert (await c.get("/api/v1/auth/check")).status == 200
        s = await (await c.get("/portal/api/session")).json()
        assert s["auth"] == "session"

        await c.post("/portal/api/logout")
        assert (await c.get("/api/v1/devices")).status == 401
    finally:
        await c.close()


async def test_bearer_still_works_with_a_password():
    app, _ = _app(portal_password="pw", api_token="tok")
    c = await _client(app)
    try:
        h = {"Authorization": "Bearer tok"}
        assert (await c.get("/api/v1/devices", headers=h)).status == 200
        assert (await c.get("/api/v1/auth/check", headers=h)).status == 200
    finally:
        await c.close()


async def test_bearer_cannot_reach_the_admin_routes():
    """The agent token stops at /api/v1: no raw commands, patchers or removal."""
    app, _ = _app(portal_password="pw", api_token="tok")
    c = await _client(app)
    try:
        h = {"Authorization": "Bearer tok"}
        assert (await c.get("/api/devices", headers=h)).status == 403
        r = await c.post("/api/devices/101/command", headers=h,
                         json={"action": "dump_litter"})
        assert r.status == 403
        assert (await c.delete("/api/devices/101", headers=h)).status == 403
        assert (await c.get("/api/settings", headers=h)).status == 403
        assert (await c.get("/", headers=h, allow_redirects=False)).status == 403
        # A signed-in person still can.
        await _login(c)
        assert (await c.get("/api/devices")).status == 200
    finally:
        await c.close()


async def test_password_without_token_still_protects_v1():
    """`_check_auth` used to wave everything through when no api_token was set."""
    app, _ = _app(portal_password="pw")
    c = await _client(app)
    try:
        assert (await c.get("/api/v1/devices")).status == 401
        await _login(c)
        assert (await c.get("/api/v1/devices")).status == 200
    finally:
        await c.close()


async def test_token_without_password_reports_no_way_in():
    app, _ = _app(api_token="tok")
    c = await _client(app)
    try:
        s = await (await c.get("/portal/api/session")).json()
        assert s["authenticated"] is False and s["login_configured"] is False
    finally:
        await c.close()


async def test_session_can_override_but_bearer_cannot():
    app, reg = _app(portal_password="pw", api_token="tok", api_override_token="ovr")
    c = await _client(app)
    try:
        h = {"Authorization": "Bearer tok"}
        body = {"action": "clean", "force": True}
        # The agent's Bearer token alone can never force the lock.
        r = await c.post("/api/v1/devices/101/clean", json=body, headers=h)
        assert r.status == 403
        assert reg.get(101).command_queue == []

        await _login(c)
        s = await (await c.get("/portal/api/session")).json()
        assert s["override_available"] is True
        # Without force, a person is refused like anyone else.
        r = await c.post("/api/v1/devices/101/clean", json={"action": "clean"})
        assert r.status == 409
        r = await c.post("/api/v1/devices/101/clean", json=body)
        assert r.status == 200
        assert (await r.json())["override"] is True
        assert len(reg.get(101).command_queue) == 1
    finally:
        await c.close()


async def test_no_override_secret_means_no_override_even_signed_in():
    app, reg = _app(portal_password="pw")
    c = await _client(app)
    try:
        await _login(c)
        s = await (await c.get("/portal/api/session")).json()
        assert s["override_available"] is False
        r = await c.post("/api/v1/devices/101/clean", json={"action": "clean", "force": True})
        assert r.status == 403
        assert reg.get(101).command_queue == []
    finally:
        await c.close()


async def test_cross_origin_write_with_cookie_is_refused():
    app, reg = _app(portal_password="pw")
    c = await _client(app)
    try:
        await _login(c)
        r = await c.post("/api/v1/devices/101/clean", json={"action": "deodorize"},
                         headers={"Origin": "https://evil.jackh.cloud"})
        assert r.status == 403
        assert reg.get(101).command_queue == []
        host = f"{c.host}:{c.port}"
        r = await c.post("/api/v1/devices/101/clean", json={"action": "deodorize"},
                         headers={"Origin": f"http://{host}"})
        assert r.status == 200
    finally:
        await c.close()


async def test_login_is_throttled():
    app, _ = _app(portal_password="pw")
    c = await _client(app)
    try:
        fails = app[portal.PORTAL_LOGIN_FAILURES]
        fails.extend([time.time()] * portal.LOGIN_MAX_FAILURES)
        # Even the right password waits out the window.
        assert (await _login(c)).status == 429
        fails.clear()
        assert (await _login(c)).status == 200
    finally:
        await c.close()


def test_session_value_expiry_tamper_and_password_change():
    app, _ = _app(portal_password="pw")
    v = portal.make_session_value(app)
    assert portal.session_is_valid(app, v)
    exp, nonce, sig = v.split(".")
    assert not portal.session_is_valid(app, f"{int(exp) + 1}.{nonce}.{sig}")
    assert not portal.session_is_valid(app, v, now=int(exp) + 1)
    # Changing the password signs every browser out.
    app["cfg"]["portal_password"] = "new"
    assert not portal.session_is_valid(app, v)


def test_session_key_persists():
    with tempfile.TemporaryDirectory() as d:
        k1 = portal.load_session_key(d)
        assert k1 == portal.load_session_key(d)
    assert portal.load_session_key(None) != portal.load_session_key(None)


async def test_device_list_carries_queue_and_transport():
    app, reg = _app()
    c = await _client(app)
    try:
        reg.get(102).command_queue.append({"x": 1})
        devs = {d["id"]: d for d in (await (await c.get("/api/v1/devices")).json())["devices"]}
        assert devs[102]["pending_commands"] == 1
        assert devs[102]["transport"] == "heartbeat"
        assert devs[102]["dual_hopper"] is True
        assert devs[101]["pending_commands"] == 0
    finally:
        await c.close()


def _build(tmp_path, *extra_args):
    from petkit_local.main.cli import build_config, parse_args

    return build_config(parse_args(["--no-ha", "--data-dir", str(tmp_path), *extra_args]))


def test_portal_password_file_fails_closed(monkeypatch, tmp_path):
    """A missing, empty, or directory password file must stop startup."""
    import pytest

    monkeypatch.delenv("PETKIT_PORTAL_ROOT", raising=False)
    monkeypatch.delenv("PETKIT_PORTAL_PASSWORD", raising=False)
    monkeypatch.setenv("PETKIT_PORTAL_PASSWORD_FILE", str(tmp_path / "nope"))
    with pytest.raises(SystemExit):
        _build(tmp_path)
    # Docker turns a bind mount of a missing file into an empty directory.
    missing = tmp_path / "mount"
    missing.mkdir()
    monkeypatch.setenv("PETKIT_PORTAL_PASSWORD_FILE", str(missing))
    with pytest.raises(SystemExit):
        _build(tmp_path)
    blank = tmp_path / "pw"
    blank.write_text("  \n")
    monkeypatch.setenv("PETKIT_PORTAL_PASSWORD_FILE", str(blank))
    with pytest.raises(SystemExit):
        _build(tmp_path)
    blank.write_text("s3cret\n")
    cfg = _build(tmp_path)
    assert cfg.portal_password == "s3cret"
    # The Bearer token is loaded beside the password, unchanged.
    monkeypatch.setenv("PETKIT_API_TOKEN", "bearer-token")
    assert _build(tmp_path).api_token == "bearer-token"


def test_portal_root_defaults_to_existing_panel_password(monkeypatch, tmp_path):
    """The public layout signs in with `.panel_password`, and stops if it is unusable."""
    import pytest

    from petkit_local.main import cli

    panel = tmp_path / ".panel_password"
    monkeypatch.setattr(cli, "PANEL_PASSWORD_FILE", str(panel))
    monkeypatch.delenv("PETKIT_PORTAL_PASSWORD_FILE", raising=False)
    monkeypatch.delenv("PETKIT_PORTAL_PASSWORD", raising=False)
    monkeypatch.setenv("PETKIT_PORTAL_ROOT", "1")

    with pytest.raises(SystemExit):
        _build(tmp_path)
    panel.write_text("\n")
    with pytest.raises(SystemExit):
        _build(tmp_path)
    panel.write_text("panel-secret\n")
    cfg = _build(tmp_path)
    assert cfg.portal_password == "panel-secret"
    assert cfg.portal_root is True
    # The flag is the same switch as the env var compose sets.
    monkeypatch.delenv("PETKIT_PORTAL_ROOT", raising=False)
    cfg = _build(tmp_path, "--portal-root")
    assert cfg.portal_password == "panel-secret"
    assert cfg.portal_root is True
    monkeypatch.setenv("PETKIT_PORTAL_ROOT", "1")

    # An explicit password string still wins, with no password file required.
    panel.unlink()
    monkeypatch.delenv("PETKIT_API_TOKEN", raising=False)
    monkeypatch.setenv("PETKIT_PORTAL_PASSWORD", "from-env")
    cfg = _build(tmp_path)
    assert cfg.portal_password == "from-env"
    assert cfg.api_token == ""

    # An explicit file wins over the default mount.
    other = tmp_path / "other"
    other.write_text("other-secret\n")
    monkeypatch.setenv("PETKIT_PORTAL_PASSWORD_FILE", str(other))
    assert _build(tmp_path).portal_password == "other-secret"


def test_open_install_does_not_require_panel_password(monkeypatch, tmp_path):
    """HA Ingress / LAN (portal left at /portal/) stays unsigned with no password file."""
    monkeypatch.delenv("PETKIT_PORTAL_ROOT", raising=False)
    monkeypatch.delenv("PETKIT_PORTAL_PASSWORD_FILE", raising=False)
    monkeypatch.delenv("PETKIT_PORTAL_PASSWORD", raising=False)
    cfg = _build(tmp_path)
    assert cfg.portal_password == ""
    assert cfg.portal_root is False


def test_vps_compose_mounts_existing_panel_password():
    """The deploy pack reuses `.panel_password` and does not add a second secret."""
    compose = (Path(__file__).resolve().parents[2] / "docker-compose.vps.yml").read_text()
    assert "./.panel_password:/run/secrets/petkit_panel_password:ro" in compose
    assert "PETKIT_PORTAL_PASSWORD_FILE: /run/secrets/petkit_panel_password" in compose
    assert "portal_password" not in compose
    assert "openssl rand -base64" not in compose


async def test_portal_root_moves_the_panel_to_admin():
    app, _ = _app(portal_password="pw", portal_root=True)
    c = await _client(app)
    try:
        # The portal shell is the root and needs no sign-in to render.
        r = await c.get("/", allow_redirects=False)
        assert r.status == 200
        r = await c.get("/portal/", allow_redirects=False)
        assert r.status == 302 and r.headers["Location"] == "/"
        # The stock panel lives under /admin/, gated, and redirects to the root sign-in.
        r = await c.get("/admin/", allow_redirects=False)
        assert r.status == 302 and r.headers["Location"] == "/#/login"
        assert (await c.get("/admin/api/devices")).status == 401
        # The old root API paths are gone; /api/v1 stays at the root.
        await _login(c)
        r = await c.get("/admin", allow_redirects=False)
        assert r.status == 302 and r.headers["Location"] == "/admin/"
        assert (await c.get("/admin/")).status == 200
        assert (await c.get("/admin/api/devices")).status == 200
        assert (await c.get("/admin/static/styles.css")).status == 200
        assert (await c.get("/api/devices")).status == 404
        assert (await c.get("/api/v1/devices")).status == 200
        s = await (await c.get("/portal/api/session")).json()
        assert s["admin_path"] == "admin/"
    finally:
        await c.close()


async def test_default_layout_keeps_the_panel_at_root():
    app, _ = _app()
    c = await _client(app)
    try:
        assert (await c.get("/api/devices")).status == 200
        assert (await c.get("/admin/")).status == 404
        s = await (await c.get("/portal/api/session")).json()
        assert s["admin_path"] == ""
    finally:
        await c.close()
