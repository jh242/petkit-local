// Setup: server-wide settings and the tools for when something is wrong.
// Everything here is the Admin Console's Setup / Capture / Log tabs, on the
// classic routes (session-only on the server).
import { useCallback, useEffect, useState } from 'react';
import {
  adminApi,
  type BlockedRecord,
  type CaptureFile,
  type DeviceLogFile,
  type HubEvent,
  type LiveSettings,
  type Retention,
  type ServerInfo,
} from '../api';
import { AddDevicePanel } from '../components/AddDevice';
import { bytes, ConfirmDialog, errText, Switch } from '../components/ui';
import { useStore, type Route, type SetupTab } from '../store';
import { ago, hms, Icon, useNow } from '../util';
import { UNIT_LABELS, type UnitSystem } from '../units';

const TABS: [SetupTab, string][] = [
  ['server', 'Server'],
  ['proxy', 'Proxy & capture'],
  ['logs', 'Logs'],
];

function useInfo() {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(
    () =>
      adminApi.info().then(
        i => (setInfo(i), setErr(null)),
        e => setErr(errText(e)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  return [info, err, load] as const;
}

// ---------------------------------------------------------------- server
const RETENTION_LABELS: Record<string, string> = {
  fullVideo: 'Playback',
  cloudDouble: 'Timelapse',
  dynamicVideo: 'Clips',
  eventImage: 'Snapshots',
  highLight: 'Highlights',
  wasteCheck: 'Waste photos',
  healthPic: 'Stool analysis',
  events: 'Event history',
  blocked: 'Blocked attempts',
  deviceLog: 'Device logs',
  rawUpload: 'Raw uploads',
  thumbnail: 'Thumbnails',
};

function RetentionPanel() {
  const { say } = useStore();
  const [r, setR] = useState<Retention | null>(null);
  const [draft, setDraft] = useState<Retention | null>(null);
  useEffect(() => {
    adminApi.retention().then(
      x => (setR(x), setDraft(x)),
      () => setR({}),
    );
  }, []);
  if (!r || !draft) return <section className="panel skeleton">Loading retention…</section>;
  const dirty = JSON.stringify(r) !== JSON.stringify(draft);
  const set = (k: string, f: 'max_mb' | 'max_days', v: string) =>
    setDraft({ ...draft, [k]: { ...draft[k], [f]: v === '' ? null : Math.max(0, Number(v)) } });
  return (
    <section className="panel" aria-label="Media retention">
      <div className="panel-head">
        <h2>Media retention</h2>
        <span className="t3">empty means no cap</span>
      </div>
      <table className="t">
        <thead>
          <tr>
            <th>Kind</th>
            <th>Max size (MB)</th>
            <th>Max age (days)</th>
          </tr>
        </thead>
        <tbody>
          {Object.keys(draft).map(k => (
            <tr key={k}>
              <td>
                {RETENTION_LABELS[k] ?? k} <span className="t3 mono">{k}</span>
              </td>
              {(['max_mb', 'max_days'] as const).map(f => (
                <td key={f}>
                  <input
                    type="number"
                    min={0}
                    className="input num mono"
                    aria-label={`${RETENTION_LABELS[k] ?? k} ${f === 'max_mb' ? 'size cap in MB' : 'age cap in days'}`}
                    value={draft[k][f] ?? ''}
                    onChange={e => set(k, f, e.target.value)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div
        className="panel-body row"
        style={{ borderTop: '1px solid var(--border)', justifyContent: 'flex-end' }}
      >
        <button type="button" className="btn ghost" disabled={!dirty} onClick={() => setDraft(r)}>
          Revert
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!dirty}
          onClick={async () => {
            try {
              const x = await adminApi.saveRetention(draft);
              setR(x);
              setDraft(x);
              say('ok', 'Retention saved. The next sweep uses it.');
            } catch (ex) {
              say('err', errText(ex));
            }
          }}
        >
          Save
        </button>
      </div>
    </section>
  );
}

function UnitsPanel() {
  const { units, unitDisplay: u, setUnits, say } = useStore();
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel" aria-label="Units">
      <div className="panel-head">
        <h2>Units</h2>
      </div>
      <div className="rows">
        <div className="set">
          <div style={{ minWidth: 0 }}>
            <div>Measurements</div>
            <div className="hint">
              Pets in {u.pet_weight}, food in {u.food}, litter in {u.litter_weight}, temperature in{' '}
              {u.temperature}, water in {u.water}. Shared with the iOS app.
            </div>
          </div>
          <div className="seg" role="group" aria-label="Units">
            {(Object.keys(UNIT_LABELS) as UnitSystem[]).map(k => (
              <button
                key={k}
                type="button"
                aria-pressed={units === k}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await setUnits(k);
                  } catch (ex) {
                    say('err', errText(ex));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {UNIT_LABELS[k]}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function LiveViewPanel({ info, reload }: { info: ServerInfo; reload: () => unknown }) {
  const { say, refreshDevices } = useStore();
  const [busy, setBusy] = useState(false);
  const on = !!info.settings.live_always_on;
  return (
    <section className="panel" aria-label="Live view">
      <div className="panel-head">
        <h2>Live view</h2>
      </div>
      <div className="rows">
        <div className="set">
          <div style={{ minWidth: 0 }}>
            <div>Keep cameras streaming</div>
            <div className="hint">
              The server holds one stream per camera and every viewer shares it, so live opens
              instantly. The cameras stream around the clock, about 1 Mbps of upload each.
            </div>
          </div>
          <Switch
            checked={on}
            label="Keep cameras streaming"
            disabled={busy || !info.settings_writable}
            onChange={async v => {
              setBusy(true);
              try {
                await adminApi.settings({ live_always_on: v });
                await reload();
                refreshDevices();
                say(
                  'ok',
                  v
                    ? 'Cameras will stay live. The server picks it up within 30 seconds.'
                    : 'Cameras stream only while someone watches.',
                );
              } catch (ex) {
                say('err', errText(ex));
              } finally {
                setBusy(false);
              }
            }}
          />
        </div>
      </div>
    </section>
  );
}

function ServerTab({ nav }: { nav: (r: Route) => void }) {
  const [info, err, reload] = useInfo();
  if (err) return <div className="banner err">{err}</div>;
  if (!info) return <div className="panel skeleton">Loading…</div>;
  const rows: [string, React.ReactNode][] = [
    ['Version', info.version],
    ['Device API', info.api_url],
    ['MQTT', `${info.mqtt_port}${info.mqtt_tls ? ` · TLS ${info.mqtt_tls_port}` : ''}`],
    ['TLS certificate', info.cert_exists ? 'present' : 'missing'],
    ['Strict MQTT auth', info.strict_auth ? 'on' : 'off'],
    [
      'Home Assistant',
      !info.ha_enabled ? 'disabled' : info.ha_publishing ? 'publishing' : 'not connected',
    ],
    ['Devices', String(info.device_count)],
    ['Recognition-capable models', info.ai_device_names.join(', ') || '—'],
  ];
  return (
    <div className="cols">
      <div className="stack">
        <section className="panel" aria-label="Connection">
          <div className="panel-head">
            <h2>Connection</h2>
            <span className="t3">set at startup</span>
          </div>
          <div className="panel-body">
            <dl className="kv">
              {rows.map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
        <AddDevicePanel apiUrl={info.api_url} nav={nav} />
      </div>
      <div className="stack">
        <UnitsPanel />
        <LiveViewPanel info={info} reload={reload} />
        <RetentionPanel />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- proxy & capture
const GUARDS: [keyof LiveSettings, string, string][] = [
  [
    'proxy_block_run_cmd',
    'Block run_cmd',
    'Strip shell commands the cloud tries to run on the device.',
  ],
  [
    'proxy_block_ota',
    'Block OTA push',
    'Answer the OTA endpoints locally; drop firmware images found elsewhere.',
  ],
  [
    'proxy_block_log_upload',
    'Block log upload',
    'Withhold the token a device needs to send its debug log to PetKit.',
  ],
  [
    'proxy_mqtt_bridge',
    'Upstream MQTT bridge',
    'Also bridge the device’s MQTT session to the real Aliyun broker.',
  ],
  [
    'proxy_media_real_oss',
    'Media to real OSS',
    'Let the device upload recordings to PetKit instead of here: nothing lands locally.',
  ],
  [
    'proxy_local_cvr_window',
    'Keep recording locally',
    'Ignore the cloud’s subscription window and tell the camera its storage is active.',
  ],
];

function TextSetting({
  label,
  value,
  placeholder,
  hint,
  disabled,
  onSave,
}: {
  label: string;
  value: string;
  placeholder: string;
  hint: string;
  disabled: boolean;
  onSave: (v: string) => Promise<void>;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <form
      className="set"
      onSubmit={e => {
        e.preventDefault();
        void onSave(v.trim());
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div>{label}</div>
        <div className="hint">{hint}</div>
      </div>
      <span className="row">
        <input
          className="input mono"
          style={{ width: 240 }}
          aria-label={label}
          placeholder={placeholder}
          value={v}
          disabled={disabled}
          onChange={e => setV(e.target.value)}
        />
        {v.trim() !== value && (
          <button type="submit" className="btn" disabled={disabled}>
            Set
          </button>
        )}
      </span>
    </form>
  );
}

function ProxyTab() {
  const { say } = useStore();
  const now = useNow(30000);
  const [info, err, reload] = useInfo();
  const [blocked, setBlocked] = useState<BlockedRecord[] | null>(null);
  const [caps, setCaps] = useState<CaptureFile[] | null>(null);
  const [confirmProxy, setConfirmProxy] = useState<boolean | null>(null);
  const [delCap, setDelCap] = useState<string | null>(null);
  const loadLists = useCallback(() => {
    adminApi.blocked().then(
      r => setBlocked(r.records),
      () => setBlocked([]),
    );
    adminApi.captures().then(
      r => setCaps(r.files),
      () => setCaps([]),
    );
  }, []);
  useEffect(loadLists, [loadLists]);
  if (err) return <div className="banner err">{err}</div>;
  if (!info) return <div className="panel skeleton">Loading…</div>;
  const s = info.settings;
  const w = info.settings_writable;
  const save = async (patch: Partial<LiveSettings>) => {
    try {
      await adminApi.settings(patch);
      await reload();
      say('ok', 'Saved. Applies immediately.');
    } catch (ex) {
      say('err', errText(ex));
      throw ex;
    }
  };
  const preset = info.upstreams.find(
    u => u.key === s.proxy_upstream || (!s.proxy_upstream && u.default),
  );
  return (
    <div className="cols">
      <div className="stack">
        <section className="panel" aria-label="Proxy and capture">
          <div className="panel-head">
            <h2>Proxy & capture</h2>
            {!w && <span className="chip warn">read-only on this install</span>}
          </div>
          <div className="rows">
            <div className="set">
              <div>
                <div>Proxy mode</div>
                <div className="hint">
                  Forward every device request to the real PetKit cloud and answer with its reply.
                </div>
              </div>
              <Switch
                checked={s.proxy_mode}
                label="Proxy mode"
                disabled={!w}
                onChange={v => setConfirmProxy(v)}
              />
            </div>
            <div className="set">
              <div>
                <div>Traffic capture</div>
                <div className="hint">Record HTTP and MQTT to JSON lines, listed below.</div>
              </div>
              <Switch
                checked={s.capture}
                label="Traffic capture"
                disabled={!w}
                onChange={v => void save({ capture: v })}
              />
            </div>
            <div className="set">
              <div>
                <div>Upstream server</div>
                <div className="hint">Where proxy mode, and the import buttons, ask PetKit.</div>
              </div>
              <select
                className="input auto"
                aria-label="Upstream server"
                disabled={!w}
                value={preset ? preset.key : '__custom'}
                onChange={e =>
                  e.target.value !== '__custom' && void save({ proxy_upstream: e.target.value })
                }
              >
                {info.upstreams.map(u => (
                  <option key={u.key} value={u.key}>
                    {u.key} · {u.url}
                  </option>
                ))}
                <option value="__custom">custom…</option>
              </select>
            </div>
            {!preset && (
              <TextSetting
                label="Custom upstream"
                value={s.proxy_upstream}
                placeholder="https://api-eu.petkt.com/6/"
                hint="A full URL."
                disabled={!w}
                onSave={v => save({ proxy_upstream: v })}
              />
            )}
            <TextSetting
              label="DNS for upstream lookups"
              value={s.proxy_dns}
              placeholder="system resolver"
              hint="An IPv4 address. Only needed when your network points PetKit’s names at this server."
              disabled={!w}
              onSave={v => save({ proxy_dns: v })}
            />
            <TextSetting
              label="Forward only"
              value={s.proxy_only}
              placeholder="every endpoint"
              hint="Comma-separated endpoint names, for bisecting a reply that upsets a device. Empty forwards everything."
              disabled={!w}
              onSave={v => save({ proxy_only: v })}
            />
          </div>
        </section>
        <section className="panel" aria-label="Guards">
          <div className="panel-head">
            <h2>Guards</h2>
            <span className="t3">
              {s.proxy_mode
                ? 'removed from the cloud’s replies'
                : 'inactive until proxy mode is on'}
            </span>
          </div>
          <div className="rows">
            {GUARDS.map(([k, label, hint]) => (
              <div key={k} className="set">
                <div>
                  <div>{label}</div>
                  <div className="hint">{hint}</div>
                </div>
                <Switch
                  checked={!!s[k]}
                  label={label}
                  disabled={!w}
                  onChange={v => void save({ [k]: v })}
                />
              </div>
            ))}
          </div>
        </section>
      </div>
      <div className="stack">
        <section className="panel" aria-label="Blocked attempts">
          <div className="panel-head">
            <h2>Blocked attempts</h2>
            <span className="t3">empty on a healthy proxied session</span>
          </div>
          {blocked === null ? (
            <div className="skeleton">Loading…</div>
          ) : blocked.length ? (
            <table className="t">
              <tbody>
                {blocked.map(b => (
                  <tr key={b.id}>
                    <td className="mono">{ago(now - b.created_at)}</td>
                    <td>
                      <span className="chip warn">{b.kind}</span>
                    </td>
                    <td className="mono t2" style={{ overflowWrap: 'anywhere' }}>
                      {b.transport} {b.endpoint}
                      {b.field_path ? ` · ${b.field_path}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="panel-body t3">Nothing blocked.</div>
          )}
          {Object.keys(info.redactions).length > 0 && (
            <div className="panel-body t3 mono" style={{ borderTop: '1px solid var(--border)' }}>
              Since start:{' '}
              {Object.entries(info.redactions)
                .map(([k, n]) => `${k} ${n}`)
                .join(' · ')}
            </div>
          )}
        </section>
        <section className="panel" aria-label="Traffic capture files">
          <div className="panel-head">
            <h2>Capture files</h2>
          </div>
          {caps === null ? (
            <div className="skeleton">Loading…</div>
          ) : caps.length ? (
            <table className="t">
              <tbody>
                {caps.map(f => (
                  <tr key={f.name}>
                    <td className="mono" style={{ overflowWrap: 'anywhere' }}>
                      {f.name}
                    </td>
                    <td className="t3 mono">
                      {bytes(f.size)} · {f.lines} lines
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <a
                        className="btn ghost icon"
                        href={adminApi.captureDownload(f.name)}
                        aria-label={`Download ${f.name}`}
                      >
                        <Icon name="download" size={13} />
                      </a>
                      <button
                        type="button"
                        className="btn ghost icon"
                        aria-label={`Delete ${f.name}`}
                        onClick={() => setDelCap(f.name)}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="panel-body t3">No captures. Turn on traffic capture to start one.</div>
          )}
        </section>
      </div>
      <ConfirmDialog
        open={confirmProxy !== null}
        setOpen={o => !o && setConfirmProxy(null)}
        title={confirmProxy ? 'Turn proxy mode on?' : 'Turn proxy mode off?'}
        go={confirmProxy ? 'Turn on' : 'Turn off'}
        danger={!!confirmProxy}
        onConfirm={() => save({ proxy_mode: !!confirmProxy })}
      >
        {confirmProxy
          ? 'Every device request goes to PetKit’s cloud and its reply comes back through the guards. Devices keep working if the cloud is unreachable.'
          : 'Devices get this server’s own answers again.'}
      </ConfirmDialog>
      <ConfirmDialog
        open={!!delCap}
        setOpen={o => !o && setDelCap(null)}
        title={`Delete ${delCap}?`}
        go="Delete"
        danger
        onConfirm={async () => {
          if (!delCap) return;
          await adminApi.deleteCapture(delCap);
          loadLists();
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- logs
function LiveTraffic() {
  const { devices } = useStore();
  const [evs, setEvs] = useState<HubEvent[] | null>(null);
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    if (paused) return;
    const load = () => adminApi.hubEvents().then(setEvs, () => setEvs(cur => cur ?? []));
    void load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [paused]);
  const name = (id: number | null) =>
    devices?.find(d => d.id === id)?.name.split(' ')[0] ?? id ?? '—';
  const shown = (evs ?? [])
    .filter(
      e =>
        !filter ||
        `${e.kind} ${e.summary} ${name(e.device_id)}`.toLowerCase().includes(filter.toLowerCase()),
    )
    .slice()
    .reverse();
  return (
    <section className="panel" aria-label="Live traffic">
      <div className="panel-head">
        <h2>Live traffic</h2>
        <div className="row">
          <input
            className="input auto"
            style={{ width: 180 }}
            placeholder="Filter"
            aria-label="Filter live traffic"
            value={filter}
            onChange={e => setFilter(e.target.value)}
          />
          <button
            type="button"
            className="btn ghost"
            aria-pressed={paused}
            onClick={() => setPaused(p => !p)}
          >
            {paused ? 'Resume' : 'Pause'}
          </button>
        </div>
      </div>
      {evs === null ? (
        <div className="skeleton">Loading…</div>
      ) : (
        <div className="logv" role="log">
          {shown.map(e => (
            <div key={e.seq}>
              <span className="t3">{hms(e.ts)}</span>
              <span className="trunc">{String(name(e.device_id))}</span>
              <span className="t3">{e.kind}</span>
              <span title={e.summary}>{e.summary}</span>
            </div>
          ))}
          {!shown.length && <div className="t3">Nothing yet.</div>}
        </div>
      )}
    </section>
  );
}

function DeviceLogs() {
  const { devices } = useStore();
  const [list, setList] = useState<{ files: DeviceLogFile[]; reason: string | null } | null>(null);
  const [open, setOpen] = useState<DeviceLogFile | null>(null);
  const [q, setQ] = useState('');
  const [text, setText] = useState<{
    lines: [number, string][];
    total: number;
    matched: number;
  } | null>(null);
  useEffect(() => {
    adminApi.deviceLogs().then(setList, () => setList({ files: [], reason: null }));
  }, []);
  useEffect(() => {
    if (!open) return;
    setText(null);
    const t = setTimeout(
      () =>
        adminApi
          .deviceLog(open.rel, q)
          .then(setText, () => setText({ lines: [], total: 0, matched: 0 })),
      q ? 250 : 0,
    );
    return () => clearTimeout(t);
  }, [open, q]);
  const name = (id: number | null) => devices?.find(d => d.id === id)?.name ?? String(id ?? '—');
  return (
    <section className="panel" aria-label="Device logs">
      <div className="panel-head">
        <h2>Device logs</h2>
        <span className="t3">uploaded by devices with debug log collection on</span>
      </div>
      {list === null ? (
        <div className="skeleton">Loading…</div>
      ) : (
        <>
          {list.reason && <div className="panel-body t3">{list.reason}</div>}
          {list.files.length ? (
            <table className="t">
              <tbody>
                {list.files.map(f => (
                  <tr key={f.rel}>
                    <td>{name(f.device)}</td>
                    <td className="mono t2" style={{ overflowWrap: 'anywhere' }}>
                      {f.name}
                    </td>
                    <td className="t3 mono">
                      {bytes(f.size)} · {new Date(f.mtime * 1000).toLocaleString()}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn ghost"
                        aria-pressed={open?.rel === f.rel}
                        onClick={() => setOpen(open?.rel === f.rel ? null : f)}
                      >
                        {open?.rel === f.rel ? 'Close' : 'View'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            !list.reason && <div className="panel-body t3">No device logs yet.</div>
          )}
        </>
      )}
      {open && (
        <div style={{ borderTop: '1px solid var(--border)' }}>
          <div className="panel-body row between">
            <span className="mono t2 trunc">{open.rel}</span>
            <input
              className="input auto"
              style={{ width: 220 }}
              placeholder="Search (all words)"
              aria-label="Search this log"
              value={q}
              onChange={e => setQ(e.target.value)}
            />
          </div>
          {text === null ? (
            <div className="skeleton">Loading…</div>
          ) : (
            <>
              <div className="panel-body t3" style={{ paddingTop: 0 }}>
                {q ? `${text.matched} of ${text.total} lines match` : `${text.total} lines`}
                {text.lines.length < (q ? text.matched : text.total)
                  ? ` · first ${text.lines.length} shown`
                  : ''}
              </div>
              <pre className="code" style={{ margin: '0 14px 14px', maxHeight: 420 }}>
                {text.lines.map(([n, l]) => `${String(n).padStart(6)}  ${l}`).join('\n')}
              </pre>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function LogsTab() {
  return (
    <div className="stack">
      <LiveTraffic />
      <DeviceLogs />
    </div>
  );
}

export function SetupView({ tab, nav }: { tab: SetupTab; nav: (r: Route) => void }) {
  return (
    <div className="page">
      <header className="page-head row between wrap">
        <div>
          <h1>Setup</h1>
          <p className="t2">Server-wide settings, and the tools for when something is wrong.</p>
        </div>
      </header>
      <div className="tabs" role="tablist" aria-label="Setup sections">
        {TABS.map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => nav({ view: 'setup', tab: k })}
          >
            {l}
          </button>
        ))}
      </div>
      {tab === 'proxy' ? <ProxyTab /> : tab === 'logs' ? <LogsTab /> : <ServerTab nav={nav} />}
    </div>
  );
}
