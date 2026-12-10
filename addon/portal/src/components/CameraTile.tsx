import { useEffect, useRef } from 'react';
import type { Device } from '../api';
import { mediaUrl } from '../api';
import { camState, useStore } from '../store';
import { TalkButton } from './Talk';
import { ago, camAspect, camRes, hms, Icon, nowSec, shortName, useNow } from '../util';

const CONNECT_SECONDS = 6;

/** The `<video>` inside go2rtc's same-origin stream page, when we can reach it. */
function videoIn(frame: HTMLIFrameElement | null): HTMLVideoElement | null {
  try {
    return frame?.contentDocument?.querySelector('video') ?? null;
  } catch {
    return null; // cross-origin: fall back to the timer
  }
}

/**
 * One camera. Nothing goes live until asked: a live stream costs the camera
 * ~82% CPU. Every path into live passes through `connecting`, with the latest
 * snapshot kept on screen underneath for go2rtc's ~6s cooldown (§3.1).
 */
/** How far behind the newest buffered frame the live picture may drift. */
const LIVE_SLACK_SECONDS = 2;

export function CameraTile({
  device: d,
  variant,
  focused,
  onFocus,
  onLatestClip,
  talk,
}: {
  device: Device;
  variant: 'grid' | 'device';
  focused?: boolean;
  onFocus?: () => void;
  onLatestClip: () => void;
  /** The `talk` patcher is applied: offer hold-to-talk. */
  talk?: boolean;
}) {
  const { cams, setCam, snaps, say } = useStore();
  const c = cams[d.id];
  const st = camState(d, c);
  const now = useNow();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const snap = snaps[d.id];
  const liveOn = st === 'live' || st === 'connecting';
  const canLive = st !== 'offline' && st !== 'unavailable';
  const src = d.live_stream?.mse_path ? `${d.live_stream.mse_path}&mode=mse` : null;

  // connecting -> live: when the stream's video plays, or after the cooldown.
  useEffect(() => {
    if (st !== 'connecting') return;
    const t = window.setTimeout(() => setCam(d.id, { mode: 'live' }), CONNECT_SECONDS * 1000);
    const poll = window.setInterval(() => {
      const v = videoIn(frameRef.current);
      if (v && !v.paused && v.readyState >= 3) setCam(d.id, { mode: 'live' });
    }, 500);
    return () => {
      clearTimeout(t);
      clearInterval(poll);
    };
  }, [st, d.id, setCam]);

  // Keep the player at the live edge. go2rtc's MSE player trims its buffer at
  // keyframes, and in Safari (ManagedMediaSource) that leaves the playhead in a
  // removed range: playback stalls while the buffer keeps growing, and the
  // picture falls further behind the longer it runs. Measured in WebKit: stuck
  // ~20s behind within a minute; with this, within ~2s of live throughout.
  useEffect(() => {
    if (!liveOn) return;
    const t = window.setInterval(() => {
      const v = videoIn(frameRef.current);
      const b = v?.buffered;
      if (!v || !b || !b.length || v.paused) return;
      const last = b.length - 1;
      const end = b.end(last);
      if (v.currentTime < b.start(last) || end - v.currentTime > LIVE_SLACK_SECONDS)
        v.currentTime = Math.max(b.start(last), end - 0.3);
    }, 1000);
    return () => clearInterval(t);
  }, [liveOn]);

  // Always-on: the server holds the stream open, so there is no device cost to
  // watching and no cooldown to wait out. Go live by default; a Pause sticks.
  const alwaysOn = !!d.live_stream?.always_on;
  useEffect(() => {
    if (alwaysOn && canLive && d.online && (!c || c.mode === 'snapshot'))
      setCam(d.id, { mode: 'connecting', connectAt: nowSec() });
  }, [alwaysOn, canLive, d.online, c, d.id, setCam]);

  // The device went offline or lost its stream: drop back to a still.
  useEffect(() => {
    if (!canLive && c && (c.mode === 'live' || c.mode === 'connecting'))
      setCam(d.id, { mode: 'snapshot' });
  }, [canLive, c, d.id, setCam]);

  useEffect(() => {
    const v = videoIn(frameRef.current);
    if (v && c) v.muted = c.muted;
  }, [c, st]);

  const start = () => {
    if (!d.online) return say('err', `${shortName(d)} is offline. Showing its last snapshot.`);
    if (!d.live_stream?.available)
      return say(
        'err',
        `${shortName(d)} has no live stream (camera not patched). Its latest clip is available.`,
      );
    if (liveOn) return;
    setCam(d.id, { mode: 'connecting', connectAt: nowSec() });
  };
  const pause = () => {
    if (!liveOn) return;
    // Keep the last frame we showed as the paused still, when it is readable.
    let frame: string | null = null;
    const v = videoIn(frameRef.current);
    if (v && v.videoWidth) {
      try {
        const cv = document.createElement('canvas');
        cv.width = v.videoWidth;
        cv.height = v.videoHeight;
        cv.getContext('2d')?.drawImage(v, 0, 0);
        frame = cv.toDataURL('image/jpeg', 0.85);
      } catch {
        frame = null;
      }
    }
    setCam(d.id, { mode: 'paused', pausedAt: nowSec(), frame });
  };

  const snapAge = snap ? ago(now - snap.ts).toUpperCase() : 'NONE YET';
  const pill = {
    live: (
      <span className="hud glass">
        <span className="dot ok pulse" />
        LIVE MSE
      </span>
    ),
    connecting: (
      <span className="hud glass" role="status">
        <span className="dot pulse" style={{ background: 'var(--text)' }} />
        CONNECTING MSE… {Math.max(0, CONNECT_SECONDS - Math.floor(now - (c?.connectAt ?? now)))}s
      </span>
    ),
    paused: (
      <span className="hud glass">
        <span className="dot" />
        PAUSED · {hms(c?.pausedAt ?? now)}
      </span>
    ),
    snapshot: (
      <span className="hud glass">
        <span className="dot" />
        SNAPSHOT · {snapAge}
      </span>
    ),
    unavailable: (
      <span className="hud glass">
        <span className="dot" />
        NO LIVE · SNAPSHOT {snapAge}
      </span>
    ),
    offline: (
      <span className="hud glass">
        <span className="dot err" />
        OFFLINE · SEEN {d.last_seen ? ago(now - d.last_seen).toUpperCase() : 'NEVER'}
      </span>
    ),
  }[st];

  const still = st === 'paused' && c?.frame ? c.frame : snap ? mediaUrl(snap.path) : null;
  const aspect = camAspect(d);

  return (
    <section className={`cam ${focused ? 'is-focus' : ''}`} aria-label={`${shortName(d)} camera`}>
      <div className={`well ${variant === 'device' && aspect === 'a11' ? 'sq' : ''}`}>
        <div className={`feed ${aspect} ${st === 'live' ? '' : 'still'}`}>
          {still ? (
            <img className="snap" src={still} alt={`Latest snapshot from ${shortName(d)}`} />
          ) : (
            <div className="empty">No snapshot yet</div>
          )}
          {liveOn && src && (
            <iframe
              ref={frameRef}
              src={src}
              title={`${shortName(d)} live stream`}
              className={st === 'live' ? '' : 'hidden'}
              allow="autoplay"
            />
          )}
          <span className="osd">
            {st === 'live'
              ? hms(now)
              : st === 'paused'
                ? hms(c?.pausedAt ?? now)
                : snap
                  ? hms(snap.ts)
                  : ''}
          </span>
        </div>
        <div className="hud-bar">
          {pill}
          <span className="hud glass res">{camRes(d)}</span>
        </div>
        {(st === 'unavailable' || st === 'offline') && (
          <div className="well-center">
            <button type="button" className="hud glass" onClick={onLatestClip}>
              <Icon name="play" size={12} />
              Play latest clip
            </button>
          </div>
        )}
      </div>
      <div className="cam-foot">
        <div className="row grow">
          <span className="trunc" style={{ fontWeight: 500 }}>
            {shortName(d)}
          </span>
          <span className="t3 trunc cam-meta">{d.name}</span>
        </div>
        <div className="row">
          <div className="seg" role="group" aria-label={`${shortName(d)} stream`}>
            <button
              type="button"
              aria-pressed={liveOn}
              disabled={!canLive}
              onClick={start}
              title={
                !canLive
                  ? 'Live stream not available for this camera'
                  : alwaysOn
                    ? 'Live: the server keeps this camera streaming'
                    : 'Start live MSE (uses about 82% of this camera’s CPU)'
              }
            >
              Live MSE
            </button>
            <button type="button" aria-pressed={!liveOn} disabled={!liveOn} onClick={pause}>
              Pause
            </button>
          </div>
          {talk && variant === 'device' && d.online && <TalkButton device={d} />}
          {st === 'live' && (
            <button
              type="button"
              className="btn ghost icon"
              aria-label={`${c?.muted ? 'Unmute' : 'Mute'} ${shortName(d)}`}
              onClick={() => setCam(d.id, { muted: !c?.muted })}
            >
              <Icon name={c?.muted ? 'mute' : 'sound'} />
            </button>
          )}
          {variant === 'grid' && onFocus && (
            <button
              type="button"
              className="btn ghost icon"
              aria-label={focused ? 'Back to multi-feed' : `Expand ${shortName(d)}`}
              aria-pressed={!!focused}
              onClick={onFocus}
            >
              <Icon name={focused ? 'shrink' : 'expand'} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
