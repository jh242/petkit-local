# Pongo handoff — where things stand (2026-12-10)

Pongo is the name for this fork's web portal and iOS app on top of petkit-local.
They run against Jack's VPS at `https://petkit.jackh.cloud`, with three devices:

- the Purobot Max Pro 2 litter box (T5, `10013303`),
- the YumShare dual-hopper feeder (D4SH, `10036803`),
- the EverSweet Ultra fountain (W7H, `10010704`).

## Pull requests (jh242/petkit-local, base `vps-jackh-cloud`)

| PR | Branch | State | What it is |
|---|---|---|---|
| 1 | `claude/project-thread-w95jho` | merged | The portal prototype rebuilt to the design doc; the cat-inside override. |
| 2 | `claude/project-thread-intpfp` | open | The v1 web portal (React + Base UI, `addon/portal`) with app-level sign-in. |
| 3 | `claude/project-thread-ik1l2g` | open, **superseded** | An early admin-parity prototype with a Schedules page. Close it; PR 4 replaces it. |
| 4 | `claude/portal-admin-parity` | open, stacked on PR 2 | Everything since: admin parity, live streaming, units, fixes. **This branch is what the VPS runs.** |

**Merge order:** merge PR 2 into `vps-jackh-cloud`, retarget PR 4 to `vps-jackh-cloud`, then merge PR 4. Close PR 3.

**Not in any PR:** `7e7d5c3`, "Exempt dev_syncTime from the device allowlist". It exists only on the VPS's deploy branch, originally as `1b53701`. Push it upstream (cherry-pick it onto PR 4 or its own PR), otherwise a redeploy from the PRs alone loses it.

## What the VPS runs

- Host `root@2.25.158.199`. The `server` zsh alias on Jack's Mac runs `ssh root@2.25.158.199`.
- Checkout at `/opt/petkit-local`, on the local branch `deploy-pr4`. That branch is PR 4's commits plus `7e7d5c3`, cherry-picked in order.
- Container `petkit-local`, image `petkit-local:jackh`.
- Caddy serves `petkit.jackh.cloud` with the portal at `/` and the stock Admin Console at `/admin/`.
- `/live/*` proxies to go2rtc on `127.0.0.1:1984`, behind `forward_auth` to `/api/v1/auth/check`.
- The cameras are on Jack's home LAN, reached over a Tailscale subnet route: Purobot `192.168.1.189`, YumShare `192.168.1.186`, EverSweet `192.168.1.196`.
- Data lives in `/opt/petkit-local/data`. Runtime settings are in `data/settings_overrides.json`, and the API token is in `/opt/petkit-local/api_token`.

**Deployed up to `ffb34ac`.** `b93b655` (offline detection, below) is pushed to PR 4 but **not yet deployed**.

### How to deploy

```sh
ssh root@2.25.158.199
cd /opt/petkit-local
git fetch origin claude/portal-admin-parity
git cherry-pick <new commits>          # onto deploy-pr4
docker compose -f docker-compose.vps.yml --env-file .env.vps build
docker compose -f docker-compose.vps.yml --env-file .env.vps up -d
```

Build before `up -d`, so the downtime is only the container swap.

**Ask Jack before every restart.** A restart costs YumShare about 10 minutes offline. It drops its session, stays silent, and then signs up again from scratch. This happened on every restart on 2026-12-10. The Purobot and EverSweet are back within seconds. Jack chose not to investigate this.

## What's built (PR 4)

### Admin Console features ported into the portal
- Device settings, schedules, patchers, raw commands, BLE controls, the device-side Advanced tab, retention and the Server/Proxy/Logs setup tabs.
- Custom feeder sounds: upload, play, "use for meals" and delete.
- Two-way talk: hold-to-talk with the `talk` patcher applied.
- BLE accessories: import from PetKit, pair by hand, read, controls and unpair.
- Bluetooth "Add device" provisioning, using both Ingenic `0xAAA0` and ESP32 BLUFI. It is a line-for-line port of `static/js/provision.js` into `portal/src/lib/provision.ts`.

### Live view, always on
- Setting `live_always_on` lives in Setup → Server → Live view. It is **on**.
- `media/go2rtc.py::reconcile_holders` keeps one consumer per camera, so each camera streams continuously and every viewer shares that stream.
- `/api/v1/devices` reports `live_stream.always_on`, and tiles go live by themselves.
- Bandwidth is about 3.3 Mbps of home upload in total, roughly 1 TB a month.
- A device's last known IP is persisted (`Device.to_dict` key `last_ip`). Before that, every restart left live view dead until the next state report, hours away.

### Video player (`portal/src/lib/mse.ts`, `lib/livePool.ts`)
- The portal no longer embeds go2rtc's `stream.html`. Its catch-up logic raised `playbackRate` to as much as 5x and trimmed the buffer from under the playhead. In Safari that showed as a lagging, ever-longer video.
- Our player speaks go2rtc's WebSocket directly (`/live/api/ws?src=<id>`). It plays at 1x and jumps to the live edge when it falls 1.5 s behind.
- There is one `<video>` per camera for the whole page. Tiles borrow it and park it off-screen when they unmount, so switching views doesn't reconnect.
- It was verified in WebKit and Chromium, and Jack confirmed it in Safari.

### Units
- `GET`/`POST /api/v1/preferences` holds `{units: metric|ca|us}`. It is server-side so the iOS app shares it, and the Bearer token may set it.
- `UNIT_PRESETS` in `web/api/v1.py` is the contract, mirrored in `portal/src/units.ts`:

  | Preset | Pet weight | Litter | Food | Temperature | Water |
  |---|---|---|---|---|---|
  | Canadian | lb | kg | g | °C | mL |
  | US | lb | lb | oz | °F | fl oz |

- The toggle is in Setup → Server → Units, and the stored value is still `metric`.
- Displays are converted. Input fields, such as feed amounts, stay in device units.

### Fewer confirmations
- One click: litter and fountain actions, flow modes, BLE import and unpair, deleting a sound or pet photo, PetKit pet import, non-destructive device buttons, and cancelling a one-off feed.
- Still confirmed: removing a device or pet, patchers, raw commands, proxy mode and deleting captures.
- `ConfirmDialog` has a `skip` prop for the one-click cases.

### Fixes
- `dev_sound_get` crashed (`KeyError 'cfg'`), so custom sounds never reached the feeder. Fixed.
- **Offline detection (`b93b655`, not deployed).** The availability watchdog only started alongside the Home Assistant publisher, and the VPS has no HA, so nothing ever set `online = False`. An unplugged YumShare showed as online indefinitely.
  - It now always runs (`ha/publisher.py::availability_watchdog`).
  - The default `offline_timeout` drops from 180 s to 90 s, which is still above the 62 s MQTT keep-alive.
- **Ping doesn't prove a device is alive.** Something kept answering at `192.168.1.186` while YumShare was unplugged.

## Decisions Jack has made (don't re-ask)

- **Cat inside:** Deodorize, Reset and Resume **only warn**; they are never locked. Clean and Level are locked behind hold-to-override, as the API's `MOTOR_LITTER_ACTIONS` requires.
- Live streaming is always on for all three cameras.
- The portal is at `/`, and the Admin Console is at `/admin/`.
- The portal password is the server's `.panel_password`. Agents must never type it. The Bearer token reaches `/api/v1` only, by design; admin and settings routes need a session.
- Canadian units mean lb for pets, but g, °C and mL for everything else.

## Not done / next

- Merge PR 2 and PR 4, close PR 3, and push the `dev_syncTime` allowlist commit upstream.
- Deploy `b93b655` (offline detection), which needs a restart, so ask first.
- The portal UI with the units set to Canadian and the trimmed confirmations hasn't been clicked through by a person yet. Neither has the persistent player in the real portal: it was tested only in a standalone page.

## iOS app

Its own handoff is in `~/Workspace/pongo-ios/HANDOFF.md`. The essentials:

- **Where:** `~/Workspace/pongo-ios` on Jack's Mac. It is a local git repo with no remote, not part of this repo.
- **Stage:** a clickable SwiftUI prototype on demo data, with no networking yet. The default plan is to use the VPS with the Bearer token.
- **Stack:** SwiftUI, iOS 27, Swift 6 and Liquid Glass, generated with XcodeGen (`project.yml`). Bundle ID `cloud.jackh.pongo`, iPhone only. Layouts target the iPhone 18 Pro and iPhone Duo.
- **Icon:** the final J2 icon is in the project files at `app-icon/pongo-app-icon-1024.png`, and in the app at `Pongo/Assets.xcassets/AppIcon.appiconset/icon-1024.png`.
- **Behaviour:** it matches the portal: one-tap actions, the same cat-inside rules and the units toggle. It should read `/api/v1/preferences` once it is networked.
- **TestFlight is blocked on Jack.**
  - Apple's compliance verification on App Store Connect has to clear.
  - The App Store Connect app has to be created with bundle `cloud.jackh.pongo`.
  - The team needs confirming. Xcode uses "Yang Hu" (`GQNYY47R5M`), but the Mac's only signing certificate is for a different team (`75D24HY2XF`).
  - Once those are done, `scripts/testflight.sh` archives and uploads in one command.
