import { useEffect, useState } from 'react';
import { adminApi, api, type Device, type DeviceDetail } from '../api';
import { EventRows } from '../components/Activity';
import {
  ActionButton,
  catAge,
  FeedControls,
  FlowSelector,
  FOUNTAIN_ACTIONS,
  LITTER_ACTIONS,
} from '../components/Actions';
import { CameraTile } from '../components/CameraTile';
import { scheduleSummary } from '../components/ScheduleEditors';
import { useStore, type DeviceTab, type Route } from '../store';
import { AdvancedTab, SettingsTab, useAdminDetail } from './DeviceAdmin';
import { ago, hm, Icon, kindLabel, pad, shortName, useNow } from '../util';
import { openLatestClip } from './Cameras';
import { fmtQty, quantityOf, type UnitDisplay } from '../units';

const PREFERRED: Record<string, string[]> = {
  litter: ['litter_weight', 'waste_bin', 'n60_spray_days', 'rssi', 'last_visit', 'device_status'],
  feeder: ['hopper1_level', 'hopper2_level', 'bowl_surplus', 'dc_millivolts', 'rssi', 'last_feed'],
  fountain: [
    'clean_tank_state',
    'waste_tank_state',
    'tray_full',
    'pump_running',
    'last_drink',
    'rssi',
  ],
};

function fmt(v: unknown, unit: string | null, binary = false, key = '', u?: UnitDisplay) {
  const q = u && typeof v === 'number' ? quantityOf(key, unit) : null;
  if (q && u) return fmtQty(q, v as number, u);
  if (binary && (v === 0 || v === 1 || v === '0' || v === '1')) return Number(v) ? 'Yes' : 'No';
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number')
    return `${Number.isInteger(v) ? v : v.toFixed(2)}${unit ? ` ${unit}` : ''}`;
  const s = String(v);
  // ISO timestamps from the "last_*" sensors read better as a local time.
  if (/^\d{4}-\d\d-\d\dT/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime()))
      return `${pad(d.getHours())}:${pad(d.getMinutes())}${d.toDateString() === new Date().toDateString() ? '' : ` · ${d.toLocaleDateString()}`}`;
  }
  return unit ? `${s} ${unit}` : s;
}

function Telemetry({ d }: { d: Device }) {
  const now = useNow();
  const { unitDisplay } = useStore();
  const keys = PREFERRED[d.category] ?? [];
  const rows: [string, React.ReactNode][] = [];
  if (d.is_litter)
    rows.push([
      'Cat Inside',
      d.cat_inside ? (
        <span style={{ color: 'var(--warn)' }}>Yes · reported {catAge(d, now)}</span>
      ) : (
        'No'
      ),
    ]);
  for (const k of keys) {
    const s = d.sensors[k];
    if (s) rows.push([s.name, fmt(s.value, s.unit, s.binary, k, unitDisplay)]);
  }
  const rest = Object.entries(d.sensors).filter(([k]) => !keys.includes(k));
  return (
    <section className="panel" aria-label="Telemetry">
      <div className="panel-head">
        <h2>Telemetry</h2>
        <span className="t3 mono">
          {d.online
            ? d.last_state_report
              ? `state report ${ago(now - d.last_state_report)}`
              : 'no state report yet'
            : 'no report · offline'}
        </span>
      </div>
      {rows.length ? (
        <dl className="tele">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="panel-body t3">No readings yet.</div>
      )}
      {rest.length > 0 && (
        <details className="sensor-more">
          <summary>All readings ({rest.length})</summary>
          <dl className="tele">
            {rest.map(([k, s]) => (
              <div key={k}>
                <dt>{s.name}</dt>
                <dd>{fmt(s.value, s.unit, s.binary, k, unitDisplay)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}

function PendingChip({ d }: { d: Device }) {
  const { pending } = useStore();
  const now = useNow();
  const p = pending[d.id];
  if (!p && !d.pending_commands) return null;
  return (
    <span className="chip warn" role="status">
      <span className="dot warn pulse" />
      <span className="trunc">
        Queued (next heartbeat ~15s) · {p ? p.label : 'a command'}
        {p && <span className="mono"> · waiting {Math.floor(now - p.at)}s</span>}
      </span>
    </span>
  );
}

function Controls({ d, detail }: { d: Device; detail: DeviceDetail | null }) {
  const flow = detail?.entities.find(e => e.key === 'flow_mode')?.value;
  return (
    <section className="panel" aria-label="Controls">
      <div className="panel-head">
        <h2>Controls</h2>
        <PendingChip d={d} />
      </div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!d.online && (
          <div className="banner err">
            <Icon name="alert" />
            <span>{shortName(d)} is offline. Commands are disabled until it reports again.</span>
          </div>
        )}
        {d.is_litter && (
          <>
            {d.cat_inside && (
              <div className="banner" role="status">
                <Icon name="alert" />
                <span>
                  Cat inside. Clean and Level are locked. If the detection is wrong you can override
                  from either button.
                </span>
              </div>
            )}
            <div className="row wrap">
              {LITTER_ACTIONS.map(a => (
                <ActionButton key={a.id} d={d} a={a} />
              ))}
            </div>
          </>
        )}
        {d.is_feeder && <FeedControls d={d} />}
        {d.is_fountain && (
          <>
            <FlowSelector d={d} current={typeof flow === 'string' ? flow : null} />
            <div className="row wrap">
              {FOUNTAIN_ACTIONS.map(a => (
                <ActionButton key={a.id} d={d} a={a} />
              ))}
            </div>
          </>
        )}
        {!d.is_litter && !d.is_feeder && !d.is_fountain && (
          <p className="t3">This device has no portal controls yet.</p>
        )}
      </div>
    </section>
  );
}

function Schedules({ detail, nav }: { detail: DeviceDetail | null; nav: (r: Route) => void }) {
  return (
    <section className="panel" aria-label="Schedules">
      <div className="panel-head">
        <h2>Schedules</h2>
        <button type="button" className="btn" onClick={() => nav({ view: 'schedules' })}>
          <Icon name="cal" size={12} />
          Edit on Schedules
        </button>
      </div>
      {detail === null ? (
        <div className="skeleton">Loading…</div>
      ) : detail.schedules.length ? (
        <div className="rows">
          {detail.schedules.map(s => (
            <div key={s.target} className="sched-row">
              <span className="trunc">{s.name}</span>
              <span className="t3 mono trunc" style={{ fontSize: 12, maxWidth: 260 }}>
                {scheduleSummary(s)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="panel-body t3">No schedules for this device.</div>
      )}
    </section>
  );
}

const TABS: [DeviceTab, string][] = [
  ['overview', 'Overview'],
  ['settings', 'Settings'],
  ['advanced', 'Advanced'],
];

export function DeviceView({
  id,
  tab,
  nav,
}: {
  id: number;
  tab: DeviceTab;
  nav: (r: Route) => void;
}) {
  const { devices, events, pending, setClip, say } = useStore();
  const d = devices?.find(x => x.id === id);
  const [detail, setDetail] = useState<DeviceDetail | null>(null);
  const pickupKey = pending[id]?.at ?? 0;
  useEffect(() => {
    let live = true;
    const load = () =>
      api.device(id).then(
        r => live && setDetail(r),
        () => {},
      );
    load();
    const t = setInterval(load, 15000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [id, pickupKey]);
  const [admin, , reloadAdmin] = useAdminDetail(id, tab !== 'overview', pickupKey);
  const isCam = !!d?.is_camera;
  const [talk, setTalk] = useState(false);
  useEffect(() => {
    if (!isCam) return setTalk(false);
    let live = true;
    adminApi.patchers(id).then(
      r => live && setTalk(!!r.patchers.talk?.applied),
      () => live && setTalk(false),
    );
    return () => {
      live = false;
    };
  }, [id, isCam]);

  if (!devices) return <div className="page skeleton">Loading…</div>;
  if (!d) return <div className="page t2">No device {id} on this server.</div>;
  const mine = (events ?? []).filter(e => e.device_id === d.id);
  const histTitle = d.is_litter
    ? 'Visits and waste photos'
    : d.is_feeder
      ? 'Feeding clips'
      : d.is_fountain
        ? 'Drinking clips'
        : 'Events';
  return (
    <div className="page">
      <header className="page-head row between wrap">
        <div>
          <h1>{d.name}</h1>
          <p className="t2 row" style={{ gap: 6 }}>
            <span className={`dot ${d.online ? 'ok' : 'err'}`} />
            {d.online ? 'Online' : 'Offline'} · {kindLabel[d.category]} ·{' '}
            <span className="mono">{d.transport === 'mqtt' ? 'MQTT' : 'HTTP heartbeat'}</span>
            {d.firmware && (
              <>
                {' '}
                · <span className="mono">FW {d.firmware}</span>
              </>
            )}
          </p>
        </div>
      </header>
      <div className="tabs" role="tablist" aria-label="Device sections">
        {TABS.map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => nav({ view: 'device', id, tab: k })}
          >
            {l}
          </button>
        ))}
      </div>
      {tab === 'settings' ? (
        <SettingsTab dev={d} detail={admin} reload={() => void reloadAdmin()} />
      ) : tab === 'advanced' ? (
        <AdvancedTab dev={d} detail={admin} reload={() => void reloadAdmin()} nav={nav} />
      ) : (
        <div className="cols">
          <div className="stack">
            {d.is_camera && (
              <CameraTile
                device={d}
                variant="device"
                talk={talk}
                onLatestClip={() => openLatestClip(events, d, setClip, say)}
              />
            )}
            <section className="panel" aria-label={histTitle}>
              <div className="panel-head">
                <h2>{histTitle} · last two days</h2>
                {mine[0] && <span className="t3 mono">latest {hm(mine[0].display_ts)}</span>}
              </div>
              <EventRows
                events={mine}
                devices={devices}
                empty="Nothing recorded in the last two days."
                showDevice={false}
              />
            </section>
          </div>
          <div className="stack">
            <Telemetry d={d} />
            <Controls d={d} detail={detail} />
            <Schedules detail={detail} nav={nav} />
          </div>
        </div>
      )}
    </div>
  );
}
