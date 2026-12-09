import { useLayoutEffect, useRef, useState } from 'react';
import type { Device, PetEvent } from '../api';
import { EventRows, onDay, Scrubber } from '../components/Activity';
import { CameraTile } from '../components/CameraTile';
import { camState, useStore } from '../store';
import { clipOf, Icon, shortName } from '../util';

/**
 * Largest tile that still shows EVERY camera on the first screen. For each
 * possible column count the tile is limited either by width or by the height
 * left per row; keep the count that gives the widest tile, leaving a slice of
 * Activity peeking below. Under 260px the grid scrolls instead of shrinking.
 */
function useFitCams(grid: React.RefObject<HTMLDivElement | null>, focused: boolean, n: number) {
  useLayoutEffect(() => {
    const el = grid.current;
    const main = document.getElementById('main');
    if (!el || !main) return;
    const fit = () => {
      const GAP = 12,
        PEEK = 64,
        MIN = 260;
      const W = el.clientWidth;
      const top =
        el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      const H = Math.max(240, main.clientHeight - top - PEEK);
      const foot = ((el.querySelector('.cam-foot') as HTMLElement | null)?.offsetHeight ?? 46) + 2;
      if (focused) {
        el.style.setProperty('--focus-h', `${Math.max(220, H - foot)}px`);
        const side = el.querySelector('.side') as HTMLElement | null;
        if (side) side.style.maxHeight = `${H}px`;
        return;
      }
      const count = el.children.length;
      let best = 0;
      for (let cols = 1; cols <= count; cols++) {
        const rows = Math.ceil(count / cols);
        const byW = (W - GAP * (cols - 1)) / cols;
        const byH = ((H - GAP * (rows - 1)) / rows - foot) * (16 / 9);
        best = Math.max(best, Math.min(byW, byH));
      }
      if (best < MIN) {
        const cols = Math.max(1, Math.floor((W + GAP) / (MIN + GAP)));
        best = (W - GAP * (cols - 1)) / cols;
      }
      el.style.setProperty('--tile-w', `${Math.floor(best)}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(main);
    return () => ro.disconnect();
  }, [grid, focused, n]);
}

export function openLatestClip(
  events: PetEvent[] | null,
  d: Device,
  setClip: (c: { id: PetEvent['id'] }) => void,
  say: (k: 'info', m: string) => void,
) {
  const e = (events ?? []).find(x => x.device_id === d.id && clipOf(x));
  if (!e) return say('info', `No clips recorded for ${shortName(d)} in the last two days.`);
  setClip({ id: e.id });
  window.setTimeout(
    () =>
      document
        .getElementById(`ev-${e.id}`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
    50,
  );
}

export function CamerasView() {
  const { devices, events, cams, pets, setClip, say } = useStore();
  const [focus, setFocus] = useState<number | null>(null);
  const [day, setDay] = useState<0 | 1>(0);
  const [filterDev, setFilterDev] = useState<number | 'all'>('all');
  const [filterPet, setFilterPet] = useState<number | 'all'>('all');
  const grid = useRef<HTMLDivElement>(null);
  const all = devices ?? [];
  const cameras = all.filter(d => d.is_camera);
  const focused = focus != null && cameras.some(d => d.id === focus) ? focus : null;
  useFitCams(grid, focused != null, cameras.length);

  const live = cameras.filter(d => ['live', 'connecting'].includes(camState(d, cams[d.id]))).length;
  const dayEvents = onDay(events ?? [], day);
  const isShown = (e: PetEvent) =>
    (filterDev === 'all' || e.device_id === filterDev) &&
    (filterPet === 'all' || e.pet_id === filterPet);
  const latest = (d: Device) => () => {
    setFilterDev('all');
    setFilterPet('all');
    setDay(0);
    openLatestClip(events, d, setClip, say);
  };
  const tile = (d: Device) => (
    <CameraTile
      key={d.id}
      device={d}
      variant="grid"
      focused={focused === d.id}
      onFocus={() => setFocus(focused === d.id ? null : d.id)}
      onLatestClip={latest(d)}
    />
  );
  const focusDev = cameras.find(d => d.id === focused);

  return (
    <div className="page cams">
      <header className="page-head row between wrap">
        <div className="row wrap" style={{ gap: 10 }}>
          <h1>Cameras</h1>
          <span className="t2">
            {live ? `${live} live` : 'No live streams'} · a live stream uses about 82% of that
            camera’s CPU, so nothing goes live until you start it.
          </span>
        </div>
        {focused != null && (
          <button type="button" className="btn" onClick={() => setFocus(null)}>
            <Icon name="shrink" size={12} />
            Back to multi-feed
          </button>
        )}
      </header>
      {devices === null ? (
        <div className="panel skeleton">Loading devices…</div>
      ) : cameras.length === 0 ? (
        <div className="panel panel-body t2">
          No cameras have reported yet. Devices appear here after their first contact with this
          server.
        </div>
      ) : (
        <div className={`cam-grid ${focused != null ? 'focused' : ''}`} ref={grid}>
          {focusDev ? (
            <>
              {tile(focusDev)}
              <div className="side">{cameras.filter(d => d.id !== focused).map(tile)}</div>
            </>
          ) : (
            cameras.map(tile)
          )}
        </div>
      )}
      <section className="panel" aria-label="Activity">
        <div className="panel-head wrap">
          <div className="row" style={{ gap: 10 }}>
            <h2>Activity</h2>
            <div className="seg" role="group" aria-label="Day">
              {(['Today', 'Yesterday'] as const).map((l, i) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={day === i}
                  onClick={() => setDay(i as 0 | 1)}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="row wrap">
            <div className="seg" role="group" aria-label="Filter by device">
              <button
                type="button"
                aria-pressed={filterDev === 'all'}
                onClick={() => setFilterDev('all')}
              >
                All
              </button>
              {all.map(d => (
                <button
                  key={d.id}
                  type="button"
                  aria-pressed={filterDev === d.id}
                  onClick={() => setFilterDev(d.id)}
                >
                  {shortName(d)}
                </button>
              ))}
            </div>
            {pets.length > 0 && (
              <div className="seg" role="group" aria-label="Filter by pet">
                <button
                  type="button"
                  aria-pressed={filterPet === 'all'}
                  onClick={() => setFilterPet('all')}
                >
                  All pets
                </button>
                {pets.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={filterPet === p.id}
                    onClick={() => setFilterPet(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <Scrubber events={dayEvents} isShown={isShown} devices={all} today={day === 0} />
        <div style={{ borderTop: '1px solid var(--border)' }}>
          {events === null ? (
            <div className="skeleton">Loading activity…</div>
          ) : (
            <EventRows
              events={dayEvents.filter(isShown)}
              devices={all}
              empty={`Nothing matches these filters ${day ? 'yesterday' : 'today'}.`}
            />
          )}
        </div>
      </section>
    </div>
  );
}
