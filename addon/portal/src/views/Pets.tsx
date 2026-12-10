import { useCallback, useEffect, useState } from 'react';
import { api, type PetSummary } from '../api';
import { useStore } from '../store';
import { ago, dur, Icon, useNow } from '../util';
import { PetsAdmin } from './PetsAdmin';
import { fmtQty, toDisplay, type UnitDisplay } from '../units';

/** Daily mean weight, in the display unit, from the litter visits that weighed the pet. */
function useWeightSeries(petId: number, days: number, u: UnitDisplay) {
  const [pts, setPts] = useState<number[] | null>(null);
  useEffect(() => {
    let live = true;
    setPts(null);
    api
      .events({ days, pet: petId, limit: 200 })
      .then(evs => {
        const byDay = new Map<string, number[]>();
        for (const e of evs) {
          if (!e.weight || e.weight <= 0) continue;
          const k = new Date(e.display_ts * 1000).toDateString();
          byDay.set(k, [...(byDay.get(k) ?? []), toDisplay('pet_weight', e.weight, u)]);
        }
        const series = [...byDay.entries()]
          .map(([k, ws]) => ({
            t: new Date(k).getTime(),
            w: ws.reduce((a, b) => a + b, 0) / ws.length,
          }))
          .sort((a, b) => a.t - b.t)
          .map(p => +p.w.toFixed(2));
        if (live) setPts(series);
      })
      .catch(() => live && setPts([]));
    return () => {
      live = false;
    };
  }, [petId, days, u]);
  return pts;
}

function Sparkline({ pts, unit }: { pts: number[]; unit: string }) {
  if (pts.length < 2)
    return (
      <p className="t3">
        {pts.length
          ? 'One weighed day so far; the trend appears after a second.'
          : 'No weighed litter visits in this window.'}
      </p>
    );
  const min = Math.min(...pts) - 0.03,
    max = Math.max(...pts) + 0.03,
    w = 320,
    h = 48;
  const xy = pts.map((v, i) => [
    4 + (i / (pts.length - 1)) * (w - 8),
    h - 6 - ((v - min) / (max - min)) * (h - 12),
  ]);
  const [lx, ly] = xy[xy.length - 1];
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      style={{ width: '100%', height: 48, overflow: 'visible' }}
      role="img"
      aria-label={`Weight trend over ${pts.length} weighed days, from ${pts[0]} to ${pts[pts.length - 1]} ${unit}`}
    >
      <polyline
        points={xy.map(p => p.map(n => n.toFixed(1)).join(',')).join(' ')}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={lx.toFixed(1)} cy={ly.toFixed(1)} r={2.5} fill="currentColor" />
    </svg>
  );
}

function PetCard({ s, days, faces }: { s: PetSummary; days: number; faces: number }) {
  const now = useNow(30000);
  const { unitDisplay: u } = useStore();
  const pts = useWeightSeries(s.pet_id, days, u);
  const ws = s.weight_stats;
  const kg = (g: number | undefined) => (g ? fmtQty('pet_weight', g, u) : '—');
  return (
    <section className="panel" aria-label={s.name}>
      <div className="panel-head">
        <h2>{s.name}</h2>
        <span className="t3">
          {s.last_seen_ts ? `seen ${ago(now - s.last_seen_ts)}` : 'not seen in this window'}
        </span>
      </div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="stat4">
          {(
            [
              ['Latest', ws?.latest],
              ['Min', ws?.min],
              ['Avg', ws?.avg],
              ['Max', ws?.max],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <span>{k} weight</span>
              <b className="mono" style={{ fontWeight: 500 }}>
                {kg(v)}
              </b>
            </div>
          ))}
        </div>
        <div className="t2">
          {pts === null ? (
            <p className="t3">Loading trend…</p>
          ) : (
            <Sparkline pts={pts} unit={u.pet_weight} />
          )}
        </div>
        <div className="stat3">
          {(
            [
              ['Litter visits', s.toilet_visits],
              ['Meals', s.eating_events],
              ['Drinks', s.drinking_events],
            ] as const
          ).map(([k, n]) => (
            <div key={k}>
              <b className="mono" style={{ fontWeight: 500, fontSize: 14 }}>
                {n}
              </b>
              <span>
                {k} · {days}d
              </span>
            </div>
          ))}
        </div>
        <div className="row between wrap t3">
          <span>
            {s.avg_toilet_duration_sec != null
              ? `Average visit ${dur(Math.round(s.avg_toilet_duration_sec))}`
              : 'No timed visits'}
          </span>
          <span>
            {faces} reference photo{faces === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    </section>
  );
}

export function PetsView() {
  const { pets, refreshPets } = useStore();
  const [days, setDays] = useState(7);
  const [rev, setRev] = useState(0);
  const changed = useCallback(() => {
    refreshPets();
    setRev(r => r + 1);
  }, [refreshPets]);
  const [summary, setSummary] = useState<PetSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSummary(null);
    api.petsSummary(days).then(
      s => live && (setSummary(s), setErr(null)),
      e => live && setErr(String(e.message ?? e)),
    );
    return () => {
      live = false;
    };
  }, [days, rev]);
  const faces = new Map(pets.map(p => [p.id, p.face_count]));
  return (
    <div className="page">
      <header className="page-head row between wrap">
        <div>
          <h1>Pets</h1>
          <p className="t2">
            Health over the last {days} days · recognition runs on the device, reference photos stay
            on this server.
          </p>
        </div>
        <div className="row wrap">
          <div className="seg" role="group" aria-label="Time window">
            {[7, 14, 30].map(n => (
              <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)}>
                {n}d
              </button>
            ))}
          </div>
        </div>
      </header>
      {err ? (
        <div className="banner err">
          <Icon name="alert" />
          <span>{err}</span>
        </div>
      ) : summary === null ? (
        <div className="panel skeleton">Loading…</div>
      ) : summary.length ? (
        <div className="pet-grid">
          {summary.map(s => (
            <PetCard key={s.pet_id} s={s} days={days} faces={faces.get(s.pet_id) ?? 0} />
          ))}
        </div>
      ) : (
        <div className="panel panel-body t2">
          No pets yet. Add them below, or import them from your PetKit account.
        </div>
      )}
      <h2 className="section-title">Manage</h2>
      <PetsAdmin onChanged={changed} />
    </div>
  );
}
