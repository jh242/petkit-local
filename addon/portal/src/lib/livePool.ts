/**
 * One live player per camera for the whole page, not one per tile.
 *
 * A tile appears in several views (the camera wall, a device page, focus), and
 * each mount used to open its own WebSocket and wait for a keyframe. Here the
 * `<video>` and its stream outlive the tile: a tile borrows the element by
 * moving it into its own DOM, and gives it back to an off-screen parking spot
 * when it unmounts. A synchronous move keeps the element in the document, so
 * playback carries on (the spec only pauses a media element that is still out
 * of the document at the next stable state).
 */
import { playLive } from './mse';

/** How long a parked stream stays open with nobody showing it. */
const IDLE_MS = 5 * 60 * 1000;

type Entry = { video: HTMLVideoElement; stop: () => void; idle: number };
const pool = new Map<string, Entry>();
let lot: HTMLDivElement | null = null;

function parking(): HTMLDivElement {
  if (lot && lot.isConnected) return lot;
  lot = document.createElement('div');
  lot.setAttribute('aria-hidden', 'true');
  lot.style.cssText =
    'position:fixed;left:-10000px;top:0;width:2px;height:2px;overflow:hidden;pointer-events:none';
  document.body.appendChild(lot);
  return lot;
}

/** Put the live `<video>` for `wsUrl` into `slot`, starting its stream if needed. */
export function borrowLive(wsUrl: string, slot: HTMLElement): HTMLVideoElement {
  let e = pool.get(wsUrl);
  if (!e) {
    const video = document.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.className = 'live';
    parking().appendChild(video);
    e = { video, stop: playLive(video, wsUrl), idle: 0 };
    pool.set(wsUrl, e);
  }
  clearTimeout(e.idle);
  e.idle = 0;
  slot.appendChild(e.video);
  e.video.play().catch(() => {});
  return e.video;
}

/** Give the video back from `slot` (a no-op if another tile has taken it since). */
export function returnLive(wsUrl: string, slot: HTMLElement): void {
  const e = pool.get(wsUrl);
  if (!e || e.video.parentElement !== slot) return;
  parking().appendChild(e.video);
  e.video.muted = true;
  e.video.play().catch(() => {});
  clearTimeout(e.idle);
  e.idle = window.setTimeout(() => {
    if (e.video.parentElement !== lot) return;
    e.stop();
    e.video.remove();
    pool.delete(wsUrl);
  }, IDLE_MS);
}
