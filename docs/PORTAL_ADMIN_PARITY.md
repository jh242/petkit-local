# Portal ↔ Admin Console parity

Jack's decision (2026-12-09): the portal lives at `/`, the classic Admin Console at `/admin`, and
**everything the Admin Console does gets a place in the portal**, with schedules on a page of their
own. This file is the map from every Admin Console function to where it lives in the prototype
(`docs/prototypes/linear-director-desk.html`) and which endpoint the real build has to call.

The prototype was extended first, as with v1. Nothing here is built in the React app yet.

## Where everything went

| Admin Console (tab → section) | Portal location | Existing route the classic console uses |
|---|---|---|
| Devices → Actions, Controls | Device → Overview → Controls (already in v1) | `POST /api/devices/{id}/command` |
| Devices → State, raw state JSON | Device → Overview → Telemetry; Device → Advanced → Last state report | `GET /api/devices/{id}` |
| Devices → Settings (entity switches/selects/numbers) | Device → **Settings** (the prototype shows a sample; the build lists every writable entity from `ha/categories.py`) | `POST /api/devices/{id}/command` (entity form) |
| Devices → Schedules (four editors) | **Schedules page** (`#/schedules`) | `POST /api/devices/{id}/schedule` |
| Devices → Schedule a Feed (deferred) | Schedules → YumShare → One-off feeds; also Dispense → Later | `GET/POST /api/devices/{id}/deferred-feed`, `DELETE …/deferred-feed/{feed_id}` |
| Devices → Media Capabilities | Device → Settings → Media uploads | `GET/POST /api/devices/{id}/capabilities` |
| Devices → Custom Sounds | Device → Settings → Sounds & talk (camera feeders) | `GET/POST /api/devices/{id}/sounds`, `DELETE …/sounds/{sid}`, `POST …/play`, `POST …/select` |
| Devices → two-way talk | Device → Settings → Sounds & talk | `GET /api/devices/{id}/talk` (WebSocket) |
| Devices → BLE accessories | Device → Settings → Bluetooth accessories (parent device) | `GET/POST /api/ble`, `POST /api/ble/import`, `DELETE /api/ble/{id}`, `POST /api/ble/{id}/command`, `POST /api/ble/{id}/poll` |
| Devices → Timezone | Device → **Advanced** → Timezone | `GET/POST /api/devices/{id}/timezone` |
| Devices → Debug log collection | Device → Advanced → Debug log collection | `GET/POST /api/devices/{id}/logs` |
| Patchers (apply, remove, SSH key) | Device → Advanced → Firmware patchers | `GET/POST /api/devices/{id}/patcher`; progress arrives as `patcher` events on `/api/ws` |
| Devices → Advanced: send raw command | Device → Advanced → Send raw command | `POST /api/devices/{id}/command` |
| Devices → Remove device | Device → Advanced → Remove device | `DELETE /api/devices/{id}` |
| Devices → Not shown above / diagnostics | Device → Advanced → Last state report | `GET /api/devices/{id}` |
| Timeline | Cameras → Activity (unified timeline, already in v1) | `GET /api/timeline`, `GET /api/timeline/{id}` |
| AI / Pets → Pets (add, rename, delete) | Pets | `GET/POST /api/pets`, `GET/POST/DELETE /api/pets/{id}` |
| AI / Pets → reference photos + cropper | Pets → Add photo (crop dialog), delete on hover | `GET/POST /api/pets/{id}/faces`, `DELETE …/faces/{face_id}`, `GET …/photo` |
| AI / Pets → Import from PetKit | Pets → Import from PetKit | `POST /api/pets/import` |
| AI / Pets → Unrecognized identities | Pets → Unrecognized identities | `GET /api/pets/unbound` (+ bind through `POST /api/pets/{id}`) |
| AI / Pets → On-device AI (recognition on/off) | Pets → On-device recognition (switch, plus the device's faces readback; detection floor and box size shown read-only) | `GET/POST /api/devices/{id}/ai` (`ai_enabled`) |
| Provision (Web Bluetooth) | **Setup → Add device** | none (browser → device over BLE); prefill from `GET /api/info` |
| Setup → Connection | Setup → Server → Connection | `GET /api/info` |
| Setup → Media Retention | Setup → Server → Media retention | `GET/POST /api/retention` |
| Setup → Settings: proxy mode, upstream, DNS, capture toggle | Setup → Proxy & capture | `GET/POST /api/settings` |
| Setup → Blocked attempts | Setup → Proxy & capture → Blocked attempts | `GET /api/blocked` |
| Capture files | Setup → Proxy & capture → Traffic capture | `GET /api/capture`, `GET …/{name}`, `GET …/{name}/download`, `DELETE …/{name}` |
| Log → Live traffic | Setup → Logs → Live traffic | `GET /api/ws` (WebSocket) |
| Log → Device logs | Setup → Logs → Device logs | `GET /api/devicelogs`, `GET /api/devicelogs/{path}` |

## Design rules kept

- Camera-forward landing page and one unified activity timeline are unchanged.
- Every **physical** action still confirms first and goes through the per-device queue: playing a
  sound and an accessory spray use the same confirm → queue path as Clean or Feed. The cat-inside
  lock and its hold-to-override are unchanged.
- Settings and schedule writes are not physical, so they save at once and show "syncs on next
  heartbeat" until the device picks them up (immediately on MQTT).
- What cannot be undone asks you to type the device's name: applying a firmware patcher, removing a
  device. Proxy mode, deleting a capture, a sound or a photo get a plain confirm.

## Schedules: what the page edits

Four real shapes, edited in their wire form so nothing is invented (`devices/defaults.py::schedule_targets`,
`web/api/schedules.py`):

| kind | used by | wire shape | unit |
|---|---|---|---|
| `ranges` | DND, Screen/Indicator Light, Voice Undisturbed, Detection | `[[start, end], …]` | minutes; `[0,1440]` is all day; end < start crosses midnight |
| `weekly` | Shooting Period | `[{enable, rpt, time: [[s,e]]}]` | minutes; `rpt` has **Sunday = 1** |
| `points` | Scheduled Cleaning & Deodorizing (litter) | `[{id, time, repeats, type}]` | minutes; type 0 clean, 1 deodorize |
| `feed` | Feeding Schedule | `{schedule: [{re, it: [{id, t, a1, a2}]}]}` | **seconds**; id is `n_<seconds>` |

The fountain's Drain & Flush and Drain & Refill times are settings (`flushTime`, `waterChangeTime`,
seconds), shown on the Schedules page with the switch that gates them. The W7H's five multi-range
periods stay off the page until `dev_multi_config` can serve them back, so the page never offers
something the device would not receive.

The UI is Monday-first; conversion to Sunday = 1 happens only at the boundary. Overlapping day sets in
a feeding schedule get a warning, not a silent merge.

## Endpoints the real build needs

**Recommendation: do not add these to the agent API.** `/api/v1` is documented as agent-safe: no
destructive actions, no patchers, a feed cap, and a cat-inside lock a Bearer token cannot override.
Most of the table above is exactly what it excludes. The portal is a person with a session, so give it
a **session-only** admin surface and keep `/api/v1` as it is.

The cheapest correct version reuses the existing handlers: they already validate (the schedule
cleaners are strict about shape, permissive about content), they already deliver over MQTT or the
heartbeat queue, and the classic console proves them daily.

1. **Gate the classic `/api/*` routes to `session` only.** On PR 2's branch, `portal_gate` lets a
   request through when `request_auth` is `session` **or** `bearer`, and `/api/*` is not exempt. That
   means a Bearer `api_token` holder (jackh-mcp, Shortcuts) can already reach
   `POST /api/devices/{id}/command` with `dump_litter`, the patchers, proxy mode and device removal,
   which bypasses every `/api/v1` guardrail. The fix is one rule in `portal_gate`: outside `/api/v1/`
   and `/portal/api/`, accept `session` and refuse `bearer` with 403. This is worth doing even before
   the portal uses these routes.
2. **Call those routes from the portal** for everything in the table, under the same
   cross-origin check PR 2 already applies to the session cookie.
3. **Small additions the prototype assumes:**
   - `POST /api/pets/unbound/{ref}/bind {pet_id}`: binding exists (`bind_pet_ref`), but the classic
     console reaches it by reading the pet, appending to `device_pet_ids` and posting the whole list
     back. That read-modify-write can drop an alias if two binds race. A dedicated route makes the
     portal's Bind button one atomic call.
   - A schedule `GET` per device that returns `schedule_targets()` on its own, so the Schedules page
     does not have to fetch every device's full detail.
   - Optional: `sync_pending` per setting/schedule in the device detail, so "syncs on next heartbeat"
     comes from the server instead of a client-side timer.

If Jack would rather the portal not touch the classic routes at all, the alternative is a mirror
under `/portal/api/admin/*` with the same handlers and a session-only check. It is more code for the
same behaviour.

## Still open

- Whether Deodorize / Reset / Resume also lock when a cat is inside (currently warn only).
- Whether the classic console stays at `/admin` permanently or retires once the portal reaches parity.
