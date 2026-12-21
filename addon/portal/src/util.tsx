import { useEffect, useState } from 'react';
import type { Device, PetEvent } from './api';
import { fmtQty, UNIT_PRESETS, type UnitDisplay } from './units';

export const pad = (n: number) => String(n).padStart(2, '0');
/** Seconds-since-epoch (what the API speaks) to a local `HH:MM`. */
export const hm = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const hms = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
export const mss = (s: number) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
export const ago = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${pad(Math.round((s % 3600) / 60))}m ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
export const dur = (s: number) =>
  s >= 3600
    ? `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`
    : s >= 60
      ? `${Math.floor(s / 60)}m ${pad(s % 60)}s`
      : `${s}s`;
export const nowSec = () => Date.now() / 1000;

/** Re-render once a second, for clocks and "N ago" labels. */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(nowSec);
  useEffect(() => {
    const t = setInterval(() => setNow(nowSec()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** "PuroBot Max Pro 2" -> "PuroBot". */
export const shortName = (d: Pick<Device, 'name' | 'type'>) => (d.name || d.type).split(' ')[0];

/** Feeds are contained, never cropped (§3.2): the T5 is square, the rest 16:9. */
export const camAspect = (d: Device) => (d.type.toLowerCase() === 't5' ? 'a11' : 'a169');
export const camRes = (d: Device) => (d.type.toLowerCase() === 't5' ? '1056×1056' : '1280×720');

export const kindLabel: Record<Device['category'], string> = {
  litter: 'Litter box',
  feeder: 'Feeder',
  fountain: 'Fountain',
  purifier: 'Purifier',
  other: 'Device',
};

export function eventTitle(e: PetEvent) {
  if (e.kind === 'visit') return 'Litter visit';
  return e.label || e.event_kind || 'Event';
}

export function eventMeta(e: PetEvent, u: UnitDisplay = UNIT_PRESETS.metric) {
  const bits: string[] = [];
  if (e.weight != null && e.weight > 0) bits.push(fmtQty('pet_weight', e.weight, u));
  const w = e.media?.waste.length ?? 0;
  if (w) bits.push(`${w} waste photo${w === 1 ? '' : 's'}`);
  if (e.media?.video_pending && !e.media.highlight_url) bits.push('video processing');
  return bits.join(' · ');
}

export const clipOf = (e: PetEvent) => e.media?.highlight_url || e.media?.playback_url || null;

// Monochrome 1.5px-stroke icons (§1), the prototype's set.
const PATHS: Record<string, string> = {
  video:
    '<path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  heart:
    '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  mute: '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/>',
  sound:
    '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
  play: '<path d="M6 4 20 12 6 20Z"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v5"/>',
  expand: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>',
  shrink: '<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/><path d="m3 21 7-7"/>',
  out: '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  alert:
    '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>',
  gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  upload:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  exit: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
};

export function Icon({ name, size = 14 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: PATHS[name] || '' }}
    />
  );
}
