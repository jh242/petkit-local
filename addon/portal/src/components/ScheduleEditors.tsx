// Editors for the four real schedule shapes, in their wire form
// (devices/defaults.py::schedule_targets, web/api/schedules.py). Nothing here
// invents a field: what is edited is what the server stores and serves.
//
// Units differ and that is the trap: every range and point is MINUTES since
// local midnight, a feeder meal's `t` is SECONDS. Weekdays are PetKit's,
// Sunday = 1; the UI is Monday-first and converts only at the boundary.
import { useMemo, useState } from 'react';
import type { ScheduleTarget } from '../api';
import { Icon, pad } from '../util';
import { errText } from './ui';

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Monday-first index (0..6) to PetKit's weekday (Sunday = 1). */
export const wireDay = (i: number) => ((i + 1) % 7) + 1;
/** PetKit's weekday (Sunday = 1) to a Monday-first index. */
export const uiDay = (w: number) => (w + 5) % 7;
export const todayIdx = () => (new Date().getDay() + 6) % 7;

export const parseDays = (s: unknown) =>
  new Set(
    String(s ?? '')
      .split(',')
      .map(x => Number(x.trim()))
      .filter(n => n >= 1 && n <= 7),
  );
export const joinDays = (set: Set<number>) => [...set].sort((a, b) => a - b).join(',');

export function daysLabel(set: Set<number>) {
  if (set.size === 7) return 'Every day';
  if (set.size === 0) return 'No days';
  const ui = [...set].map(uiDay).sort((a, b) => a - b);
  if (ui.join() === '0,1,2,3,4') return 'Weekdays';
  if (ui.join() === '5,6') return 'Weekends';
  return ui.map(i => DAY_NAMES[i]).join(' ');
}

export const minToHm = (m: number) =>
  m >= 1440 ? '24:00' : `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const hmToMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0;
};
export const secToHm = (t: number) =>
  `${pad(Math.floor(t / 3600))}:${pad(Math.floor((t % 3600) / 60))}`;

// ---------------------------------------------------------------- wire types
export type Range = [number, number];
export type WeeklyGroup = { enable: number; rpt: string; time: Range[] };
export type Point = { id: number; time: number; repeats: string; type: number };
export type Meal = { id?: string; t: number; a1: number; a2: number };
export type FeedGroup = { re: string; it: Meal[] };
export type FeedValue = { schedule: FeedGroup[]; [k: string]: unknown };

export const POINT_TYPES: Record<number, string> = { 0: 'Cleaning', 1: 'Deodorizing' };

/** One line per schedule, for summaries. */
export function scheduleSummary(s: ScheduleTarget): string {
  const v = s.value as unknown;
  const ranges = (rs: Range[]) =>
    rs.length
      ? rs
          .map(([a, b]) => (a === 0 && b >= 1440 ? 'All day' : `${minToHm(a)}–${minToHm(b)}`))
          .join(', ')
      : 'Off';
  if (s.kind === 'ranges' && Array.isArray(v)) return ranges(v as Range[]);
  if (s.kind === 'weekly' && Array.isArray(v)) {
    const gs = v as WeeklyGroup[];
    if (!gs.length) return 'Off';
    return gs
      .map(
        g =>
          `${g.enable ? '' : 'Off · '}${daysLabel(parseDays(g.rpt))}, ${ranges(g.time ?? []).toLowerCase()}`,
      )
      .join(' · ');
  }
  if (s.kind === 'points' && Array.isArray(v)) {
    const ps = v as Point[];
    if (!ps.length) return 'None';
    return ps
      .slice()
      .sort((a, b) => a.time - b.time)
      .map(p => {
        const days = parseDays(p.repeats);
        const kind = (POINT_TYPES[p.type] ?? `type ${p.type}`).toLowerCase();
        return `${minToHm(p.time)} ${kind}${days.size === 7 ? '' : ` (${daysLabel(days)})`}`;
      })
      .join(', ');
  }
  if (s.kind === 'feed') {
    const gs = (v as FeedValue)?.schedule ?? [];
    const meals = gs.reduce((n, g) => n + (g.it?.length ?? 0), 0);
    if (!meals) return 'No meals';
    return gs
      .filter(g => g.it?.length)
      .map(
        g =>
          `${daysLabel(parseDays(g.re))}: ${g.it
            .slice()
            .sort((a, b) => a.t - b.t)
            .map(m => `${secToHm(m.t)}×${m.a1}${s.dual ? `+${m.a2}` : ''}`)
            .join(', ')}`,
      )
      .join(' · ');
  }
  return '';
}

// ---------------------------------------------------------------- building blocks
export function DayPick({
  value,
  onChange,
  label,
}: {
  value: Set<number>;
  onChange: (s: Set<number>) => void;
  label: string;
}) {
  return (
    <div className="daypick" role="group" aria-label={label}>
      {DAY_NAMES.map((n, i) => {
        const w = wireDay(i);
        const on = value.has(w);
        return (
          <button
            key={n}
            type="button"
            aria-pressed={on}
            onClick={() => {
              const next = new Set(value);
              if (on) next.delete(w);
              else next.add(w);
              onChange(next);
            }}
          >
            {n}
          </button>
        );
      })}
    </div>
  );
}

function TimeInput({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <input
      type="time"
      className="input time mono"
      value={value}
      aria-label={label}
      required
      onChange={e => onChange(e.target.value)}
    />
  );
}

function RangeRows({
  value,
  onChange,
  label,
}: {
  value: Range[];
  onChange: (v: Range[]) => void;
  label: string;
}) {
  const set = (i: number, r: Range) => onChange(value.map((x, j) => (j === i ? r : x)));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {value.map(([a, b], i) => {
        const allDay = a === 0 && b >= 1440;
        return (
          <div className="ed-row" key={i}>
            {allDay ? (
              <span className="t2" style={{ width: 268 }}>
                All day
              </span>
            ) : (
              <>
                <TimeInput
                  value={minToHm(a)}
                  label={`${label} ${i + 1} start`}
                  onChange={v => set(i, [hmToMin(v), b])}
                />
                <span className="t3">to</span>
                <TimeInput
                  value={minToHm(b % 1440)}
                  label={`${label} ${i + 1} end`}
                  onChange={v => set(i, [a, hmToMin(v)])}
                />
              </>
            )}
            <label className="row t3" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={allDay}
                onChange={e => set(i, e.target.checked ? [0, 1440] : [8 * 60, 22 * 60])}
              />
              All day
            </label>
            {!allDay && b < a && <span className="t3">ends next day</span>}
            <button
              type="button"
              className="btn ghost icon"
              aria-label={`Remove ${label.toLowerCase()} ${i + 1}`}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        );
      })}
      <div>
        <button
          type="button"
          className="btn ghost"
          onClick={() => onChange([...value, [22 * 60, 7 * 60]])}
        >
          <Icon name="plus" size={12} />
          Add period
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the editor
type Draft = Range[] | WeeklyGroup[] | Point[] | FeedValue;

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v ?? null));

function initialDraft(s: ScheduleTarget): Draft {
  if (s.kind === 'feed') {
    const v = clone(s.value as FeedValue) ?? { schedule: [] };
    return { ...v, schedule: v.schedule ?? [] };
  }
  return (clone(s.value as Draft) ?? []) as Draft;
}

/** What makes a draft unsendable, or null. Mirrors the server's cleaners. */
function invalid(kind: ScheduleTarget['kind'], d: Draft): string | null {
  if (kind === 'weekly' && (d as WeeklyGroup[]).some(g => !parseDays(g.rpt).size))
    return 'Every period needs at least one day.';
  if (kind === 'points' && (d as Point[]).some(p => !parseDays(p.repeats).size))
    return 'Every job needs at least one day.';
  if (kind === 'feed') {
    const gs = (d as FeedValue).schedule;
    if (gs.some(g => !parseDays(g.re).size)) return 'Every meal plan needs at least one day.';
    if (gs.some(g => g.it.some(m => m.a1 < 0 || m.a1 > 255 || m.a2 < 0 || m.a2 > 255)))
      return 'Portions must be between 0 and 255.';
    for (const g of gs) {
      const ts = g.it.map(m => m.t);
      if (new Set(ts).size !== ts.length) return 'Two meals in one plan are at the same time.';
    }
  }
  return null;
}

/** Overlapping day sets in a feeding schedule: both plans run on those days. */
function feedOverlap(gs: FeedGroup[]): string | null {
  for (let i = 0; i < gs.length; i++)
    for (let j = i + 1; j < gs.length; j++) {
      const a = parseDays(gs[i].re);
      const both = [...parseDays(gs[j].re)].filter(w => a.has(w)).map(uiDay);
      if (both.length)
        return `Plans ${i + 1} and ${j + 1} both run on ${daysLabel(new Set(both.map(wireDay)))}: the feeder serves the meals of both on those days.`;
    }
  return null;
}

export function ScheduleEditor({
  target,
  onSave,
  onCancel,
}: {
  target: ScheduleTarget;
  onSave: (value: unknown) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => initialDraft(target));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const why = invalid(target.kind, draft);
  const overlap = useMemo(
    () => (target.kind === 'feed' ? feedOverlap((draft as FeedValue).schedule) : null),
    [target.kind, draft],
  );

  let body: React.ReactNode = null;
  if (target.kind === 'ranges') {
    body = (
      <>
        <RangeRows value={draft as Range[]} onChange={v => setDraft(v)} label="Period" />
        <p className="t3">
          Applies every day. An end earlier than its start runs past midnight. No periods means the
          setting is never in effect.
        </p>
      </>
    );
  } else if (target.kind === 'weekly') {
    const gs = draft as WeeklyGroup[];
    const set = (i: number, g: WeeklyGroup) => setDraft(gs.map((x, j) => (j === i ? g : x)));
    body = (
      <>
        {gs.map((g, i) => (
          <div className="ed-group" key={i}>
            <div className="row between wrap">
              <DayPick
                value={parseDays(g.rpt)}
                label={`Days for period ${i + 1}`}
                onChange={s => set(i, { ...g, rpt: joinDays(s) })}
              />
              <div className="row">
                <label className="row t2" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={!!g.enable}
                    onChange={e => set(i, { ...g, enable: e.target.checked ? 1 : 0 })}
                  />
                  Enabled
                </label>
                <button
                  type="button"
                  className="btn ghost icon"
                  aria-label={`Remove period ${i + 1}`}
                  onClick={() => setDraft(gs.filter((_, j) => j !== i))}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
            <RangeRows
              value={g.time ?? []}
              onChange={v => set(i, { ...g, time: v })}
              label="Time"
            />
          </div>
        ))}
        <div>
          <button
            type="button"
            className="btn"
            onClick={() =>
              setDraft([...gs, { enable: 1, rpt: '1,2,3,4,5,6,7', time: [[0, 1440]] }])
            }
          >
            <Icon name="plus" size={12} />
            Add a set of days
          </button>
        </div>
      </>
    );
  } else if (target.kind === 'points') {
    const ps = draft as Point[];
    const set = (i: number, p: Point) => setDraft(ps.map((x, j) => (j === i ? p : x)));
    body = (
      <>
        {ps.length === 0 && <p className="t3">No scheduled jobs.</p>}
        {ps.map((p, i) => (
          <div className="ed-row" key={p.id}>
            <TimeInput
              value={minToHm(p.time)}
              label={`Job ${i + 1} time`}
              onChange={v => set(i, { ...p, time: Math.min(hmToMin(v), 1439) })}
            />
            <select
              className="input auto"
              value={p.type}
              aria-label={`Job ${i + 1} kind`}
              onChange={e => set(i, { ...p, type: Number(e.target.value) })}
            >
              {Object.entries(POINT_TYPES).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
              {!(p.type in POINT_TYPES) && <option value={p.type}>Type {p.type}</option>}
            </select>
            <DayPick
              value={parseDays(p.repeats)}
              label={`Days for job ${i + 1}`}
              onChange={s => set(i, { ...p, repeats: joinDays(s) })}
            />
            <button
              type="button"
              className="btn ghost icon"
              aria-label={`Remove job ${i + 1}`}
              onClick={() => setDraft(ps.filter((_, j) => j !== i))}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
        <div className="row">
          {[0, 1].map(type => (
            <button
              key={type}
              type="button"
              className="btn"
              onClick={() =>
                setDraft([
                  ...ps,
                  {
                    id: Math.max(0, ...ps.map(x => x.id)) + 1,
                    time: type ? 12 * 60 : 3 * 60,
                    repeats: '1,2,3,4,5,6,7',
                    type,
                  },
                ])
              }
            >
              <Icon name="plus" size={12} />
              Add {POINT_TYPES[type].toLowerCase()}
            </button>
          ))}
        </div>
      </>
    );
  } else if (target.kind === 'feed') {
    const fv = draft as FeedValue;
    const gs = fv.schedule;
    const setGs = (next: FeedGroup[]) => setDraft({ ...fv, schedule: next });
    const setG = (i: number, g: FeedGroup) => setGs(gs.map((x, j) => (j === i ? g : x)));
    body = (
      <>
        {gs.length === 0 && <p className="t3">No meal plans.</p>}
        {gs.map((g, i) => (
          <div className="ed-group" key={i}>
            <div className="row between wrap">
              <DayPick
                value={parseDays(g.re)}
                label={`Days for meal plan ${i + 1}`}
                onChange={s => setG(i, { ...g, re: joinDays(s) })}
              />
              <button
                type="button"
                className="btn ghost icon"
                aria-label={`Remove meal plan ${i + 1}`}
                onClick={() => setGs(gs.filter((_, j) => j !== i))}
              >
                <Icon name="trash" size={13} />
              </button>
            </div>
            {g.it.map((m, k) => {
              const setM = (nm: Meal) =>
                setG(i, { ...g, it: g.it.map((x, j) => (j === k ? nm : x)) });
              return (
                <div className="ed-row" key={k}>
                  <TimeInput
                    value={secToHm(m.t)}
                    label={`Plan ${i + 1} meal ${k + 1} time`}
                    onChange={v => {
                      const t = hmToMin(v) * 60;
                      // The id is the cloud's `n_<seconds>`; a moved meal gets
                      // a fresh one from the server rather than a stale id.
                      setM({ ...m, t, id: t === m.t ? m.id : undefined });
                    }}
                  />
                  <label className="row t3" style={{ gap: 6 }}>
                    {target.dual ? 'Hopper 1' : 'Portions'}
                    <input
                      type="number"
                      className="input num mono"
                      min={0}
                      max={255}
                      value={m.a1}
                      onChange={e => setM({ ...m, a1: Number(e.target.value) })}
                    />
                  </label>
                  {target.dual && (
                    <label className="row t3" style={{ gap: 6 }}>
                      Hopper 2
                      <input
                        type="number"
                        className="input num mono"
                        min={0}
                        max={255}
                        value={m.a2}
                        onChange={e => setM({ ...m, a2: Number(e.target.value) })}
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    className="btn ghost icon"
                    aria-label={`Remove plan ${i + 1} meal ${k + 1}`}
                    onClick={() => setG(i, { ...g, it: g.it.filter((_, j) => j !== k) })}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              );
            })}
            <div>
              <button
                type="button"
                className="btn ghost"
                onClick={() =>
                  setG(i, { ...g, it: [...g.it, { t: 8 * 3600, a1: 1, a2: target.dual ? 1 : 0 }] })
                }
              >
                <Icon name="plus" size={12} />
                Add meal
              </button>
            </div>
          </div>
        ))}
        {overlap && (
          <div className="banner" role="status">
            <Icon name="alert" />
            <span>{overlap}</span>
          </div>
        )}
        <div>
          <button
            type="button"
            className="btn"
            onClick={() => setGs([...gs, { re: '1,2,3,4,5,6,7', it: [] }])}
          >
            <Icon name="plus" size={12} />
            Add meal plan
          </button>
        </div>
      </>
    );
  }

  /** The value to send: the editor's draft, with meals sorted and ids settled. */
  const wire = (): unknown => {
    if (target.kind === 'feed') {
      const fv = draft as FeedValue;
      return {
        ...fv,
        schedule: fv.schedule.map(g => ({
          re: g.re,
          it: g.it
            .slice()
            .sort((a, b) => a.t - b.t)
            .map(m => ({
              ...(m.id ? { id: m.id } : {}),
              t: m.t,
              a1: m.a1,
              a2: target.dual ? m.a2 : 0,
            })),
        })),
      };
    }
    if (target.kind === 'points') return (draft as Point[]).slice().sort((a, b) => a.time - b.time);
    return draft;
  };

  return (
    <form
      onSubmit={async e => {
        e.preventDefault();
        if (why || busy) return;
        setBusy(true);
        setErr(null);
        try {
          await onSave(wire());
        } catch (ex) {
          setErr(errText(ex));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="dialog-body scroll">
        {body}
        {(why || err) && (
          <p className="err-text" role="alert">
            {why || err}
          </p>
        )}
      </div>
      <div className="dialog-foot">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!!why || busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- day map
type Mark = { kind: 'bar' | 'tick'; from: number; to?: number; off?: boolean; label?: string };

/** What a schedule does on one weekday (Monday-first index), in minutes. */
export function marksFor(s: ScheduleTarget, dayIdx: number): Mark[] {
  const w = wireDay(dayIdx);
  const bars = (rs: Range[], off = false): Mark[] =>
    rs.flatMap(([a, b]) =>
      b >= a
        ? [{ kind: 'bar' as const, from: a, to: b, off }]
        : [
            { kind: 'bar' as const, from: a, to: 1440, off },
            { kind: 'bar' as const, from: 0, to: b, off },
          ],
    );
  const v = s.value as unknown;
  if (s.kind === 'ranges' && Array.isArray(v)) return bars(v as Range[]);
  if (s.kind === 'weekly' && Array.isArray(v))
    return (v as WeeklyGroup[])
      .filter(g => parseDays(g.rpt).has(w))
      .flatMap(g => bars(g.time ?? [], !g.enable));
  if (s.kind === 'points' && Array.isArray(v))
    return (v as Point[])
      .filter(p => parseDays(p.repeats).has(w))
      .map(p => ({
        kind: 'tick' as const,
        from: p.time,
        label: `${minToHm(p.time)} ${p.type === 1 ? 'deo' : p.type === 0 ? 'clean' : ''}`,
      }));
  if (s.kind === 'feed')
    return ((v as FeedValue)?.schedule ?? [])
      .filter(g => parseDays(g.re).has(w))
      .flatMap(g =>
        g.it.map(m => ({
          kind: 'tick' as const,
          from: m.t / 60,
          label: `${secToHm(m.t)} ×${m.a1}${s.dual ? `+${m.a2}` : ''}`,
        })),
      );
  return [];
}

export function DayTrack({ marks, nowMin }: { marks: Mark[]; nowMin: number | null }) {
  return (
    <div className="dtrack">
      {marks.length === 0 && <span className="empty">nothing this day</span>}
      {marks.map((m, i) =>
        m.kind === 'bar' ? (
          <span
            key={i}
            className={`dbar${m.off ? ' off' : ''}`}
            style={{
              left: `${(m.from / 1440) * 100}%`,
              width: `${((m.to! - m.from) / 1440) * 100}%`,
            }}
          />
        ) : (
          <span key={i} className="dtick" style={{ left: `${(m.from / 1440) * 100}%` }}>
            {m.label && <b>{m.label}</b>}
          </span>
        ),
      )}
      {nowMin != null && (
        <span className="now-line" style={{ left: `${(nowMin / 1440) * 100}%` }} />
      )}
    </div>
  );
}
