import type { UnitDisplay, UnitSystem } from './units';
// Thin client for /api/v1/* (web/api/v1.py), the portal's own sign-in
// (web/portal.py), and — for the admin pages only — the classic /api/* routes
// the Admin Console uses. Everyday controls stay on /api/v1 so its guardrails
// (feed cap, cat-inside lock) hold in the browser too; the classic routes are
// session-only on the server, never reachable with the agent's Bearer token.

/**
 * The add-on's root, worked out from where this page is served: `/` when the
 * portal owns the root (`portal_root`), else the parent of `…/portal/`.
 */
const DIR = window.location.pathname.replace(/[^/]*$/, '');
export const ROOT = DIR.endsWith('/portal/') ? DIR.slice(0, -'portal/'.length) : DIR;

export type Sensor = { name: string; value: unknown; unit: string | null; binary?: boolean };

export type FeedCap = {
  used_6h: number;
  remaining_6h: number;
  max_per_6h: number;
  max_per_call: number;
  reset_in_sec: number;
};

export type LiveStream = {
  available: boolean;
  rtsp_url: string | null;
  mse_path: string | null;
  public_live_url: string | null;
  /** The server keeps this stream running: start live without being asked. */
  always_on?: boolean;
};

export type Device = {
  id: number;
  type: string;
  name: string;
  category: 'litter' | 'feeder' | 'fountain' | 'purifier' | 'other';
  sn: string;
  firmware: string;
  online: boolean;
  mqtt_connected: boolean;
  transport: 'mqtt' | 'heartbeat';
  pending_commands: number;
  last_seen: number | null;
  last_heartbeat: number | null;
  last_state_report: number | null;
  is_camera: boolean;
  is_feeder: boolean;
  is_litter: boolean;
  is_fountain: boolean;
  sensors: Record<string, Sensor>;
  safe_actions: string[];
  live_stream: LiveStream | null;
  cat_inside?: boolean;
  feed_cap?: FeedCap | null;
  dual_hopper?: boolean;
};

export type ScheduleTarget = {
  target: string;
  name: string;
  kind: 'ranges' | 'weekly' | 'points' | 'feed';
  value: unknown;
  dual?: boolean;
};

export type Entity = {
  component: string;
  key: string;
  name: string;
  value: unknown;
  unit: string | null;
  settable: boolean;
};

export type DeviceDetail = Device & {
  settings: Record<string, unknown>;
  schedules: ScheduleTarget[];
  entities: Entity[];
};

export type Media = {
  highlight_url: string | null;
  playback_url: string | null;
  preview_url: string | null;
  poster_url: string | null;
  waste: string[];
  health: string[];
  snapshot_url: string | null;
  video_pending: boolean;
};

export type PetEvent = {
  id: string | number;
  kind: string;
  event_kind: string | null;
  event_type: number | null;
  device_id: number;
  device_type: string;
  device_name: string;
  ts: number;
  display_ts: number;
  pet_id: number | null;
  pet_name: string | null;
  label: string | null;
  duration_sec: number | null;
  weight: number | null;
  bits: unknown;
  media: Media | null;
};

export type Pet = {
  id: number;
  name: string;
  weight: number | null;
  device_ids: number[];
  face_count: number;
};

export type PetSummary = {
  pet_id: number;
  name: string;
  profile_weight: number | null;
  toilet_visits: number;
  eating_events: number;
  drinking_events: number;
  pet_detections: number;
  last_seen_ts: number | null;
  last_toilet_ts: number | null;
  avg_toilet_duration_sec: number | null;
  weight_stats: { latest: number; min: number; max: number; avg: number; samples: number } | null;
};

export type Session = {
  ok: boolean;
  authenticated: boolean;
  auth: 'open' | 'bearer' | 'session' | null;
  login_required: boolean;
  login_configured: boolean;
  override_available: boolean;
  public_url: string;
  /** Where the Admin Console is, relative to ROOT: `admin/` or `` (the root). */
  admin_path: string;
};

/** An API answer that was not 2xx, with its JSON body when there was one. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public body: Record<string, unknown>,
  ) {
    super(String(body.error || `HTTP ${status}`));
  }
}

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body = init?.body;
  if (init?.body instanceof Blob)
    headers['Content-Type'] = init.body.type || 'application/octet-stream';
  if (init?.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  const res = await fetch(ROOT + path, { ...init, body, headers, credentials: 'same-origin' });
  let data: Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  if (res.status === 401 && !path.startsWith('portal/api/')) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

/** `/api/v1/media/<rel>`: the stored path, one segment encoded at a time. */
export const mediaUrl = (rel: string, thumb = false) =>
  `${ROOT}api/v1/media/${thumb ? 'thumb/' : ''}${rel.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;

export type Preferences = {
  units: UnitSystem;
  display: UnitDisplay;
};

export const api = {
  preferences: () => call<Preferences>('api/v1/preferences'),
  setUnits: (units: UnitSystem) =>
    call<Preferences>('api/v1/preferences', { method: 'POST', json: { units } }),
  session: () => call<Session>('portal/api/session'),
  login: (password: string) =>
    call<{ ok: boolean }>('portal/api/login', { method: 'POST', json: { password } }),
  logout: () => call<{ ok: boolean }>('portal/api/logout', { method: 'POST' }),

  devices: () => call<{ devices: Device[] }>('api/v1/devices').then(r => r.devices),
  device: (id: number) =>
    call<{ device: DeviceDetail }>(`api/v1/devices/${id}`).then(r => r.device),
  events: (q: { days: number; limit?: number; device?: number; pet?: number }) => {
    const p = new URLSearchParams({ days: String(q.days), limit: String(q.limit ?? 200) });
    if (q.device != null) p.set('device', String(q.device));
    if (q.pet != null) p.set('pet', String(q.pet));
    return call<{ events: PetEvent[] }>(`api/v1/events?${p}`).then(r => r.events);
  },
  latestSnapshot: (device: number) =>
    call<{ path: string; ts: number }>(
      `api/v1/media/latest?device=${device}&kind=snapshot&days=7`,
    ).catch(() => null),
  pets: () => call<{ pets: Pet[] }>('api/v1/pets').then(r => r.pets),
  petsSummary: (days: number) =>
    call<{ pets: PetSummary[] }>(`api/v1/pets/summary?days=${days}`).then(r => r.pets),

  litter: (id: number, action: string, force = false) =>
    call<{ ok: boolean; delivered: string; override?: boolean }>(`api/v1/devices/${id}/clean`, {
      method: 'POST',
      json: force ? { action, force: true } : { action },
    }),
  fountain: (id: number, body: { action?: string; flow_mode?: string }) =>
    call<{ ok: boolean; results: { delivered: string }[] }>(`api/v1/devices/${id}/fountain`, {
      method: 'POST',
      json: body,
    }),
  feed: (id: number, hopper1: number, hopper2: number) =>
    call<{
      ok: boolean;
      delivered: string;
      used_6h: number;
      remaining_6h: number;
      max_per_6h: number;
    }>(`api/v1/devices/${id}/feed`, {
      method: 'POST',
      json: { hopper1, hopper2, portions: hopper1 },
    }),
};

/** The stock panel (the portal's Admin Console). */
export const adminUrl = (s: Session | null) => ROOT + (s?.admin_path ?? '');

// ---------------------------------------------------------------- admin (classic /api/*)
// The Admin Console's routes, under `admin/` when the portal owns the root.

let adminBase = '';
/** Set from the session: `admin/` with `portal_root`, else `` (the panel is at the root). */
export const setAdminBase = (path: string) => {
  adminBase = path;
};
/** A URL the classic API handed back (`api/pets/…/photo`), made absolute. */
export const adminHref = (rel: string) => ROOT + adminBase + rel.replace(/^\/+/, '');
const admin = <T>(path: string, init?: RequestInit & { json?: unknown }) =>
  call<T>(adminBase + 'api/' + path, init);

export type AdminEntity = {
  component:
    | 'sensor'
    | 'binary_sensor'
    | 'switch'
    | 'select'
    | 'number'
    | 'button'
    | 'text'
    | string;
  key: string;
  name: string;
  value_path: string;
  unit: string | null;
  device_class: string | null;
  options: string[] | null;
  option_values: unknown[] | null;
  settable: boolean;
  entity_category: 'config' | 'diagnostic' | null;
  min: number | null;
  max: number | null;
  step: number | null;
  value: unknown;
};

export type TimezoneInfo = {
  effective: number;
  override: number | null;
  reported: number | null;
  locale: string;
  source: 'override' | 'locale' | 'device' | 'server';
};

export type AdminDevice = {
  id: number;
  type: string;
  name: string;
  sn: string;
  mac: string;
  firmware: string;
  online: boolean;
  mqtt_connected: boolean;
  is_camera: boolean;
  is_feeder: boolean;
  supports_ai: boolean;
  last_heartbeat: number | null;
  last_state_report: number | null;
  last_seen: number | null;
  last_mqtt: number | null;
  mqtt_subscriptions: string[];
  queue: number;
  http_count: number;
  mqtt_count: number;
  ble: { id: number; type: string; mac: string }[];
  state: Record<string, unknown>;
  settings: Record<string, unknown>;
  config: Record<string, unknown>;
  schedules: ScheduleTarget[];
  entities: AdminEntity[];
  actions: { key: string; name: string; destructive: boolean }[];
  capInfo: { is_camera: boolean; capabilities: Record<string, boolean> } | null;
  timezoneInfo: TimezoneInfo;
  logInfo: { log_upload_enabled: boolean; reason: string | null };
  aiInfo: { supports_ai: boolean; ai_enabled: boolean } | null;
};

export type Delivery = { ok: boolean; delivered: string };

export type BleAccessory = {
  petkit_id: number;
  ble_type: string;
  name: string;
  parent_name: string;
  parent_type: string;
  parent_online: boolean;
  last_seen: number | null;
  entities: AdminEntity[];
  mac: string;
  secret: string;
  interval: number;
  link_with: number;
  serial_number: string;
  scan_type: number;
  scan_type_is_guessed: boolean;
  wire_entry: { type?: number } & Record<string, unknown>;
  state: Record<string, unknown>;
};
export type BlePair = {
  ble_type: string;
  mac: string;
  secret: string;
  serial_number: string;
  link_with: number;
  petkit_id?: number;
  interval?: number;
  scan_type?: number;
};

export type Sound = {
  id: number;
  name: string;
  filename: string;
  size: number;
  digest: string;
  duration: number;
  uploaded_at: number;
};

export type Patcher = {
  id: string;
  name: string;
  description: string;
  status: string;
  applied: boolean;
  unavailable: string;
  greyed: boolean;
  needs_bytes: number;
  needs_pubkey?: boolean;
  ssh_pubkey?: string;
};

export type DeferredFeed = { id: string; a1: number; a2: number; fire_at: number };

export type AdminPet = {
  id: number;
  name: string;
  weight: number | null;
  device_ids_json?: string | number[] | null;
  device_pet_ids_json?: string | null;
  faces: { id: number; url: string }[];
};

export type Unbound = { pet_ref: number; count: number; last_ts: number };

export type LiveSettings = {
  proxy_mode: boolean;
  proxy_upstream: string;
  proxy_dns: string;
  proxy_block_run_cmd: boolean;
  proxy_block_ota: boolean;
  proxy_block_log_upload: boolean;
  proxy_media_real_oss: boolean;
  proxy_local_cvr_window: boolean;
  proxy_mqtt_bridge: boolean;
  proxy_only: string;
  capture: boolean;
  live_always_on: boolean;
};

export type ServerInfo = {
  version: string;
  api_url: string;
  mqtt_tls: boolean;
  mqtt_tls_port: number;
  mqtt_port: number;
  strict_auth: boolean;
  cert_exists: boolean;
  ha_publishing: boolean;
  ha_enabled: boolean;
  device_count: number;
  settings: LiveSettings;
  settings_writable: boolean;
  ai_device_names: string[];
  upstreams: { key: string; url: string; default: boolean }[];
  redactions: Record<string, number>;
  upstream: Record<string, number>;
};

export type Retention = Record<string, { max_mb: number | null; max_days: number | null }>;

export type BlockedRecord = {
  id: number;
  created_at: number;
  device_id: number | null;
  kind: string | null;
  transport: string | null;
  endpoint: string | null;
  field_path: string | null;
};

export type CaptureFile = { name: string; size: number; lines: number };
export type DeviceLogFile = {
  rel: string;
  name: string;
  device: number | null;
  size: number;
  mtime: number;
};
export type HubEvent = {
  seq: number;
  ts: number;
  kind: string;
  device_id: number | null;
  summary: string;
};

const enc = encodeURIComponent;

export const adminApi = {
  device: (id: number) => admin<AdminDevice>(`devices/${id}`),
  entity: (id: number, entity: string, value: unknown) =>
    admin<Delivery>(`devices/${id}/command`, { method: 'POST', json: { entity, value } }),
  action: (id: number, action: string) =>
    admin<Delivery>(`devices/${id}/command`, { method: 'POST', json: { action } }),
  raw: (id: number, suffix: string, payload: unknown) =>
    admin<Delivery>(`devices/${id}/command`, { method: 'POST', json: { suffix, payload } }),
  saveSchedule: (id: number, target: string, value: unknown) =>
    admin<Delivery>(`devices/${id}/schedule`, { method: 'POST', json: { target, value } }),
  deferred: (id: number) =>
    admin<{ deferred: DeferredFeed[] }>(`devices/${id}/deferred-feed`).then(r => r.deferred),
  addDeferred: (id: number, f: { date: string; time: string; a1: number; a2: number }) =>
    admin<{ ok: boolean; feed: DeferredFeed }>(`devices/${id}/deferred-feed`, {
      method: 'POST',
      json: f,
    }),
  delDeferred: (id: number, feedId: string) =>
    admin<{ ok: boolean }>(`devices/${id}/deferred-feed/${enc(feedId)}`, { method: 'DELETE' }),
  capabilities: (id: number, patch: Record<string, boolean>) =>
    admin<{ capabilities: Record<string, boolean> }>(`devices/${id}/capabilities`, {
      method: 'POST',
      json: patch,
    }),
  timezone: (id: number, timezone: number | null) =>
    admin<Delivery & TimezoneInfo>(`devices/${id}/timezone`, {
      method: 'POST',
      json: { timezone },
    }),
  ai: (id: number, ai_enabled: boolean) =>
    admin<{ ai_enabled: boolean }>(`devices/${id}/ai`, { method: 'POST', json: { ai_enabled } }),
  logUpload: (id: number, log_upload_enabled: boolean) =>
    admin<{ log_upload_enabled: boolean }>(`devices/${id}/logs`, {
      method: 'POST',
      json: { log_upload_enabled },
    }),
  removeDevice: (id: number) =>
    admin<{ ok: boolean; orphaned_accessories: number[] }>(`devices/${id}`, { method: 'DELETE' }),
  patchers: (id: number) =>
    admin<{ patchers: Record<string, Patcher>; device_ip: string; supported: boolean }>(
      `devices/${id}/patcher`,
    ),
  patch: (id: number, patcher: string, action: 'apply' | 'remove', pubkey?: string) =>
    admin<{ ok: boolean }>(`devices/${id}/patcher`, {
      method: 'POST',
      json: pubkey ? { patcher, action, pubkey } : { patcher, action },
    }),

  pets: () => admin<{ pets: AdminPet[] }>('pets').then(r => r.pets),
  createPet: (name: string) => admin<{ pet: AdminPet }>('pets', { method: 'POST', json: { name } }),
  renamePet: (id: number, name: string) =>
    admin<{ pet: AdminPet }>(`pets/${id}`, { method: 'POST', json: { name } }),
  deletePet: (id: number) => admin<{ ok: boolean }>(`pets/${id}`, { method: 'DELETE' }),
  addFace: (id: number, jpeg: Blob) =>
    admin<{ face: { id: number; url: string } }>(`pets/${id}/faces`, {
      method: 'POST',
      body: jpeg,
    }),
  deleteFace: (id: number, faceId: number) =>
    admin<{ ok: boolean }>(`pets/${id}/faces/${faceId}`, { method: 'DELETE' }),
  unbound: () => admin<{ unbound: Unbound[] }>('pets/unbound').then(r => r.unbound),
  bind: (ref: number, petId: number) =>
    admin<{ bound_events: number }>(`pets/unbound/${ref}/bind`, {
      method: 'POST',
      json: { pet_id: petId },
    }),
  importPets: (deviceId: number) =>
    admin<{ imported: number; results: { outcome: string; name?: string }[] }>('pets/import', {
      method: 'POST',
      json: { device_id: deviceId },
    }),

  info: () => admin<ServerInfo>('info'),
  settings: (patch: Partial<LiveSettings>) =>
    admin<{ settings: LiveSettings; changed: string[] }>('settings', {
      method: 'POST',
      json: patch,
    }),
  retention: () => admin<{ retention: Retention }>('retention').then(r => r.retention),
  saveRetention: (patch: Retention) =>
    admin<{ retention: Retention }>('retention', { method: 'POST', json: patch }).then(
      r => r.retention,
    ),
  blocked: () =>
    admin<{ records: BlockedRecord[]; counts: Record<string, number> }>('blocked?limit=100'),
  captures: () => admin<{ dir: string; files: CaptureFile[]; enabled: boolean }>('capture'),
  deleteCapture: (name: string) =>
    admin<{ ok: boolean }>(`capture/${enc(name)}`, { method: 'DELETE' }),
  captureDownload: (name: string) => adminHref(`api/capture/${enc(name)}/download`),
  deviceLogs: () =>
    admin<{ dir: string; reason: string | null; files: DeviceLogFile[]; total_bytes: number }>(
      'devicelogs',
    ),
  deviceLog: (rel: string, q: string) =>
    admin<{ lines: [number, string][]; total: number; matched: number }>(
      `devicelogs/${rel.split('/').map(enc).join('/')}?limit=500&q=${enc(q)}`,
    ),
  hubEvents: () => admin<HubEvent[]>('events?limit=200'),

  ble: () => admin<{ accessories: BleAccessory[] }>('ble').then(r => r.accessories),
  blePair: (p: BlePair) =>
    admin<{ accessories: BleAccessory[] }>('ble', { method: 'POST', json: p }).then(
      r => r.accessories,
    ),
  bleImport: (deviceId: number) =>
    admin<{
      imported: number;
      results: { outcome: string; petkit_id?: number; ble_type?: string; endpoint?: string }[];
      accessories: BleAccessory[];
    }>('ble/import', { method: 'POST', json: { device_id: deviceId } }),
  bleUnpair: (id: number) =>
    admin<{ ok: boolean; note: string }>(`ble/${id}`, { method: 'DELETE' }),
  bleEntity: (id: number, entity: string, value: string) =>
    admin<{ ok: boolean; delivered: string }>(`ble/${id}/command`, {
      method: 'POST',
      json: { entity, value },
    }),
  blePoll: (id: number) => admin<{ ok: boolean }>(`ble/${id}/poll`, { method: 'POST' }),

  sounds: (id: number) => admin<{ sounds: Sound[] }>(`devices/${id}/sounds`).then(r => r.sounds),
  uploadSound: (id: number, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return admin<{ ok: boolean; sound: Sound }>(`devices/${id}/sounds`, {
      method: 'POST',
      body: form,
    });
  },
  playSound: (id: number, soundId: number) =>
    admin<Delivery>(`devices/${id}/sounds/${soundId}/play`, { method: 'POST' }),
  selectSound: (id: number, soundId: number) =>
    admin<Delivery>(`devices/${id}/sounds/${soundId}/select`, { method: 'POST' }),
  deleteSound: (id: number, soundId: number) =>
    admin<{ ok: boolean }>(`devices/${id}/sounds/${soundId}`, { method: 'DELETE' }),
  /** WebSocket URL for two-way talk (browser mic -> device speaker). */
  talkUrl: (id: number) =>
    new URL(adminHref(`api/devices/${id}/talk`), location.href).href.replace(/^http/, 'ws'),
};
