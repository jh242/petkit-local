import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  api,
  ApiError,
  setAdminBase,
  setUnauthorizedHandler,
  type Device,
  type Pet,
  type PetEvent,
  type Session,
} from './api';
import { nowSec, shortName } from './util';
import { UNIT_PRESETS, type UnitDisplay, type UnitSystem } from './units';

// ---------------------------------------------------------------- routing
export type DeviceTab = 'overview' | 'settings' | 'advanced';
export type SetupTab = 'server' | 'proxy' | 'logs';
export type Route =
  | { view: 'cameras' | 'pets' | 'schedules' | 'login' }
  | { view: 'setup'; tab: SetupTab }
  | { view: 'device'; id: number; tab: DeviceTab };

const DEVICE_TABS: DeviceTab[] = ['overview', 'settings', 'advanced'];
const SETUP_TABS: SetupTab[] = ['server', 'proxy', 'logs'];

function parseHash(): Route {
  const h = window.location.hash;
  const m = h.match(/^#\/devices\/(\d+)(?:\/(\w+))?$/);
  if (m) {
    const tab = DEVICE_TABS.includes(m[2] as DeviceTab) ? (m[2] as DeviceTab) : 'overview';
    return { view: 'device', id: Number(m[1]), tab };
  }
  const st = h.match(/^#\/setup(?:\/(\w+))?$/);
  if (st) {
    const tab = SETUP_TABS.includes(st[1] as SetupTab) ? (st[1] as SetupTab) : 'server';
    return { view: 'setup', tab };
  }
  if (h === '#/pets') return { view: 'pets' };
  if (h === '#/schedules') return { view: 'schedules' };
  if (h === '#/login') return { view: 'login' };
  return { view: 'cameras' };
}
export const hashFor = (r: Route) =>
  r.view === 'device'
    ? `#/devices/${r.id}${r.tab === 'overview' ? '' : `/${r.tab}`}`
    : r.view === 'setup'
      ? `#/setup${r.tab === 'server' ? '' : `/${r.tab}`}`
      : `#/${r.view}`;

export function useRoute() {
  const [route, setRoute] = useState<Route>(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const nav = useCallback((r: Route) => {
    if (window.location.hash !== hashFor(r)) window.location.hash = hashFor(r);
    else setRoute(r);
    document.getElementById('main')?.scrollTo({ top: 0 });
  }, []);
  return [route, nav] as const;
}

// ---------------------------------------------------------------- per-camera stream state
// snapshot (never started) | connecting (go2rtc's ~6s cooldown, §3.1) | live | paused.
// `unavailable` and `offline` are derived from the device, not stored.
export type CamMode = 'snapshot' | 'connecting' | 'live' | 'paused';
export type Cam = {
  mode: CamMode;
  muted: boolean;
  connectAt: number;
  pausedAt: number;
  frame: string | null;
};
export type CamState = CamMode | 'unavailable' | 'offline';

export function camState(d: Device, c: Cam | undefined): CamState {
  if (!d.online) return 'offline';
  if (!d.live_stream?.available && (!c || c.mode !== 'paused')) return 'unavailable';
  return c?.mode ?? 'snapshot';
}

// ---------------------------------------------------------------- the store
export type Toast = { kind: 'ok' | 'warn' | 'err' | 'info'; msg: string; id: number };
export type Pending = { label: string; at: number };
export type Snap = { path: string; ts: number } | null;
export type Clip = { id: PetEvent['id'] } | null;

type Store = {
  session: Session | null;
  refreshSession: () => Promise<void>;
  devices: Device[] | null;
  deviceError: string | null;
  refreshDevices: () => void;
  events: PetEvent[] | null;
  refreshEvents: () => void;
  pets: Pet[];
  refreshPets: () => void;
  units: UnitSystem;
  unitDisplay: UnitDisplay;
  setUnits: (u: UnitSystem) => Promise<void>;
  snaps: Record<number, Snap>;
  cams: Record<number, Cam>;
  setCam: (id: number, patch: Partial<Cam>) => void;
  pending: Record<number, Pending>;
  /** Why this device cannot take a command right now, or null. */
  busyReason: (d: Device) => string | null;
  submit: (
    d: Device,
    label: string,
    send: () => Promise<{ delivered?: string }>,
  ) => Promise<boolean>;
  toast: Toast | null;
  say: (kind: Toast['kind'], msg: string) => void;
  clip: Clip;
  setClip: (c: Clip) => void;
};

const Ctx = createContext<Store | null>(null);
export const useStore = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore outside StoreProvider');
  return s;
};

const deliveredOf = (r: { delivered?: string; results?: { delivered: string }[] }) =>
  r.delivered ?? r.results?.[0]?.delivered ?? 'heartbeat-queue';

export function StoreProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [events, setEvents] = useState<PetEvent[] | null>(null);
  const [pets, setPets] = useState<Pet[]>([]);
  const [snaps, setSnaps] = useState<Record<number, Snap>>({});
  const [cams, setCams] = useState<Record<number, Cam>>({});
  const [pending, setPending] = useState<Record<number, Pending>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [clip, setClip] = useState<Clip>(null);
  const [tick, setTick] = useState(0);
  const toastTimer = useRef<number | undefined>(undefined);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const say = useCallback((kind: Toast['kind'], msg: string) => {
    window.clearTimeout(toastTimer.current);
    setToast({ kind, msg, id: Date.now() });
    toastTimer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const sess = await api.session();
      setAdminBase(sess.admin_path || '');
      setSession(sess);
    } catch {
      setSession({
        ok: false,
        authenticated: false,
        auth: null,
        login_required: true,
        login_configured: true,
        override_available: false,
        public_url: '',
        admin_path: '',
      });
    }
  }, []);
  useEffect(() => {
    void refreshSession();
    setUnauthorizedHandler(() => void refreshSession());
  }, [refreshSession]);

  const authed = !!session?.authenticated;

  // Devices: every 5s, every 2s while a command waits for its heartbeat.
  const fetchDevices = useCallback(async () => {
    const startedAt = nowSec();
    try {
      const list = await api.devices();
      setDevices(list);
      setDeviceError(null);
      // Pickup = the device's queue drained, judged only on a read that
      // STARTED after the command was queued (an older read still says 0).
      const done = Object.entries(pendingRef.current).filter(([id, p]) => {
        const d = list.find(x => x.id === Number(id));
        return startedAt > p.at + 0.5 && (!d || d.pending_commands === 0);
      });
      if (done.length) {
        setPending(cur => {
          const next = { ...cur };
          for (const [id] of done) delete next[Number(id)];
          return next;
        });
        const [id, p] = done[0];
        const d = list.find(x => x.id === Number(id));
        say('ok', `${d ? shortName(d) : 'Device'} picked up “${p.label}” on its heartbeat`);
        setTick(t => t + 1);
      }
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401))
        setDeviceError(e instanceof Error ? e.message : String(e));
    }
  }, [say]);
  const anyPending = Object.keys(pending).length > 0;
  useEffect(() => {
    if (!authed) return;
    void fetchDevices();
    const t = setInterval(fetchDevices, anyPending ? 2000 : 5000);
    return () => clearInterval(t);
  }, [authed, anyPending, fetchDevices]);

  // Events: today and yesterday, every 30s and after any pickup.
  const fetchEvents = useCallback(async () => {
    try {
      setEvents(await api.events({ days: 2, limit: 200 }));
    } catch {
      setEvents(cur => cur ?? []);
    }
  }, []);
  useEffect(() => {
    if (!authed) return;
    void fetchEvents();
    const t = setInterval(fetchEvents, 30000);
    return () => clearInterval(t);
  }, [authed, fetchEvents, tick]);

  const [units, setUnitsState] = useState<UnitSystem>('metric');
  const [unitDisplay, setUnitDisplay] = useState<UnitDisplay>(UNIT_PRESETS.metric);
  useEffect(() => {
    if (!authed) return;
    api.preferences().then(
      p => {
        setUnitsState(p.units);
        setUnitDisplay(p.display);
      },
      () => {},
    );
  }, [authed]);
  const setUnits = useCallback(async (u: UnitSystem) => {
    const p = await api.setUnits(u);
    setUnitsState(p.units);
    setUnitDisplay(p.display);
  }, []);

  const fetchPets = useCallback(() => {
    api.pets().then(setPets, () => setPets([]));
  }, []);
  useEffect(() => {
    if (authed) fetchPets();
  }, [authed, fetchPets]);

  // Latest still per camera, for the tile under a stream that is not running.
  const cameraIds = useMemo(
    () =>
      (devices ?? [])
        .filter(d => d.is_camera)
        .map(d => d.id)
        .join(','),
    [devices],
  );
  useEffect(() => {
    if (!authed || !cameraIds) return;
    const load = () =>
      cameraIds
        .split(',')
        .forEach(id =>
          api
            .latestSnapshot(Number(id))
            .then(s =>
              setSnaps(cur => ({ ...cur, [Number(id)]: s ? { path: s.path, ts: s.ts } : null })),
            ),
        );
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [authed, cameraIds]);

  const setCam = useCallback((id: number, patch: Partial<Cam>) => {
    const fresh: Cam = { mode: 'snapshot', muted: true, connectAt: 0, pausedAt: 0, frame: null };
    setCams(cur => ({ ...cur, [id]: { ...fresh, ...cur[id], ...patch } }));
  }, []);

  const busyReason = useCallback(
    (d: Device) => {
      if (!d.online) return `${shortName(d)} is offline.`;
      const p = pending[d.id];
      if (p) return `${shortName(d)} already has “${p.label}” queued. Wait for its heartbeat.`;
      if (d.pending_commands > 0)
        return `${shortName(d)} has a command queued already. Wait for its heartbeat.`;
      return null;
    },
    [pending],
  );

  // One path for every physical action: the caller has already confirmed.
  const submit = useCallback(
    async (d: Device, label: string, send: () => Promise<{ delivered?: string }>) => {
      const why = busyReason(d);
      if (why) {
        say('err', why);
        return false;
      }
      const r = await send(); // errors propagate: the caller knows what a 409/429 means
      if (deliveredOf(r) === 'mqtt') {
        say('ok', `Sent to ${shortName(d)} over MQTT: ${label}`);
        setTick(t => t + 1);
      } else {
        setPending(cur => ({ ...cur, [d.id]: { label, at: nowSec() } }));
        say('warn', `Queued “${label}” for ${shortName(d)} · next heartbeat ~15s`);
      }
      void fetchDevices();
      return true;
    },
    [busyReason, say, fetchDevices],
  );

  const value: Store = {
    session,
    refreshSession,
    devices,
    deviceError,
    refreshDevices: () => void fetchDevices(),
    events,
    refreshEvents: () => void fetchEvents(),
    pets,
    refreshPets: fetchPets,
    units,
    unitDisplay,
    setUnits,
    snaps,
    cams,
    setCam,
    pending,
    busyReason,
    submit,
    toast,
    say,
    clip,
    setClip,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
