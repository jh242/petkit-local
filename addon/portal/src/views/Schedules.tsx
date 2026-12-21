import { useCallback, useEffect, useState } from 'react';
import {
  adminApi,
  type AdminDevice,
  type DeferredFeed,
  type Device,
  type ScheduleTarget,
} from '../api';
import {
  DAY_NAMES,
  DayTrack,
  marksFor,
  ScheduleEditor,
  scheduleSummary,
  todayIdx,
} from '../components/ScheduleEditors';
import { ConfirmDialog, EditorDialog, errText, syncNote } from '../components/ui';
import { useStore, type Route } from '../store';
import { Icon, kindLabel, pad, shortName, useNow } from '../util';

/** Device detail from the classic route, refreshed after every save. */
function useAdminDevice(id: number) {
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
    void load();
  }, [load]);
  return [d, err, load] as const;
}

/** Saved but not yet picked up: the device's queue is the evidence. */
function useSyncMarks() {
  const [marks, setMarks] = useState<Record<string, number>>({});
  const mark = (k: string) => setMarks(m => ({ ...m, [k]: Date.now() }));
  return [marks, mark] as const;
}

function SyncDot({ on }: { on: boolean }) {
  if (!on) return null;
  return <span className="dot warn pulse" title="Syncs on the next heartbeat" />;
}

const tomorrow = () => {
  const d = new Date(Date.now() + 86400000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function OneOffFeeds({ d, dual }: { d: Device; dual: boolean }) {
  const { say } = useStore();
  const [list, setList] = useState<DeferredFeed[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [del, setDel] = useState<DeferredFeed | null>(null);
  const [form, setForm] = useState({ date: tomorrow(), time: '08:00', a1: 1, a2: 0 });
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => adminApi.deferred(d.id).then(setList, () => setList([])), [d.id]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="row between">
        <div>
          <div>One-off feeds</div>
          <div className="t3">
            Run once at a date and time, then disappear. Times are in the feeder’s own timezone.
          </div>
        </div>
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          <Icon name="plus" size={12} />
          Add
        </button>
      </div>
      {list === null ? (
        <span className="t3">Loading…</span>
      ) : list.length ? (
        <div className="rows">
          {list
            .slice()
            .sort((a, b) => a.fire_at - b.fire_at)
            .map(f => (
              <div key={f.id} className="sched-row" style={{ padding: '6px 0' }}>
                <span className="mono">
                  {new Date(f.fire_at * 1000).toLocaleString([], {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  · ×{f.a1}
                  {dual ? `+${f.a2}` : ''}
                </span>
                <button
                  type="button"
                  className="btn ghost icon"
                  aria-label="Cancel this one-off feed"
                  onClick={() => setDel(f)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
        </div>
      ) : (
        <span className="t3">None scheduled.</span>
      )}
      <EditorDialog open={adding} setOpen={setAdding} title={`One-off feed · ${shortName(d)}`}>
        <form
          onSubmit={async e => {
            e.preventDefault();
            setErr(null);
            try {
              await adminApi.addDeferred(d.id, { ...form, a2: dual ? form.a2 : 0 });
              say('ok', `One-off feed added for ${shortName(d)}`);
              setAdding(false);
              void load();
            } catch (ex) {
              setErr(errText(ex));
            }
          }}
        >
          <div className="dialog-body">
            <div className="ed-row">
              <input
                type="date"
                className="input auto mono"
                aria-label="Date"
                value={form.date}
                required
                onChange={e => setForm({ ...form, date: e.target.value })}
              />
              <input
                type="time"
                className="input time mono"
                aria-label="Time"
                value={form.time}
                required
                onChange={e => setForm({ ...form, time: e.target.value })}
              />
              <label className="row t3" style={{ gap: 6 }}>
                {dual ? 'Hopper 1' : 'Portions'}
                <input
                  type="number"
                  className="input num mono"
                  min={0}
                  max={255}
                  value={form.a1}
                  onChange={e => setForm({ ...form, a1: Number(e.target.value) })}
                />
              </label>
              {dual && (
                <label className="row t3" style={{ gap: 6 }}>
                  Hopper 2
                  <input
                    type="number"
                    className="input num mono"
                    min={0}
                    max={255}
                    value={form.a2}
                    onChange={e => setForm({ ...form, a2: Number(e.target.value) })}
                  />
                </label>
              )}
            </div>
            {err && (
              <p className="err-text" role="alert">
                {err}
              </p>
            )}
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn ghost" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button type="submit" className="btn primary">
              Add feed
            </button>
          </div>
        </form>
      </EditorDialog>
      <ConfirmDialog
        skip
        open={!!del}
        setOpen={o => !o && setDel(null)}
        title="Cancel this one-off feed?"
        go="Cancel feed"
        onConfirm={async () => {
          if (!del) return;
          await adminApi.delDeferred(d.id, del.id);
          void load();
        }}
      />
    </div>
  );
}

function DeviceSchedules({ d, day, nav }: { d: Device; day: number; nav: (r: Route) => void }) {
  const { say } = useStore();
  const [detail, err, reload] = useAdminDevice(d.id);
  const [editing, setEditing] = useState<ScheduleTarget | null>(null);
  const [marks, mark] = useSyncMarks();
  const now = useNow(60000);
  const nowD = new Date(now * 1000);
  const nowMin = day === todayIdx() ? nowD.getHours() * 60 + nowD.getMinutes() : null;
  // A mark counts while the device still has something queued.
  const syncing = (k: string) => !!marks[k] && d.pending_commands > 0;
  const list = detail?.schedules ?? [];
  const anySync = list.some(s => syncing(`${s.target}`));
  return (
    <section className="panel" aria-label={`${shortName(d)} schedules`}>
      <div className="panel-head">
        <div className="row">
          <span className={`dot ${d.online ? 'ok' : 'err'}`} />
          <h2>{shortName(d)}</h2>
          <span className="t3">{kindLabel[d.category]}</span>
        </div>
        <div className="row">
          {anySync && (
            <span className="chip warn">
              <span className="dot warn pulse" />
              Syncs on next heartbeat
            </span>
          )}
          <button
            type="button"
            className="btn ghost"
            onClick={() => nav({ view: 'device', id: d.id, tab: 'overview' })}
          >
            Device
            <Icon name="right" size={12} />
          </button>
        </div>
      </div>
      {err ? (
        <div className="panel-body err-text">{err}</div>
      ) : !detail ? (
        <div className="skeleton">Loading…</div>
      ) : list.length === 0 ? (
        <div className="panel-body t3">This device has no schedules the server can serve.</div>
      ) : (
        <>
          <div className="panel-body daymap">
            {list.map(s => (
              <div key={s.target} style={{ display: 'contents' }}>
                <span className="lbl trunc">{s.name}</span>
                <DayTrack marks={marksFor(s, day)} nowMin={nowMin} />
              </div>
            ))}
            <div className="axis">
              {['00', '06', '12', '18', '24'].map((h, i) => (
                <span key={h} style={{ left: `${i * 25}%` }}>
                  {h}
                </span>
              ))}
            </div>
          </div>
          <div className="rows" style={{ borderTop: '1px solid var(--border)' }}>
            {list.map(s => (
              <div key={s.target} className="sched-row">
                <div style={{ minWidth: 0 }}>
                  <div className="row">
                    <span className="trunc">{s.name}</span>
                    <SyncDot on={syncing(s.target)} />
                  </div>
                  <div className="t3 mono sched-sum">{scheduleSummary(s)}</div>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-haspopup="dialog"
                  onClick={() => setEditing(s)}
                >
                  <Icon name="edit" size={12} />
                  Edit
                </button>
              </div>
            ))}
          </div>
          {d.is_feeder && (
            <div style={{ borderTop: '1px solid var(--border)' }}>
              <OneOffFeeds d={d} dual={!!list.find(s => s.kind === 'feed')?.dual} />
            </div>
          )}
        </>
      )}
      <EditorDialog
        open={!!editing}
        setOpen={o => !o && setEditing(null)}
        title={editing ? `${editing.name} · ${shortName(d)}` : ''}
        sub="Saved on this server first, then served to the device: at once over MQTT, otherwise on its next heartbeat."
      >
        {editing && (
          <ScheduleEditor
            key={editing.target}
            target={editing}
            onCancel={() => setEditing(null)}
            onSave={async value => {
              const r = await adminApi.saveSchedule(d.id, editing.target, value);
              if (r.delivered !== 'mqtt') mark(editing.target);
              say('ok', `${editing.name}: ${syncNote(r.delivered)}`);
              setEditing(null);
              void reload();
            }}
          />
        )}
      </EditorDialog>
    </section>
  );
}

export function SchedulesView({ nav }: { nav: (r: Route) => void }) {
  const { devices } = useStore();
  const [day, setDay] = useState(todayIdx);
  const today = todayIdx();
  if (!devices) return <div className="page skeleton">Loading…</div>;
  return (
    <div className="page">
      <header className="page-head row between wrap">
        <div>
          <h1>Schedules</h1>
          <p className="t2">
            What each device does on its own. Saved here first, then served to the device: at once
            over MQTT, on its next heartbeat otherwise.
          </p>
        </div>
        <div className="seg" role="group" aria-label="Day shown">
          {DAY_NAMES.map((n, i) => (
            <button key={n} type="button" aria-pressed={day === i} onClick={() => setDay(i)}>
              {n}
              {i === today ? ' · today' : ''}
            </button>
          ))}
        </div>
      </header>
      <div className="stack">
        {devices.map(d => (
          <DeviceSchedules key={d.id} d={d} day={day} nav={nav} />
        ))}
      </div>
    </div>
  );
}
