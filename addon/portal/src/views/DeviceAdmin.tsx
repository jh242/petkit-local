// The device page's Settings and Advanced tabs: everything the Admin
// Console's device panel does that is not a daily control. Writes go to the
// classic /api/* routes, which the server only lets a signed-in session reach.
import { useCallback, useEffect, useState } from 'react';
import {
  adminApi,
  adminUrl,
  type AdminDevice,
  type AdminEntity,
  type Device,
  type Patcher,
} from '../api';
import { ConfirmDialog, errText, Switch, syncNote } from '../components/ui';
import { useStore, type Route } from '../store';
import { ago, Icon, pad, shortName, useNow } from '../util';

export function useAdminDetail(id: number, enabled: boolean, refreshKey: unknown) {
  const [d, setD] = useState<AdminDevice | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(
    () =>
      adminApi.device(id).then(
        r => (setD(r), setErr(null)),
        e => setErr(errText(e)),
      ),
    [id],
  );
  useEffect(() => {
    if (!enabled) return;
    void load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load, enabled, refreshKey]);
  return [d, err, load] as const;
}

// ---------------------------------------------------------------- settings
const CONTROL = ['switch', 'number', 'select', 'time'];

const isOn = (v: unknown) => v === 1 || v === true || v === '1' || v === 'ON';

const clock = (v: unknown) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n >= 86400 || v === null || v === '') return '';
  return `${pad(Math.floor(n / 3600))}:${pad(Math.floor((n / 60) % 60))}`;
};

function selected(e: AdminEntity) {
  const values = e.option_values?.length ? e.option_values : (e.options ?? []).map((_, i) => i);
  const i = values.findIndex(v => String(v) === String(e.value));
  return i >= 0 ? (e.options ?? [])[i] : '';
}

function EntityControl({ e, onSet }: { e: AdminEntity; onSet: (value: string) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (v: string) => {
    setBusy(true);
    try {
      await onSet(v);
      setDraft(null);
    } finally {
      setBusy(false);
    }
  };
  if (e.component === 'switch')
    return (
      <Switch
        checked={isOn(e.value)}
        label={e.name}
        disabled={busy}
        onChange={v => void run(v ? 'ON' : 'OFF')}
      />
    );
  if (e.component === 'select')
    return (
      <select
        className="input auto"
        aria-label={e.name}
        value={selected(e)}
        disabled={busy}
        onChange={ev => void run(ev.target.value)}
      >
        {!selected(e) && <option value="">—</option>}
        {(e.options ?? []).map(o => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  const isTime = e.component === 'time';
  const device = isTime ? clock(e.value) : String(e.value ?? '');
  const shown = draft ?? device;
  const out =
    !isTime &&
    draft !== null &&
    (draft === '' ||
      Number.isNaN(Number(draft)) ||
      (e.min != null && Number(draft) < e.min) ||
      (e.max != null && Number(draft) > e.max));
  return (
    <form
      className="row"
      onSubmit={ev => {
        ev.preventDefault();
        if (draft === null || out || (isTime && !draft)) return;
        void run(isTime ? `${draft}:00` : draft);
      }}
    >
      <input
        type={isTime ? 'time' : 'number'}
        className={`input ${isTime ? 'time' : 'num'} mono`}
        aria-label={`${e.name}${e.unit ? ` in ${e.unit}` : ''}`}
        value={shown}
        min={e.min ?? undefined}
        max={e.max ?? undefined}
        step={isTime ? 60 : (e.step ?? undefined)}
        onChange={ev => setDraft(ev.target.value === device ? null : ev.target.value)}
      />
      {!isTime && e.unit && <span className="t3">{e.unit}</span>}
      {draft !== null && (
        <button type="submit" className="btn" disabled={busy || out}>
          Set
        </button>
      )}
    </form>
  );
}

const CAPS: [string, string, string][] = [
  [
    'fullVideo',
    'Playback',
    'Continuous recording in ~4s chunks, plus the timelapse. The heaviest by far.',
  ],
  ['dynamicVideo', 'Clips', 'Short motion clips, the app’s “Highlight”.'],
  ['eventImage', 'Snapshots', 'One poster per event, waste photos and stool analysis.'],
  ['highLight', 'Highlights', 'No upload type observed for this yet.'],
];

export function SettingsTab({
  dev,
  detail,
  reload,
}: {
  dev: Device;
  detail: AdminDevice | null;
  reload: () => void;
}) {
  const { say, session } = useStore();
  if (!detail) return <div className="panel skeleton">Loading…</div>;
  const controls = detail.entities
    .filter(e => CONTROL.includes(e.component) && e.settable)
    .filter(e => !e.value_path.startsWith('capabilities.'))
    .sort((a, b) => (a.entity_category ? 1 : 0) - (b.entity_category ? 1 : 0));
  const setEntity = async (e: AdminEntity, value: string) => {
    try {
      const r = await adminApi.entity(dev.id, e.key, value);
      say(
        r.delivered === 'mqtt' || r.delivered === 'local' ? 'ok' : 'warn',
        `${e.name}: ${syncNote(r.delivered)}`,
      );
      reload();
    } catch (ex) {
      say('err', `${e.name}: ${errText(ex)}`);
      throw ex;
    }
  };
  const caps = detail.capInfo?.capabilities;
  return (
    <div className="cols">
      <div className="stack">
        <section className="panel" aria-label="Device settings">
          <div className="panel-head">
            <h2>Settings</h2>
            {dev.transport !== 'mqtt' && (
              <span className="t3">changes sync on the next heartbeat</span>
            )}
          </div>
          {controls.length ? (
            <div className="rows">
              {controls.map(e => (
                <div key={e.key} className="set">
                  <div style={{ minWidth: 0 }}>
                    <div className="trunc">{e.name}</div>
                    {e.component === 'number' && e.min != null && e.max != null && (
                      <div className="hint">
                        {e.min}–{e.max}
                        {e.unit ? ` ${e.unit}` : ''}
                      </div>
                    )}
                    {e.entity_category === 'config' && e.component !== 'number' && (
                      <div className="hint">Configuration</div>
                    )}
                  </div>
                  <EntityControl e={e} onSet={v => setEntity(e, v)} />
                </div>
              ))}
            </div>
          ) : (
            <div className="panel-body t3">This device has no writable settings.</div>
          )}
        </section>
      </div>
      <div className="stack">
        {caps && (
          <section className="panel" aria-label="Media uploads">
            <div className="panel-head">
              <h2>Media uploads</h2>
              <span className="t3">applies at the next storage poll</span>
            </div>
            <div className="rows">
              {CAPS.map(([k, label, hint]) => (
                <div key={k} className="set">
                  <div>
                    <div>{label}</div>
                    <div className="hint">{hint}</div>
                  </div>
                  <Switch
                    checked={!!caps[k]}
                    label={`Upload ${label}`}
                    onChange={async v => {
                      try {
                        await adminApi.capabilities(dev.id, { [k]: v });
                        reload();
                      } catch (ex) {
                        say('err', errText(ex));
                      }
                    }}
                  />
                </div>
              ))}
            </div>
          </section>
        )}
        <section className="panel" aria-label="More in the Admin Console">
          <div className="panel-head">
            <h2>Still in the Admin Console</h2>
          </div>
          <div
            className="panel-body t2"
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <span>
              {dev.is_camera && dev.is_feeder ? 'Custom sounds and two-way talk, ' : ''}Bluetooth
              accessories and adding a device over Bluetooth have not moved to the portal yet.
            </span>
            <div>
              <a className="btn" href={adminUrl(session)} target="_blank" rel="noreferrer">
                Open Admin Console
                <Icon name="out" size={12} />
              </a>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- advanced
const tzLabel = (n: number) => {
  const a = Math.abs(n);
  return `UTC${n < 0 ? '−' : '+'}${pad(Math.floor(a))}:${pad(Math.round((a % 1) * 60))}`;
};
const TZ_SOURCE: Record<string, string> = {
  override: 'set here',
  locale: 'from the zone name the device sent',
  device: 'reported by the device',
  server: 'the server’s own',
};

function Timezone({
  dev,
  detail,
  reload,
}: {
  dev: Device;
  detail: AdminDevice;
  reload: () => void;
}) {
  const { say } = useStore();
  const tz = detail.timezoneInfo;
  const [val, setVal] = useState(String(tz.override ?? tz.effective));
  useEffect(() => setVal(String(tz.override ?? tz.effective)), [tz.override, tz.effective]);
  const n = Number(val);
  const ok = val.trim() !== '' && Number.isFinite(n) && n >= -12 && n <= 14;
  const send = async (v: number | null) => {
    try {
      const r = await adminApi.timezone(dev.id, v);
      say(
        'ok',
        `Timezone ${v === null ? 'back to automatic' : tzLabel(v)}: ${syncNote(r.delivered)}`,
      );
      reload();
    } catch (ex) {
      say('err', errText(ex));
    }
  };
  return (
    <section className="panel" aria-label="Timezone">
      <div className="panel-head">
        <h2>Timezone</h2>
        <span className="t3 mono">
          {tzLabel(tz.effective)} · {TZ_SOURCE[tz.source] ?? tz.source}
        </span>
      </div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <form
          className="row wrap"
          onSubmit={e => {
            e.preventDefault();
            if (ok) void send(n);
          }}
        >
          <label className="row t3" style={{ gap: 6 }}>
            UTC offset (hours)
            <input
              type="number"
              className="input num mono"
              step={0.25}
              min={-12}
              max={14}
              value={val}
              onChange={e => setVal(e.target.value)}
            />
          </label>
          <span className="mono t3">{ok ? tzLabel(n) : 'between −12 and 14'}</span>
          <button type="submit" className="btn" disabled={!ok}>
            Set
          </button>
          {tz.override != null && (
            <button type="button" className="btn ghost" onClick={() => void send(null)}>
              Back to automatic
            </button>
          )}
        </form>
        <p className="t3">
          Stamped onto video by the device and used for its schedules. A fixed offset with no
          daylight saving: change it when the clocks change. The device reads back one decimal, so
          5.75 shows as 5.8.
          {tz.locale ? ` Zone it reported: ${tz.locale}.` : ''}
        </p>
        {tz.effective === 0 && tz.source !== 'override' && (
          <div className="banner">
            <Icon name="alert" />
            <span>
              This device is on UTC. If that is not where it is, its clips are stamped in UTC.
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

/** The patchers' descriptions run to a paragraph; the first sentence is the gist. */
const firstSentence = (s: string) => {
  const m = s.match(/^.*?[.!?](?=\s|$)/);
  return m ? m[0] : s;
};

function Patchers({ dev }: { dev: Device }) {
  const { say } = useStore();
  const [st, setSt] = useState<{
    patchers: Record<string, Patcher>;
    device_ip: string;
    supported: boolean;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<{ p: Patcher; action: 'apply' | 'remove' } | null>(null);
  const [pubkey, setPubkey] = useState('');
  const [since, setSince] = useState(0);
  const load = useCallback(
    () =>
      adminApi.patchers(dev.id).then(
        r => (setSt(r), setErr(null)),
        e => setErr(errText(e)),
      ),
    [dev.id],
  );
  useEffect(() => {
    void load();
    // Faster while a run is in progress: it waits out the device's reboots.
    const t = setInterval(load, Date.now() - since < 10 * 60000 ? 5000 : 30000);
    return () => clearInterval(t);
  }, [load, since]);
  if (err) return null;
  if (!st) return <section className="panel skeleton">Loading patchers…</section>;
  if (!st.supported) return null;
  const list = Object.values(st.patchers);
  const applied = list.filter(p => p.applied).length;
  return (
    <section className="panel" aria-label="Firmware patchers">
      <div className="panel-head">
        <h2>Firmware patchers</h2>
        <span className="t3">
          {applied}/{list.length} applied{st.device_ip ? ` · ${st.device_ip}` : ''}
        </span>
      </div>
      <table className="t">
        <tbody>
          {list.map(p => (
            <tr key={p.id}>
              <td style={{ width: '44%' }}>
                <div>{p.name}</div>
                <details className="t3">
                  <summary style={{ cursor: 'pointer' }}>{firstSentence(p.description)}</summary>
                  <p style={{ marginTop: 6 }}>{p.description}</p>
                </details>
              </td>
              <td>
                <span className={`row ${p.applied || p.greyed ? '' : 't3'}`}>
                  <span className={`dot ${p.applied || p.greyed ? 'ok' : ''}`} />
                  {p.status}
                </span>
                {p.unavailable && <div className="t3">{p.unavailable}</div>}
              </td>
              <td style={{ textAlign: 'right' }}>
                {!p.greyed && (
                  <button
                    type="button"
                    className={`btn ${p.applied ? 'ghost' : ''}`}
                    disabled={!dev.online || !st.device_ip || !!p.unavailable}
                    title={
                      !st.device_ip ? 'Waiting for a state report with the device’s IP' : undefined
                    }
                    aria-haspopup="dialog"
                    onClick={() => {
                      setPubkey(p.ssh_pubkey ?? '');
                      setAct({ p, action: p.applied ? 'remove' : 'apply' });
                    }}
                  >
                    {p.applied ? 'Remove…' : 'Apply…'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ConfirmDialog
        open={!!act}
        setOpen={o => !o && setAct(null)}
        title={
          act
            ? `${act.action === 'apply' ? 'Apply' : 'Remove'} the ${act.p.name} patcher on ${shortName(dev)}?`
            : ''
        }
        go={act?.action === 'apply' ? 'Apply patcher' : 'Remove patcher'}
        danger
        typed={shortName(dev)}
        onConfirm={async () => {
          if (!act) return;
          await adminApi.patch(
            dev.id,
            act.p.id,
            act.action,
            act.p.needs_pubkey ? pubkey : undefined,
          );
          setSince(Date.now());
          say(
            'warn',
            `${act.p.name} patcher running on ${shortName(dev)}. It takes a few minutes and reboots the device.`,
          );
          void load();
        }}
      >
        <p>
          This writes to the device’s firmware over its local network and reboots it, usually more
          than once. The device is offline until it finishes. Progress is in Setup → Logs.
        </p>
        {act?.p.needs_pubkey && act.action === 'apply' && (
          <label className="field" style={{ marginTop: 10 }}>
            SSH public key
            <textarea
              className="input"
              rows={3}
              value={pubkey}
              onChange={e => setPubkey(e.target.value)}
              placeholder="ssh-ed25519 AAAA…"
            />
          </label>
        )}
      </ConfirmDialog>
    </section>
  );
}

function RawCommand({ dev }: { dev: Device }) {
  const { say } = useStore();
  const [suffix, setSuffix] = useState('thing/service/property/set');
  const [payload, setPayload] = useState(
    '{\n  "method": "thing.service.property.set",\n  "id": "1",\n  "params": {}\n}',
  );
  const [open, setOpen] = useState(false);
  let parsed: unknown = null;
  let bad: string | null = null;
  try {
    parsed = JSON.parse(payload);
  } catch (e) {
    bad = e instanceof Error ? e.message : 'not JSON';
  }
  return (
    <details className="panel adv">
      <summary>Send a raw command</summary>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <p className="t3">
          Published verbatim. A payload without the method/id/params envelope gives the firmware
          nothing to dispatch on. Prefer Settings, which builds it.
        </p>
        <label className="field">
          Topic suffix
          <input className="input mono" value={suffix} onChange={e => setSuffix(e.target.value)} />
        </label>
        <label className="field">
          Payload (JSON)
          <textarea
            className="input"
            rows={6}
            value={payload}
            onChange={e => setPayload(e.target.value)}
          />
        </label>
        {bad && <span className="err-text">{bad}</span>}
        <div>
          <button
            type="button"
            className="btn"
            disabled={!!bad || !suffix.trim() || !dev.online}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            Send…
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={open}
        setOpen={setOpen}
        title={`Send this raw command to ${shortName(dev)}?`}
        go="Send"
        danger
        onConfirm={async () => {
          const r = await adminApi.raw(dev.id, suffix.trim(), parsed);
          say('ok', `Raw command: ${syncNote(r.delivered)}`);
        }}
      >
        <pre className="code">{suffix}</pre>
      </ConfirmDialog>
    </details>
  );
}

function DeviceActions({ dev, detail }: { dev: Device; detail: AdminDevice }) {
  const { submit } = useStore();
  const [act, setAct] = useState<AdminDevice['actions'][number] | null>(null);
  // The classic route has no cat-inside lock, so the portal applies one: on a
  // litter box with a cat inside, none of these run.
  const locked = !!dev.is_litter && !!dev.cat_inside;
  if (!detail.actions.length) return null;
  return (
    <section className="panel" aria-label="All device actions">
      <div className="panel-head">
        <h2>All device actions</h2>
        <span className="t3">maintenance and consumables</span>
      </div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {locked && (
          <div className="banner" role="status">
            <Icon name="lock" />
            <span>Cat inside. These are locked until the box reports it empty.</span>
          </div>
        )}
        <div className="row wrap">
          {detail.actions.map(a => (
            <button
              key={a.key}
              type="button"
              className={`btn ${a.destructive ? 'danger' : ''}`}
              disabled={!dev.online || locked}
              aria-haspopup="dialog"
              onClick={() => setAct(a)}
            >
              {a.name}
            </button>
          ))}
        </div>
      </div>
      <ConfirmDialog
        open={!!act}
        setOpen={o => !o && setAct(null)}
        title={act ? `${act.name} on ${shortName(dev)}?` : ''}
        go={act?.name ?? 'Send'}
        danger={act?.destructive}
        onConfirm={async () => {
          if (!act) return;
          await submit(dev, act.name, () => adminApi.action(dev.id, act.key));
        }}
      >
        {act?.destructive
          ? 'This spends a consumable or takes the device out of service, and cannot be taken back.'
          : 'Sent to the device as a command.'}
      </ConfirmDialog>
    </section>
  );
}

function StateReport({ dev, detail }: { dev: Device; detail: AdminDevice }) {
  const now = useNow();
  const rows: [string, string][] = [
    ['Device id', String(detail.id)],
    ['Type', detail.type],
    ['Serial', detail.sn || '—'],
    ['MAC', detail.mac || '—'],
    ['Firmware', detail.firmware || '—'],
    ['Transport', detail.mqtt_connected ? 'MQTT' : 'HTTP heartbeat'],
    ['Last heartbeat', detail.last_heartbeat ? ago(now - detail.last_heartbeat) : 'never'],
    ['Last MQTT packet', detail.last_mqtt ? ago(now - detail.last_mqtt) : 'never'],
    ['Broker subscriptions', detail.mqtt_subscriptions.join(', ') || 'none'],
    ['Queued commands', String(detail.queue)],
    ['HTTP / MQTT messages', `${detail.http_count} / ${detail.mqtt_count}`],
  ];
  return (
    <section className="panel" aria-label="Last state report">
      <div className="panel-head">
        <h2>Last state report</h2>
        <span className="t3 mono">
          {dev.last_state_report ? `received ${ago(now - dev.last_state_report)}` : 'none yet'}
        </span>
      </div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <pre className="code">{JSON.stringify(detail.state, null, 2)}</pre>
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
  );
}

export function AdvancedTab({
  dev,
  detail,
  reload,
  nav,
}: {
  dev: Device;
  detail: AdminDevice | null;
  reload: () => void;
  nav: (r: Route) => void;
}) {
  const { say, refreshDevices } = useStore();
  const [removing, setRemoving] = useState(false);
  if (!detail) return <div className="panel skeleton">Loading…</div>;
  return (
    <div className="cols">
      <div className="stack">
        <Timezone dev={dev} detail={detail} reload={reload} />
        <Patchers dev={dev} />
        <section className="panel" aria-label="Debug log collection">
          <div className="panel-head">
            <h2>Debug log collection</h2>
            <Switch
              checked={detail.logInfo.log_upload_enabled}
              label="Collect debug logs"
              onChange={async v => {
                try {
                  await adminApi.logUpload(dev.id, v);
                  reload();
                } catch (ex) {
                  say('err', errText(ex));
                }
              }}
            />
          </div>
          <div
            className="panel-body t2"
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <span>
              The device’s own run log, uploaded here instead of to PetKit. The device decides when
              to send one.
            </span>
            {detail.logInfo.reason && <span className="t3">{detail.logInfo.reason}</span>}
            {detail.logInfo.log_upload_enabled && (
              <div>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => nav({ view: 'setup', tab: 'logs' })}
                >
                  Open in Setup → Logs
                </button>
              </div>
            )}
          </div>
        </section>
        <DeviceActions dev={dev} detail={detail} />
        <RawCommand dev={dev} />
      </div>
      <div className="stack">
        <StateReport dev={dev} detail={detail} />
        <section className="panel danger" aria-label="Remove device">
          <div className="panel-head">
            <h2>Remove device</h2>
          </div>
          <div className="panel-body row between wrap">
            <span className="t2">
              Forgets {shortName(dev)} and its Home Assistant entities. If it is still pointed here
              it signs up again on its next request.
            </span>
            <button
              type="button"
              className="btn danger"
              aria-haspopup="dialog"
              onClick={() => setRemoving(true)}
            >
              Remove…
            </button>
          </div>
        </section>
      </div>
      <ConfirmDialog
        open={removing}
        setOpen={setRemoving}
        title={`Remove ${dev.name}?`}
        go="Remove device"
        danger
        typed={shortName(dev)}
        onConfirm={async () => {
          const r = await adminApi.removeDevice(dev.id);
          say(
            'ok',
            `Removed ${shortName(dev)}${r.orphaned_accessories.length ? `; ${r.orphaned_accessories.length} Bluetooth accessory left behind` : ''}`,
          );
          refreshDevices();
          nav({ view: 'cameras' });
        }}
      >
        Its settings and schedules on this server go with it.
      </ConfirmDialog>
    </div>
  );
}
