// Hold-to-talk: browser microphone -> device speaker, through the `talk`
// patcher's sink. The server transcodes webm/opus to the speaker's AAC, so a
// press is one MediaRecorder (a fresh webm header) between talk_start and
// talk_stop. Half-duplex: the live stream is muted while talking, because the
// device's echo cancellation went with the Agora path.
import { useEffect, useRef, useState } from 'react';
import { adminApi, type Device } from '../api';
import { useStore } from '../store';
import { Icon, shortName } from '../util';

type Phase = 'idle' | 'starting' | 'talking';

export function TalkButton({ device: d }: { device: Device }) {
  const { say, cams, setCam } = useStore();
  const [phase, setPhase] = useState<Phase>('idle');
  const ws = useRef<WebSocket | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const wasMuted = useRef<boolean | null>(null);
  const held = useRef(false);

  const cleanup = () => {
    rec.current?.state === 'recording' && rec.current.stop();
    rec.current = null;
    stream.current?.getTracks().forEach(t => t.stop());
    stream.current = null;
  };
  useEffect(
    () => () => {
      cleanup();
      ws.current?.close();
    },
    [],
  );

  const socket = () =>
    new Promise<WebSocket>((resolve, reject) => {
      const cur = ws.current;
      if (cur && cur.readyState === WebSocket.OPEN) return resolve(cur);
      const s = new WebSocket(adminApi.talkUrl(d.id));
      s.binaryType = 'arraybuffer';
      s.onopen = () => resolve(s);
      s.onerror = () => reject(new Error('Could not open the talk connection.'));
      s.onmessage = m => {
        try {
          const msg = JSON.parse(String(m.data));
          if (msg.type === 'error') say('err', `Talk: ${msg.msg}`);
        } catch {
          /* binary or junk */
        }
      };
      s.onclose = () => {
        if (ws.current === s) ws.current = null;
      };
      ws.current = s;
    });

  const start = async () => {
    if (phase !== 'idle') return;
    held.current = true;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined')
      return say('err', 'This browser cannot use the microphone here (it needs HTTPS).');
    setPhase('starting');
    try {
      const [s, mic] = await Promise.all([
        socket(),
        navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        }),
      ]);
      stream.current = mic;
      if (!held.current) return stop(); // released while the mic prompt was up
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : '';
      const r = new MediaRecorder(mic, mime ? { mimeType: mime } : undefined);
      r.ondataavailable = e => {
        if (e.data.size && s.readyState === WebSocket.OPEN) s.send(e.data);
      };
      r.onstop = () => s.readyState === WebSocket.OPEN && s.send('{"type":"talk_stop"}');
      s.send('{"type":"talk_start"}');
      r.start(250);
      rec.current = r;
      wasMuted.current = cams[d.id]?.muted ?? true;
      setCam(d.id, { muted: true });
      setPhase('talking');
    } catch (ex) {
      cleanup();
      setPhase('idle');
      const name = (ex as DOMException)?.name;
      say(
        'err',
        name === 'NotAllowedError'
          ? 'Microphone access was refused.'
          : ex instanceof Error
            ? ex.message
            : String(ex),
      );
    }
  };

  const stop = () => {
    held.current = false;
    cleanup();
    if (wasMuted.current !== null) {
      setCam(d.id, { muted: wasMuted.current });
      wasMuted.current = null;
    }
    setPhase('idle');
  };

  const label = phase === 'talking' ? 'Talking…' : phase === 'starting' ? 'Connecting…' : 'Talk';
  return (
    <button
      type="button"
      className={`btn ${phase === 'talking' ? 'primary' : ''}`}
      aria-pressed={phase === 'talking'}
      title={`Hold to talk through ${shortName(d)}'s speaker (Space while focused)`}
      onPointerDown={e => {
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        void start();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={e => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          void start();
        }
      }}
      onKeyUp={e => {
        if (e.key === ' ' || e.key === 'Enter') stop();
      }}
      onContextMenu={e => e.preventDefault()}
    >
      <Icon name="mic" size={12} />
      {label}
    </button>
  );
}
