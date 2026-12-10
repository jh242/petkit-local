import { Dialog } from '@base-ui/react/dialog';
import { useMemo, useState } from 'react';
import { mediaUrl, type Device, type PetEvent } from '../api';
import { useStore } from '../store';
import {
  camAspect,
  clipOf,
  eventMeta,
  eventTitle,
  hm,
  Icon,
  mss,
  shortName,
  useNow,
} from '../util';

const dayKey = (ts: number) => new Date(ts * 1000).toDateString();
const minuteOfDay = (ts: number) => {
  const d = new Date(ts * 1000);
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
};

/**
 * ONE 24-hour track for every device (Jack's call: unified, not a lane per
 * device). Markers closer than ~26 minutes collapse into one counted marker,
 * so nothing ever overlaps; filtered-out events stay on the track, dimmed.
 */
export function Scrubber({
  events,
  isShown,
  devices,
  today,
}: {
  events: PetEvent[];
  isShown: (e: PetEvent) => boolean;
  devices: Device[];
  today: boolean;
}) {
  const { clip, setClip } = useStore();
  const now = useNow(30000);
  const byId = useMemo(() => new Map(devices.map(d => [d.id, d])), [devices]);
  const marks = useMemo(() => {
    const pts = events
      .filter(e => clipOf(e) || e.media?.snapshot_url)
      .map(e => ({ e, pos: (minuteOfDay(e.display_ts) / 1440) * 100 }))
      .sort((a, b) => a.pos - b.pos);
    const groups: { items: typeof pts }[] = [];
    for (const m of pts) {
      const g = groups[groups.length - 1];
      if (g && m.pos - g.items[g.items.length - 1].pos < 1.8) g.items.push(m);
      else groups.push({ items: [m] });
    }
    return groups;
  }, [events]);
  const nowPct = Math.min(100, (minuteOfDay(now) / 1440) * 100);

  return (
    <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div className="lane unified">
        <div className="track" role="group" aria-label="Events over the day, all devices">
          {marks.map(g => {
            const pos = g.items.reduce((a, m) => a + m.pos, 0) / g.items.length;
            const last = g.items[g.items.length - 1].e;
            const shown = g.items.filter(m => isShown(m.e));
            const target = (shown[shown.length - 1] ?? g.items[g.items.length - 1]).e;
            const name = (e: PetEvent) =>
              byId.get(e.device_id) ? shortName(byId.get(e.device_id)!) : e.device_name;
            const label =
              g.items.length > 1
                ? `${g.items.length} events, ${hm(g.items[0].e.display_ts)} to ${hm(last.display_ts)}: ${[...new Set(g.items.map(m => name(m.e)))].join(', ')}`
                : `${hm(last.display_ts)} ${name(last)} · ${eventTitle(last)}${last.pet_name ? ', ' + last.pet_name : ''}`;
            const on = !!clip && g.items.some(m => m.e.id === clip.id);
            return (
              <button
                key={String(g.items[0].e.id)}
                type="button"
                className={`mark ${g.items.length > 1 ? 'multi' : ''} ${shown.length ? '' : 'dim'}`}
                style={{ left: `${pos.toFixed(2)}%` }}
                aria-pressed={on}
                aria-label={label}
                title={label}
                onClick={() => setClip(on ? null : { id: target.id })}
              >
                <i>{g.items.length > 1 ? g.items.length : ''}</i>
              </button>
            );
          })}
          {today && (
            <span
              className="now-line"
              style={{ left: `${nowPct.toFixed(2)}%` }}
              aria-hidden="true"
            />
          )}
        </div>
      </div>
      <div className="axis unified" aria-hidden="true">
        {['00:00', '06:00', '12:00', '18:00', '24:00'].map((t, i) => (
          <span key={t} style={{ left: `${i * 25}%` }}>
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

function Player({ e, device }: { e: PetEvent; device?: Device }) {
  const { setClip } = useStore();
  const [waste, setWaste] = useState<number | null>(null);
  const src = clipOf(e);
  const poster = e.media?.snapshot_url ? mediaUrl(e.media.snapshot_url) : undefined;
  const photos = e.media?.waste ?? [];
  return (
    <div className="player">
      <div className="well" style={{ borderRadius: 'var(--r)' }}>
        <div className={`feed ${device ? camAspect(device) : 'a169'}`}>
          {src ? (
            <video
              src={mediaUrl(src)}
              poster={poster}
              controls
              autoPlay
              muted
              playsInline
              preload="metadata"
            />
          ) : poster ? (
            <img src={poster} alt="Event snapshot" />
          ) : (
            <div className="empty">
              {e.media?.video_pending
                ? 'The recording is still being assembled.'
                : 'No video for this event.'}
            </div>
          )}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
        <span className="t2">
          {eventTitle(e)}
          {e.pet_name ? ` · ${e.pet_name}` : ''} · <span className="mono">{hm(e.display_ts)}</span>
        </span>
        <div className="row between wrap">
          <span className="t3">{src ? 'Local MP4 · seeks with HTTP Range' : ' '}</span>
          <span className="row">
            {photos.length > 0 && (
              <button type="button" className="btn" onClick={() => setWaste(0)}>
                <Icon name="image" size={12} />
                Waste photos ({photos.length})
              </button>
            )}
            <button type="button" className="btn ghost" onClick={() => setClip(null)}>
              Close
            </button>
          </span>
        </div>
      </div>
      <Dialog.Root open={waste !== null} onOpenChange={o => !o && setWaste(null)}>
        <Dialog.Portal>
          <Dialog.Backdrop className="backdrop" />
          <Dialog.Popup className="dialog-pos">
            <div className="dialog glass wide">
              {waste !== null && (
                <>
                  <div className="panel-head" style={{ borderColor: 'var(--glass-border)' }}>
                    <Dialog.Title render={<h3 />}>
                      Waste photo {waste + 1} of {photos.length} ·{' '}
                      <span className="mono">{hm(e.display_ts)}</span>
                      {e.pet_name ? ` · ${e.pet_name}` : ''}
                    </Dialog.Title>
                    <Dialog.Close className="btn ghost icon" aria-label="Close">
                      <Icon name="x" />
                    </Dialog.Close>
                  </div>
                  <div className="dialog-body">
                    <div
                      className="well sq lightbox"
                      style={{ borderRadius: 'var(--r)', maxHeight: 420 }}
                    >
                      <img src={mediaUrl(photos[waste])} alt={`Waste photo ${waste + 1}`} />
                    </div>
                  </div>
                  <div className="dialog-foot" style={{ justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className="btn"
                      disabled={waste === 0}
                      onClick={() => setWaste(waste - 1)}
                    >
                      <Icon name="left" size={12} />
                      Previous
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={waste >= photos.length - 1}
                      onClick={() => setWaste(waste + 1)}
                    >
                      Next
                      <Icon name="right" size={12} />
                    </button>
                  </div>
                </>
              )}
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export function EventRows({
  events,
  devices,
  empty,
  showDevice = true,
}: {
  events: PetEvent[];
  devices: Device[];
  empty: string;
  showDevice?: boolean;
}) {
  const { clip, setClip, unitDisplay } = useStore();
  const byId = new Map(devices.map(d => [d.id, d]));
  if (!events.length) return <div className="panel-body t3">{empty}</div>;
  return (
    <div className="rows">
      {events.map((e, i) => {
        const d = byId.get(e.device_id);
        // A list spanning midnight says where the day changes.
        const newDay = i > 0 && dayKey(events[i - 1].display_ts) !== dayKey(e.display_ts);
        const divider = newDay ? (
          <div className="day-div t3">
            {new Date(e.display_ts * 1000).toLocaleDateString(undefined, {
              weekday: 'long',
              month: 'short',
              day: 'numeric',
            })}
          </div>
        ) : null;
        const open = clip?.id === e.id;
        const meta = eventMeta(e, unitDisplay);
        const cells = (
          <>
            <span className="mono t2">{hm(e.display_ts)}</span>
            <span className="t2 trunc">{showDevice ? (d ? shortName(d) : e.device_name) : ''}</span>
            <span className="trunc">
              {eventTitle(e)}
              {e.pet_name && <span className="t2"> · {e.pet_name}</span>}
            </span>
            <span className="mono t3 trunc">
              {e.duration_sec ? mss(e.duration_sec) : ''}
              {e.duration_sec && meta ? ' · ' : ''}
              {meta}
            </span>
          </>
        );
        const playable = !!(clipOf(e) || e.media);
        if (!playable)
          return (
            <div key={String(e.id)}>
              {divider}
              <div className="ev static">{cells}</div>
            </div>
          );
        return (
          <div key={String(e.id)} id={`ev-${e.id}`}>
            {divider}
            <button
              type="button"
              className="ev"
              aria-expanded={open}
              onClick={() => setClip(open ? null : { id: e.id })}
            >
              {cells}
            </button>
            {open && <Player e={e} device={d} />}
          </div>
        );
      })}
    </div>
  );
}

export const onDay = (events: PetEvent[], daysAgo: number) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const key = d.toDateString();
  return events.filter(e => dayKey(e.display_ts) === key);
};
