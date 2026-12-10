// Thin client for /api/v1/* (web/api/v1.py) and the portal's own sign-in
// (web/portal.py). The portal deliberately uses nothing else: every guardrail
// the agent API enforces holds for a person in the browser too.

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

export const api = {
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
