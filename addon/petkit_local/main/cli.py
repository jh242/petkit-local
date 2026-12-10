"""The command line: the flag table, and turning the parsed flags into a `Config`.

Nothing here reads the network or touches disk beyond the config file — parsing
and overriding only, so `main()` has a finished `Config` before it builds a
single service.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path

from petkit_local.config import Config
from petkit_local.utils.coerce import to_bool, to_int

# Host file `.panel_password` (mode 600, beside docker-compose.vps.yml) holds
# the plaintext Caddy's basic_auth hash was generated from. The VPS compose
# bind-mounts that file here. A missing bind mount shows up as a directory;
# startup then stops so the portal is never served without a password.
PANEL_PASSWORD_FILE = "/run/secrets/petkit_panel_password"


def _build_parser() -> argparse.ArgumentParser:
    """Every flag the process accepts, in the order `--help` prints them."""
    parser = argparse.ArgumentParser(description="petkit-local: local PetKit cloud replacement")
    parser.add_argument("--config", default="config.json", help="Config file path")
    parser.add_argument("--port", type=int, default=None, help="HTTP port override")
    parser.add_argument("--mqtt-port", type=int, default=None, help="MQTT broker port")
    parser.add_argument("--api-url", default=None, help="API URL the device sees")
    parser.add_argument("--data-dir", default=None, help="Data directory for persistence")
    parser.add_argument("--ha-mqtt-host", default=None, help="HA MQTT broker host")
    parser.add_argument("--ha-mqtt-port", type=int, default=None, help="HA MQTT broker port")
    parser.add_argument("--ha-mqtt-user", default=None)
    parser.add_argument("--ha-mqtt-pass", default=None)
    parser.add_argument("--no-ha", action="store_true", help="Disable HA MQTT publishing")
    parser.add_argument("--no-mqtt", action="store_true", help="Disable embedded MQTT broker")
    parser.add_argument("--offline-timeout", type=int, default=None, help="Seconds without contact before a device is marked offline")
    parser.add_argument("--mqtt-tls", action="store_true", help="Enable device-facing MQTT TLS listener")
    parser.add_argument("--mqtt-tls-port", type=int, default=None, help="MQTT TLS listener port (default 443)")
    parser.add_argument("--mqtt-cert", default=None, help="TLS cert path (self-signed generated if missing)")
    parser.add_argument("--mqtt-key", default=None, help="TLS key path")
    parser.add_argument("--mqtt-strict-auth", action="store_true", help="Enforce Aliyun HMAC sign (default accept-all)")
    # Every other port has a flag; these two did not, so a standalone run could
    # not move the panel or the media bucket off their defaults without hand-
    # writing a config file. That matters outside the add-on: Home Assistant
    # Container and Core have no add-on system at all, so those users run this
    # as a plain container beside HA and configure it entirely from the command
    # line.
    parser.add_argument("--web-port", type=int, default=None, help="Web panel port (default 8099)")
    parser.add_argument("--bucket-port", type=int, default=None, help="Media upload bucket port (default 9000)")
    parser.add_argument("--bucket-endpoint", default=None,
                        help="Media bucket base URL the device is told to use "
                             "(default: https://<api-url host>:<bucket-port>)")
    parser.add_argument("--bucket-plain-http", action="store_true",
                        help="Listen on plain HTTP for the media bucket (when TLS is terminated by a reverse proxy)")
    parser.add_argument("--api-token", default=None,
                        help="Bearer token required for /api/v1/* endpoints (env: PETKIT_API_TOKEN)")
    parser.add_argument("--api-token-file", default=None,
                        help="Path to file containing Bearer token for /api/v1/* (env: PETKIT_API_TOKEN_FILE)")
    parser.add_argument("--api-override-token-file", default=None,
                        help="Path to file containing the human-only cat-inside override secret "
                             "(env: PETKIT_API_OVERRIDE_TOKEN_FILE, or PETKIT_API_OVERRIDE_TOKEN)")
    parser.add_argument("--portal-password-file", default=None,
                        help="Path to the web portal sign-in password. With --portal-root "
                             "the default is the existing .panel_password mount at "
                             f"{PANEL_PASSWORD_FILE} "
                             "(env: PETKIT_PORTAL_PASSWORD_FILE, or PETKIT_PORTAL_PASSWORD)")
    parser.add_argument("--portal-root", action="store_true",
                        help="Serve the web portal at / and the stock panel at /admin/ "
                             "(env: PETKIT_PORTAL_ROOT=1)")
    parser.add_argument("--allowed-devices", default=None,
                        help="Comma-separated allowlist of device IDs, serials, or MACs (env: PETKIT_ALLOWED_DEVICES)")
    parser.add_argument("--public-url", default=None,
                        help="Public base URL of the panel, e.g. https://petkit.jackh.cloud (env: PETKIT_PUBLIC_URL)")
    parser.add_argument("--go2rtc-api-listen", default=None,
                        help="go2rtc HTTP API listen address (default 127.0.0.1:1984; env: PETKIT_GO2RTC_API_LISTEN)")
    parser.add_argument("--debug", action="store_true", help="Enable debug logging")
    parser.add_argument("--ha-addon", action="store_true", help="Self-configure from /data/options.json + Supervisor (HA add-on mode)")
    return parser


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Parse the command line (the process's own arguments by default)."""
    return _build_parser().parse_args(argv)


def _portal_password_from_file(path: str) -> str:
    """Read a portal password file, or stop the process.

    Fail closed. A compose bind mount of a file that does not exist yet
    becomes an empty directory, and an empty file is the same hole. Either
    one would put the panel on the internet once basic_auth is gone.
    """
    p = Path(path)
    text = p.read_text(encoding="utf-8").strip() if p.is_file() else ""
    if not text:
        raise SystemExit(
            f"portal password file {path} is missing or empty. "
            "On the VPS the sign-in password is the existing .panel_password, "
            f"mounted at {PANEL_PASSWORD_FILE}. Refusing to start without it."
        )
    return text


def build_config(args: argparse.Namespace) -> Config:
    """Turn the parsed flags into the one `Config` the whole process reads.

    Two entry paths converge here: `--ha-addon` reads the add-on options file
    written by the Supervisor, while the individual flags are the way the
    add-on is run outside Home Assistant. Flags always win over the add-on
    options, so a bad option file can be overridden without editing it.
    """
    if args.ha_addon:
        config = Config.from_ha_addon()
    else:
        config = Config.from_file(args.config)
        if args.port:
            config.http_port = args.port
        if args.mqtt_port:
            config.mqtt_port = args.mqtt_port
        if args.api_url:
            config.api_url = args.api_url
        if args.data_dir:
            config.data_dir = args.data_dir
        if args.ha_mqtt_host:
            config.ha_mqtt_host = args.ha_mqtt_host
        if args.ha_mqtt_port:
            config.ha_mqtt_port = args.ha_mqtt_port
        if args.ha_mqtt_user:
            config.ha_mqtt_user = args.ha_mqtt_user
        if args.ha_mqtt_pass:
            config.ha_mqtt_pass = args.ha_mqtt_pass
        if args.offline_timeout is not None:
            config.offline_timeout = args.offline_timeout
        if args.mqtt_tls:
            config.mqtt_tls = True
        if args.mqtt_tls_port is not None:
            config.mqtt_tls_port = args.mqtt_tls_port
        if args.mqtt_cert:
            config.mqtt_cert = args.mqtt_cert
        if args.mqtt_key:
            config.mqtt_key = args.mqtt_key
        if args.mqtt_strict_auth:
            config.mqtt_strict_auth = True
        if args.web_port is not None:
            config.web_port = args.web_port
        if args.bucket_port is not None:
            config.bucket_port = args.bucket_port
        if args.bucket_endpoint is not None:
            config.bucket_endpoint = args.bucket_endpoint
        if args.bucket_plain_http or to_bool(os.environ.get("PETKIT_BUCKET_PLAIN_HTTP"), False):
            config.bucket_plain_http = True
        token_file = args.api_token_file or os.environ.get("PETKIT_API_TOKEN_FILE", "")
        if args.api_token:
            config.api_token = args.api_token.strip()
        elif token_file:
            p = Path(token_file)
            if p.is_file():
                config.api_token = p.read_text(encoding="utf-8").strip()
        elif os.environ.get("PETKIT_API_TOKEN"):
            config.api_token = os.environ["PETKIT_API_TOKEN"].strip()
        override_file = (args.api_override_token_file
                         or os.environ.get("PETKIT_API_OVERRIDE_TOKEN_FILE", ""))
        if override_file:
            p = Path(override_file)
            if p.is_file():
                config.api_override_token = p.read_text(encoding="utf-8").strip()
        elif os.environ.get("PETKIT_API_OVERRIDE_TOKEN"):
            config.api_override_token = os.environ["PETKIT_API_OVERRIDE_TOKEN"].strip()
        portal_root = args.portal_root or to_bool(os.environ.get("PETKIT_PORTAL_ROOT"), False)
        if portal_root:
            config.portal_root = True
        # Explicit file, then an explicit password string, then — only for the
        # public layout — the password already on the VPS. HA Ingress and LAN
        # leave portal_root off and stay unsigned when nothing is set.
        portal_file = (args.portal_password_file
                       or os.environ.get("PETKIT_PORTAL_PASSWORD_FILE") or "").strip()
        env_password = (os.environ.get("PETKIT_PORTAL_PASSWORD") or "").strip()
        if portal_file:
            config.portal_password = _portal_password_from_file(portal_file)
        elif env_password:
            config.portal_password = env_password
        elif portal_root:
            config.portal_password = _portal_password_from_file(PANEL_PASSWORD_FILE)
        if args.allowed_devices is not None:
            config.allowed_devices = args.allowed_devices.strip()
        elif os.environ.get("PETKIT_ALLOWED_DEVICES"):
            config.allowed_devices = os.environ["PETKIT_ALLOWED_DEVICES"].strip()
        if args.public_url is not None:
            config.public_url = args.public_url.strip().rstrip("/")
        elif os.environ.get("PETKIT_PUBLIC_URL"):
            config.public_url = os.environ["PETKIT_PUBLIC_URL"].strip().rstrip("/")
        if args.go2rtc_api_listen is not None:
            config.go2rtc_api_listen = args.go2rtc_api_listen.strip()
        elif os.environ.get("PETKIT_GO2RTC_API_LISTEN"):
            config.go2rtc_api_listen = os.environ["PETKIT_GO2RTC_API_LISTEN"].strip()
        if os.environ.get("PETKIT_FEED_MAX_PORTIONS_PER_CALL"):
            config.feed_max_portions_per_call = max(
                1, to_int(os.environ["PETKIT_FEED_MAX_PORTIONS_PER_CALL"], config.feed_max_portions_per_call)
            )
        if os.environ.get("PETKIT_FEED_MAX_PORTIONS_PER_6H"):
            config.feed_max_portions_per_6h = max(
                1, to_int(os.environ["PETKIT_FEED_MAX_PORTIONS_PER_6H"], config.feed_max_portions_per_6h)
            )
        if args.debug:
            config.log_level = "DEBUG"

        # Re-read the panel's overrides now that --data-dir has been applied.
        # `from_file` already read them, but from wherever `data_dir` pointed
        # BEFORE the flag moved it — and proxy mode and capture now live only in
        # that file, so a standalone run with --data-dir would otherwise start
        # with them silently off however the panel was left.
        config.apply_panel_overrides()

    # After the flags, because --api-url and --bucket-port both feed it. The
    # add-on path already has an endpoint from the Supervisor, so this is a
    # no-op there.
    config.resolve_bucket_endpoint()
    return config
