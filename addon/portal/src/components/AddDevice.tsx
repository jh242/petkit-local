// Add a device: Wi-Fi + server address over Web Bluetooth (lib/provision.ts).
// Runs entirely in this browser; the Wi-Fi password goes to the device and
// nowhere else. Needs Chrome or Edge on a secure page with Bluetooth.
import { useEffect, useRef, useState } from 'react';
import { provision, provisionBlocker, provisionUrlWarnings } from '../lib/provision';
import { useStore, type Route } from '../store';
import { Icon, pad } from '../util';

const tzLabel = (hours: number) => {
  const abs = Math.abs(hours);
  return `UTC${hours < 0 ? '-' : '+'}${pad(Math.floor(abs))}:${pad(Math.round((abs % 1) * 60))}`;
};
// Quarter-hour steps, because Nepal (+5:45) and Chatham (+12:45) exist. The
// device stores an offset with no DST awareness, so the picker shows exactly that.
const OFFSETS = Array.from({ length: 105 }, (_, i) => (i - 48) / 4);
const browserOffset = () => -new Date().getTimezoneOffset() / 60;

type Phase = 'form' | 'running' | 'done' | 'failed';

export function AddDevicePanel({ apiUrl, nav }: { apiUrl: string; nav: (r: Route) => void }) {
  const { devices, refreshDevices } = useStore();
  const [ssid, setSsid] = useState('');
  const [pwd, setPwd] = useState('');
  const [server, setServer] = useState(apiUrl);
  const [tz, setTz] = useState(browserOffset());
  const [phase, setPhase] = useState<Phase>('form');
  const [status, setStatus] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [watching, setWatching] = useState(false);
  const before = useRef<Set<number> | null>(null);
  const logRef = useRef<HTMLPreElement>(null);
  const blocker = provisionBlocker();
  const hints = provisionUrlWarnings(server);
  const newDev = before.current ? devices?.find(d => !before.current!.has(d.id)) : undefined;

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  // After a provision, watch the device list until the new one phones home.
  useEffect(() => {
    if (!watching || newDev) return;
    const t = setInterval(refreshDevices, 5000);
    const stop = setTimeout(() => setWatching(false), 5 * 60 * 1000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [watching, newDev, refreshDevices]);

  const run = async () => {
    setPhase('running');
    setLog([]);
    before.current = new Set((devices ?? []).map(d => d.id));
    const plog = (l: string) => setLog(cur => [...cur, l]);
    try {
      const r = await provision(
        { ssid: ssid.trim(), pwd, server: server.trim(), timezone: tz },
        plog,
        setStatus,
      );
      if (r === 'provisioned' || r === 'unanswered') {
        setStatus(
          r === 'provisioned'
            ? 'Provisioned. The device restarts and joins Wi-Fi; watching for it to connect…'
            : 'Sent, but the device never answered. Watching in case it joins anyway…',
        );
        setWatching(true);
        setPhase('done');
      } else {
        setStatus(r === 'accessory' ? 'That is a Bluetooth-only accessory.' : 'Unknown device.');
        setPhase('failed');
      }
    } catch (ex) {
      setStatus((ex as Error).message);
      setPhase('failed');
    }
  };

  return (
    <section className="panel" aria-label="Add a device">
      <div className="panel-head">
        <h2>Add a device</h2>
        <span className="t3">over Bluetooth, from this browser</span>
      </div>
      <div className="panel-body stack" style={{ gap: 10 }}>
        {blocker ? (
          <div className="banner">
            <Icon name="alert" />
            <span>{blocker}</span>
          </div>
        ) : (
          <p className="t3" style={{ margin: 0 }}>
            Put the device in pairing mode, then send it your Wi-Fi and this server&rsquo;s address.
            The password goes to the device only.
          </p>
        )}
        <form
          className="ble-form"
          onSubmit={e => {
            e.preventDefault();
            if (!blocker && ssid.trim() && pwd && phase !== 'running') void run();
          }}
        >
          <label>
            <span className="t3">Wi-Fi name</span>
            <input
              className="input"
              autoComplete="off"
              value={ssid}
              disabled={!!blocker || phase === 'running'}
              onChange={e => setSsid(e.target.value)}
            />
          </label>
          <label>
            <span className="t3">Wi-Fi password</span>
            <input
              className="input"
              type="password"
              autoComplete="off"
              value={pwd}
              disabled={!!blocker || phase === 'running'}
              onChange={e => setPwd(e.target.value)}
            />
          </label>
          <label>
            <span className="t3">Server address</span>
            <input
              className="input mono"
              value={server}
              disabled={!!blocker || phase === 'running'}
              onChange={e => setServer(e.target.value)}
            />
          </label>
          <label>
            <span className="t3">Device time zone</span>
            <select
              className="input"
              value={String(tz)}
              disabled={!!blocker || phase === 'running'}
              onChange={e => setTz(Number(e.target.value))}
            >
              {OFFSETS.map(h => (
                <option key={h} value={String(h)}>
                  {tzLabel(h)}
                  {Math.abs(h - browserOffset()) < 1e-9 ? ' (this browser)' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="row" style={{ gridColumn: '1 / -1' }}>
            <button
              type="submit"
              className="btn primary"
              disabled={!!blocker || !ssid.trim() || !pwd || phase === 'running'}
            >
              {phase === 'running' ? 'Provisioning…' : 'Find device and provision'}
            </button>
            {status && <span className="t2">{status}</span>}
          </div>
        </form>
        {hints.map(h => (
          <div key={h} className="banner">
            <Icon name="alert" />
            <span>{h}</span>
          </div>
        ))}
        {newDev ? (
          <div className="row">
            <span className="dot ok" />
            <span>
              {newDev.name} #{newDev.id} connected.
            </span>
            <button
              type="button"
              className="btn"
              onClick={() => nav({ view: 'device', id: newDev.id, tab: 'overview' })}
            >
              Open it
            </button>
          </div>
        ) : (
          phase === 'done' &&
          !watching && (
            <span className="t3">
              Still not here after five minutes. Check Logs for its first request.
            </span>
          )
        )}
        {log.length > 0 && (
          <pre ref={logRef} className="logv" style={{ maxHeight: 240 }}>
            {log.join('\n')}
          </pre>
        )}
      </div>
    </section>
  );
}
