# PetKit Cloud Web Portal & iOS Design Direction

Locked-in product, visual, and architecture spec for `https://petkit.jackh.cloud` (Phase 1: Desktop Web Portal) and the companion SwiftUI app (Phase 2: iPhone 18 Pro & iPhone Duo via TestFlight).

---

## 1. Visual Language & Split Between Web and iOS

- **Desktop Web Portal (`https://petkit.jackh.cloud`):**
  - **Linear × Raycast** dark obsidian aesthetic (`#08090A` canvas, `#0C0D0F` sidebar, `rgba(255,255,255,0.03)` flat panels, crisp `1px solid rgba(255,255,255,0.075)` hairlines, tight `8px–12px` radii, crisp `1.5px` monochrome SVG icons, tabular monospace for timestamps/weights/telemetry/shortcuts).
  - **Restrained smoked Liquid Glass** (`backdrop-filter: blur(22px) saturate(145%)` with etched `1px` top specular sheen) reserved **strictly for elevated floating surfaces**: video HUD pills, `@base-ui/react` Popovers/Menus/Dialogs, and the `⌘K` Command Palette.
  - **No** rainbow meshes, **no** bubbly cards, **no** candy-colored buttons. High-contrast monochrome primary CTA (`#F3F4F6` on `#08090A`) and surgical semantic color only on status dots and safety warnings (live green, cat-inside/queued amber, error red).
  - **Component library:** React + TypeScript + Vite + **`@base-ui/react`** (headless accessible Tabs, Popover, Menu, Select, Dialog, Switch, Progress) compiled into static assets via a multi-stage Node builder in `addon/Dockerfile` — zero Node runtime or RAM overhead in the production Python Alpine container.
  - **Mobile browsers:** No mobile web layout bloat — phone browsers see a lightweight **iOS Native App / TestFlight Handoff Gate** (with a `sessionStorage`-persisted `"Continue to Desktop Web"` escape hatch; skips desktop-class iPadOS Safari).
- **Native iOS App (Phase 2 — TestFlight):**
  - Native SwiftUI iOS 27 **Liquid Glass** for base iOS controls (`TabView`, navigation bars, sheets, glass controls), adaptive compact layout on **iPhone 18 Pro** and dual-pane `NavigationSplitView` on unfolded **iPhone Duo**, authenticated via Keychain Bearer token and native `AVPlayer` HLS (`/api/v1/live/{id}/stream.m3u8`).

---

## 2. Information Architecture (Desktop Web)

### Sidebar (`220px` Linear Rail)
- Workspace header (`PetKit · local` + live device count + WebSocket indicator)
- `⌘K` Quick Action / Command Palette trigger (keyboard shortcuts: `⌘K`, `1`/`2`/`3` jump to devices, `C` Cameras, `P` Pets)
- **Primary Views:**
  - **`Cameras`** — **Pure multi-camera video feed + activity timeline + scrubber**, completely unlinked from device actuation controls:
    - Multi-feed monitoring on one page (all 3 cameras visible simultaneously, with per-camera `Live MSE` / `Pause` toggles and honest `Snapshot` badges so embedded camera CPU (~82% per live stream) stays under the user's explicit control, plus `1:1` `contain` framing for PuroBot `1056×1056` and `16:9` for YumShare/EverSweet).
    - Click any camera to expand/focus or stay in multi-feed mode.
    - **One unified 24-hour activity scrubber** (a single track for all devices, not a lane per device; nearby events collapse into one counted marker so markers never overlap; the device filter dims what it excludes) + filterable **Activity Timeline** (`All | PuroBot | YumShare | EverSweet` + pet filter) with inline local MP4 playback (HTTP Range scrubbing) and attached **Waste Photo** lightbox (`@base-ui/react/dialog`).
  - **`Pets`** — Multi-day Pet Health & NPU Face Registry (`7d / 14d / 30d` window, weight min/avg/max/latest + trend sparklines, toilet/meal/drink counts, Pet CRUD, JPEG reference mugshot upload, and `"Import from PetKit"` button).
- **Devices Section (Dedicated Full-Functionality Page per Device):**
  - **`1 · PuroBot Max Pro 2`** (`/devices/{id}`) — Full litter box workspace: `1:1` camera view, live telemetry (`Litter Weight`, `Waste Bin`, `Cat Inside`, `N60 Spray`, `Wi-Fi RSSI`, `Uptime`), **Cat-Inside `409` motor lock**, Clean / Deodorize / Level / Light / Pause / Resume / Reset actions with confirmation + ~15s HTTP heartbeat queue state, schedule editor (timed clean/deodorize + Do Not Disturb windows), and device-scoped visit history + waste photos.
  - **`2 · YumShare Dual-Hopper 2`** (`/devices/{id}`) — Full feeder workspace: `16:9` camera view, live telemetry (`Hopper 1 OK/Empty`, `Hopper 2 OK/Empty`, `Bowl Surplus Index` unitless, `DC Voltage`, `Wi-Fi RSSI`), **Dual-Hopper Dispense (`H1 0–3` + `H2 0–3`, max 3/call)** with **rolling 6h safety cap (`X/8` + `reset_in_sec`)** and ~15s heartbeat pending lock, weekly meal schedule editor, deferred one-off feeds, and device-scoped feeding clips.
  - **`3 · EverSweet Ultra AI`** (`/devices/{id}`) — Full fountain workspace: `16:9` camera view, live telemetry (`Clean Tank`, `Waste Tank`, `Tray Full`, `Pump / Refill / Flush / Disinfecting`, `Last Drink`, `Wi-Fi RSSI`), **4-mode Flow Selector** (`Do Not Flow`, `Motion`, `Intermittent`, `Continuous` — single queued write), Flush / Refill / Water Change / Pause / Resume with ~15s heartbeat pending lock, schedule editor, and device-scoped drinking clips.
  - **`Schedules`** (`S`, `#/schedules`) — every schedule of every device on one page: a 24h day map per device for a chosen weekday, and an editor for each of the four real schedule shapes (ranges, weekly, timed clean/deodorize jobs, feeder meal sets), plus one-off feeds. Device pages show a read-only summary that links here. (Added 2026-12-09, admin parity.)
- **Device page tabs:** `Overview` (as above) · `Settings` (writable entities, media uploads, sounds & talk, Bluetooth accessories) · `Advanced` (timezone, firmware patchers, debug logs, last state report, raw command, remove device).
- **Footer:** Transport indicator (`HTTP heartbeat ~15s` or `MQTT`), **`Setup`** (`,`: add a device over Bluetooth, server and retention, proxy mode and capture, live traffic and device logs), **`Classic admin (/admin) ↗`**, and **`Sign out`**.
- **Admin parity (2026-12-09):** the portal is served at `/` and the classic Admin Console at `/admin`, and every Admin Console function now has a place in the portal. The map, the design rules kept, and the endpoints the build needs are in [`PORTAL_ADMIN_PARITY.md`](PORTAL_ADMIN_PARITY.md).

---

## 3. Hardware & Safety Invariants (From Pro Systems Review)

1. **Per-camera `live_stream.available` & 6s `tserver` cooldown resilience:** When a camera is unpatched (or offline), show its latest decrypted VPS snapshot + instant 1-click latest MP4 clip playback with zero broken-stream UI. When switching/enabling live MSE, keep the latest snapshot visible under a `Connecting MSE…` state across `go2rtc`'s 6-second reconnect cooldown.
2. **Never crop camera feeds (`contain`, never `cover`):** `PuroBot T5` is `1056×1056` (`1:1`), `YumShare D4SH` and `EverSweet W7H` are `16:9` (`1280×720`). Preserve full aspect ratios cleanly inside matte `#050506` monitor wells.
3. **Honest `--no-mqtt` (~15s HTTP heartbeat) actuation feedback:** Confirmation popovers on physical actuation + `Queued (next heartbeat ~15s)` lock state so users never accidentally double-feed or double-clean while waiting for the next poll.
4. **Dual authentication:** Replace Caddy `basic_auth` on `petkit.jackh.cloud` with app-level dual auth — HMAC-SHA256 `HttpOnly; Secure; SameSite=Lax` cookie (`petkit_session`, 30-day TTL) for browser sessions on `/` and `/admin/`, plus `Authorization: Bearer <api_token>` on `/api/v1/*` (including WebSocket `/api/v1/ws` and live streams `/api/v1/live/{id}/*`) for `jackh-mcp` and the native iOS app.
5. **The cat-inside lock is ours, and a person can override it:** The `409` on Clean / Level is a check in `web/api/v1.py` against the last merged state report (`petInTime` / `petIn`), not something the firmware enforces — so it can be wrong (a misdetection) or stale. The firmware has its own protection and pauses a running cycle when it senses a cat (`safeWarn`: pet approaching / pet entered); that still applies to a forced cycle. The portal therefore offers a deliberate override: the locked popover shows the current snapshot and the age of the reading, and a **hold-to-confirm** `Override · box is empty` action. On the wire it is `{"force": true}` plus the `X-Petkit-Override` header carrying a second secret (`PETKIT_API_OVERRIDE_TOKEN_FILE`). The Bearer `api_token` alone can never force, so `jackh-mcp` and Shortcuts cannot bypass the lock; leaving the override secret unset disables the override entirely. Every override is logged. Deodorize / Reset / Resume are not locked today — they confirm with a cat-inside warning.

---

## 4. Reference Prototype

`docs/prototypes/linear-director-desk.html` is the interactive reference for sections 1–3. It is self-contained (no CDN, no build): open the file in a browser. Routes are `#/cameras`, `#/pets` and `#/devices/{t5|d4sh|w7h}`.

- **Copy from it:** tokens, component styling, the information architecture, and the state machines — per-camera stream state (`snapshot → connecting (6s) → live → paused`, plus `unavailable` and `offline`), the per-device command queue, the feed cap (counted at submit), and the cat-inside lock with its override.
- **Camera-forward landing page:** the Cameras grid owns the first screen. `fitCams()` picks the column count that makes tiles as large as possible while every camera still fits above the fold (3 feeds at 1440×900 are 580px wide in a 2 + 1 layout; 4 fill a 2 × 2; 9 a 3 × 3), with a slice of Activity left peeking. Below a 260px tile the grid scrolls instead of shrinking. Expanding a camera gives it the full height with the others in a side rail.
- **Do not copy:** the camera pictures, the event data, and the clock (the mock day is frozen to start at 23:20). The dashed `Prototype` panel bottom-right drives the scenarios (cat inside, unpatched camera, offline device, cap reached, MQTT, fast heartbeat, phone gate) and is not product UI.
- **Honest queue feedback:** the API answers only `delivered: "heartbeat-queue"`; when the device will poll is not known in advance. The prototype shows `Queued (next heartbeat ~15s) · waiting Ns` and reports pickup when the queue drains, rather than a countdown it cannot keep.
- **Read endpoints the UI relies on:** `GET /api/v1/devices[/{id}]` now carries `cat_inside` on litter boxes and `feed_cap` (`used_6h`, `remaining_6h`, `max_per_6h`, `max_per_call`, `reset_in_sec`) on feeders, so the lock and the cap meter render before any write.

---

## 5. v1 Build

The portal is `addon/portal/` (React 19 + TypeScript + Vite + `@base-ui/react`), served by `addon/petkit_local/web/portal.py` at **`/`** with `PETKIT_PORTAL_ROOT=1` (the VPS compose sets it), which moves the stock panel — the Admin Console — to **`/admin/`**; without it (HA Ingress, LAN) the panel keeps `/` and the portal is at `/portal/`. The Dockerfile's `portal` stage builds it into `petkit_local/web/portal_dist/` (git-ignored), so the shipped image has no Node runtime. For a bare-process run: `cd addon/portal && npm ci && npm run build`.

- **Talks only to `/api/v1/*`.** Every guardrail the agent API has (no destructive actions, feed caps, the cat-inside lock) holds in the browser too. `GET /api/v1/devices` gained `transport`, `pending_commands`, `last_state_report` and `dual_hopper`, which drive the queue lock and the "picked up on its heartbeat" toast (pickup = the device's queue drained to 0 on a read that started after the submit).
- **Sign-in (§3.4).** A password page, then `petkit_session` (HMAC-signed, HttpOnly, SameSite=Lax, 30 days; changing the password signs everyone out; failed sign-ins are throttled). On the VPS the password is the plaintext already in `.panel_password` — the same password Caddy's `basic_auth` hash was generated from. `docker-compose.vps.yml` bind-mounts that file at `/run/secrets/petkit_panel_password` and sets `PETKIT_PORTAL_PASSWORD_FILE`; with the portal at `/` (`PETKIT_PORTAL_ROOT=1`) that path is also the default, so a deploy does not create a second password. A missing or empty file stops startup. `PETKIT_PORTAL_PASSWORD_FILE` or `PETKIT_PORTAL_PASSWORD` overrides the source for any other install. With the password set, every route on the web port needs the cookie or the Bearer `api_token` — the Admin Console included — so Caddy's `basic_auth` comes off and `/live/*` uses `forward_auth` against `/api/v1/auth/check`. Cookie-carrying writes from another `Origin` are refused. The Bearer `api_token` is unchanged. With the portal left at `/portal/` and no password set (HA Ingress, LAN) nothing changes.
- **Override (§3.5).** A signed-in browser session counts as a person: it may force Clean / Level with `{"force": true}` when the override secret is configured, without holding the secret itself. A Bearer request still needs `X-Petkit-Override`. Leaving the secret unset still disables the override everywhere.
- **Built:** camera-forward Cameras grid (`fitCams`, focus mode, per-camera snapshot → connecting → live → paused via go2rtc's `stream.html` in a same-origin iframe), the unified scrubber + Today/Yesterday timeline with device and pet filters, inline clip playback and the waste-photo lightbox; device pages with telemetry, confirm-first controls, the queued state, the feed cap meter and dispense, the flow-mode selector, and the cat-inside lock with hold-to-override; Pets with 7/14/30-day health stats and a weight sparkline; ⌘K, single-key shortcuts and the phone handoff gate.
- **Not yet (v1 links to the Admin Console instead):** schedule editing, deferred one-off feeds, pet add/edit/delete, reference-photo upload and Import from PetKit. These need `/api/v1` write endpoints that do not exist yet.
- **Still open:** whether Deodorize / Reset / Resume lock when a cat is inside (they warn today).
- **Next (Jack, 2026-12-09):** port all of the Admin Console into the portal, schedules first as a portal page; prototype it before building.
