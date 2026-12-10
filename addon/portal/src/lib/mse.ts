/**
 * A minimal live MSE player for go2rtc's WebSocket (`/live/api/ws?src=`).
 *
 * Replaces go2rtc's own `stream.html` player, whose catch-up logic sets
 * `playbackRate` to the buffered gap (up to 5x) and trims the buffer from under
 * the playhead. Under Safari's ManagedMediaSource that showed as fast-forward
 * bursts and stalls that drifted further behind live. Here playback always runs
 * at 1x and a lag past `MAX_LAG` is a single jump to the live edge.
 */

/** Seconds behind the newest buffered frame before jumping to it. */
const MAX_LAG = 1.5;
/** Seconds of already-played video kept before trimming it. */
const KEEP_BEHIND = 8;
const RECONNECT_MS = 3000;

const CANDIDATES = [
  'avc1.640029',
  'avc1.64002A',
  'avc1.640033',
  'hvc1.1.6.L153.B0',
  'mp4a.40.2',
  'mp4a.40.5',
  'flac',
  'opus',
];

type MSCtor = typeof MediaSource;

function mediaSourceCtor(): MSCtor | null {
  const w = window as unknown as { ManagedMediaSource?: MSCtor; MediaSource?: MSCtor };
  return w.ManagedMediaSource ?? w.MediaSource ?? null;
}

export const mseSupported = () => mediaSourceCtor() !== null;

/** Start streaming `src` into `video`. Returns a stop function. */
export function playLive(video: HTMLVideoElement, wsUrl: string): () => void {
  const MS = mediaSourceCtor();
  if (!MS) return () => {};
  let stopped = false;
  let ws: WebSocket | null = null;
  let retry = 0;
  let objectUrl = '';

  const connect = () => {
    if (stopped) return;
    const ms = new MS();
    const managed =
      'ManagedMediaSource' in window &&
      MS === (window as unknown as { ManagedMediaSource: MSCtor }).ManagedMediaSource;
    if (managed) {
      video.disableRemotePlayback = true;
      video.srcObject = ms as unknown as MediaProvider;
    } else {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(ms);
      video.srcObject = null;
      video.src = objectUrl;
    }

    let sb: SourceBuffer | null = null;
    const queue: ArrayBuffer[] = [];

    const pump = () => {
      if (!sb || sb.updating) return;
      const b = sb.buffered;
      if (b.length) {
        const start0 = b.start(0);
        const end = b.end(b.length - 1);
        const t = video.currentTime;
        // Jump, never speed up: a lagging or stranded playhead goes to the edge.
        if (end - t > MAX_LAG || t < b.start(b.length - 1)) {
          video.currentTime = Math.max(b.start(b.length - 1), end - 0.3);
        }
        // Trim only what has been played, and well behind the playhead.
        if (video.currentTime - start0 > KEEP_BEHIND * 2) {
          try {
            sb.remove(start0, video.currentTime - KEEP_BEHIND);
            return; // updateend calls pump again
          } catch {
            /* fall through to append */
          }
        }
      }
      const next = queue.shift();
      if (!next) return;
      try {
        sb.appendBuffer(next);
      } catch (e) {
        // QuotaExceeded: drop everything played and try again next round.
        if ((e as DOMException).name === 'QuotaExceededError' && b.length) {
          try {
            sb.remove(b.start(0), Math.max(b.start(0), video.currentTime - 1));
          } catch {
            /* ignore */
          }
          queue.unshift(next);
        }
      }
    };

    ms.addEventListener(
      'sourceopen',
      () => {
        if (stopped) return;
        const codecs = CANDIDATES.filter(c => MS.isTypeSupported(`video/mp4; codecs="${c}"`)).join(
          ',',
        );
        ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => {
          retry = 0;
          ws?.send(JSON.stringify({ type: 'mse', value: codecs }));
        };
        ws.onmessage = ev => {
          if (typeof ev.data === 'string') {
            let msg: { type?: string; value?: string } = {};
            try {
              msg = JSON.parse(ev.data);
            } catch {
              return;
            }
            if (msg.type === 'mse' && msg.value && !sb) {
              sb = ms.addSourceBuffer(msg.value);
              sb.mode = 'segments';
              sb.addEventListener('updateend', pump);
              video.play().catch(() => {});
            }
            return;
          }
          queue.push(ev.data as ArrayBuffer);
          pump();
        };
        ws.onclose = () => {
          ws = null;
          if (stopped) return;
          retry = Math.min(retry + 1, 5);
          window.setTimeout(connect, RECONNECT_MS * retry);
        };
      },
      { once: true },
    );
  };

  // Keep the edge even if no segment arrives for a while (tab was hidden).
  const tick = window.setInterval(() => {
    const b = video.buffered;
    if (!b.length || video.paused) return;
    const end = b.end(b.length - 1);
    if (end - video.currentTime > MAX_LAG || video.currentTime < b.start(b.length - 1))
      video.currentTime = Math.max(b.start(b.length - 1), end - 0.3);
  }, 1000);

  connect();
  return () => {
    stopped = true;
    clearInterval(tick);
    ws?.close();
    ws = null;
    video.removeAttribute('src');
    video.srcObject = null;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };
}
