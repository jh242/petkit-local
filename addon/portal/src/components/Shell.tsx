import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import { adminUrl, api, type Device } from '../api';
import { camState, useStore, type Route } from '../store';
import { Icon, shortName } from '../util';

export function Sidebar({
  route,
  nav,
  onCmdk,
  onSignOut,
}: {
  route: Route;
  nav: (r: Route) => void;
  onCmdk: () => void;
  onSignOut: () => void;
}) {
  const { devices, pending, session } = useStore();
  const list = devices ?? [];
  const online = list.filter(d => d.online).length;
  const mqtt = list.some(d => d.transport === 'mqtt');
  const item = (
    cur: boolean,
    onClick: () => void,
    icon: React.ReactNode,
    label: string,
    kbd?: string,
  ) => (
    <button
      type="button"
      className="nav-item"
      aria-current={cur ? 'page' : undefined}
      onClick={onClick}
    >
      {icon}
      <span className="grow trunc">{label}</span>
      {kbd && (
        <span className="kbd" aria-hidden="true">
          {kbd}
        </span>
      )}
    </button>
  );
  return (
    <nav className="sidebar" aria-label="Primary">
      <div className="row between ws">
        <div className="row">
          <span className="ws-mark" aria-hidden="true">
            P
          </span>
          <span style={{ fontWeight: 600 }}>PetKit · local</span>
        </div>
        <span
          className="row t2 mono"
          title={`${online} of ${list.length} devices online`}
          style={{ gap: 5, fontSize: 11 }}
        >
          {online}/{list.length}
          <span className={`dot ${list.length && online === list.length ? 'ok' : 'warn'}`} />
          <span className="sr">devices online</span>
        </span>
      </div>
      <button
        type="button"
        className="btn"
        style={{ justifyContent: 'space-between', padding: '6px 8px' }}
        onClick={onCmdk}
      >
        <span className="row t2">
          <Icon name="search" size={13} />
          Quick action…
        </span>
        <span className="kbd" aria-hidden="true">
          ⌘K
        </span>
      </button>
      <div>
        {item(
          route.view === 'cameras',
          () => nav({ view: 'cameras' }),
          <Icon name="video" />,
          'Cameras',
          'C',
        )}
        {item(
          route.view === 'pets',
          () => nav({ view: 'pets' }),
          <Icon name="heart" />,
          'Pets',
          'P',
        )}
        {item(
          route.view === 'schedules',
          () => nav({ view: 'schedules' }),
          <Icon name="cal" />,
          'Schedules',
          'S',
        )}
        {item(
          route.view === 'setup',
          () => nav({ view: 'setup', tab: 'server' }),
          <Icon name="gear" />,
          'Setup',
          ',',
        )}
      </div>
      <div>
        <div className="nav-label">Devices</div>
        {list.map((d, i) => {
          const dot = !d.online
            ? 'err'
            : pending[d.id] || d.pending_commands || d.cat_inside
              ? 'warn'
              : 'ok';
          const why = !d.online
            ? 'offline'
            : pending[d.id] || d.pending_commands
              ? 'command queued'
              : d.cat_inside
                ? 'cat inside'
                : 'online';
          return (
            <span key={d.id}>
              {item(
                route.view === 'device' && route.id === d.id,
                () => nav({ view: 'device', id: d.id, tab: 'overview' }),
                <>
                  <span className={`dot ${dot}`} style={{ margin: '0 4px' }} />
                  <span className="sr">{why}</span>
                </>,
                shortName(d),
                i < 9 ? String(i + 1) : undefined,
              )}
            </span>
          );
        })}
      </div>
      <div style={{ marginTop: 'auto' }}>
        <div className="row t3" style={{ padding: '6px 8px', fontSize: 11 }}>
          <span className="dot ok" />
          <span className="mono">{mqtt ? 'MQTT' : 'HTTP heartbeat ~15s'}</span>
        </div>
        <a className="nav-item" href={adminUrl(session)} target="_blank" rel="noreferrer">
          <Icon name="out" />
          <span className="grow">Admin Console ↗</span>
        </a>
        {session?.auth === 'session' && (
          <button type="button" className="nav-item" onClick={onSignOut}>
            <Icon name="exit" />
            <span className="grow">Sign out</span>
          </button>
        )}
      </div>
    </nav>
  );
}

type Cmd = { g: string; label: string; kbd?: string; run: () => void };

export function CommandPalette({
  open,
  setOpen,
  nav,
  onSignOut,
}: {
  open: boolean;
  setOpen: (o: boolean) => void;
  nav: (r: Route) => void;
  onSignOut: () => void;
}) {
  const { devices, cams, setCam, session } = useStore();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) {
      setQ('');
      setIdx(0);
    }
  }, [open]);
  const cmds = useMemo<Cmd[]>(() => {
    const list = devices ?? [];
    const go = (d: Device) => () => nav({ view: 'device', id: d.id, tab: 'overview' });
    return [
      { g: 'Go to', label: 'Cameras', kbd: 'C', run: () => nav({ view: 'cameras' }) },
      { g: 'Go to', label: 'Pets', kbd: 'P', run: () => nav({ view: 'pets' }) },
      { g: 'Go to', label: 'Schedules', kbd: 'S', run: () => nav({ view: 'schedules' }) },
      { g: 'Go to', label: 'Setup', kbd: ',', run: () => nav({ view: 'setup', tab: 'server' }) },
      {
        g: 'Setup',
        label: 'Proxy mode and capture',
        run: () => nav({ view: 'setup', tab: 'proxy' }),
      },
      {
        g: 'Setup',
        label: 'Live traffic and device logs',
        run: () => nav({ view: 'setup', tab: 'logs' }),
      },
      ...list.map((d, i) => ({
        g: 'Go to',
        label: d.name,
        kbd: i < 9 ? String(i + 1) : undefined,
        run: go(d),
      })),
      ...list
        .filter(d => d.is_camera)
        .map(d => {
          const on = ['live', 'connecting'].includes(camState(d, cams[d.id]));
          return {
            g: 'Cameras',
            label: `${on ? 'Pause' : 'Start live MSE on'} ${shortName(d)}`,
            run: () => {
              nav({ view: 'cameras' });
              if (on) setCam(d.id, { mode: 'paused', pausedAt: Date.now() / 1000, frame: null });
              else if (d.online && d.live_stream?.available)
                setCam(d.id, { mode: 'connecting', connectAt: Date.now() / 1000 });
            },
          };
        }),
      ...list
        .filter(d => d.is_litter || d.is_feeder || d.is_fountain)
        .map(d => ({
          g: 'Device actions (each asks to confirm on the device page)',
          label: d.is_litter
            ? `Clean, deodorize… ${shortName(d)}`
            : d.is_feeder
              ? `Dispense food… ${shortName(d)}`
              : `Flush, refill… ${shortName(d)}`,
          run: go(d),
        })),
      ...list.map(d => ({
        g: 'Device settings',
        label: `${shortName(d)} settings`,
        run: () => nav({ view: 'device', id: d.id, tab: 'settings' }),
      })),
      ...list.map(d => ({
        g: 'Device settings',
        label: `${shortName(d)} advanced (timezone, patchers, raw state)`,
        run: () => nav({ view: 'device', id: d.id, tab: 'advanced' }),
      })),
      {
        g: 'Session',
        label: 'Open Admin Console',
        run: () => window.open(adminUrl(session), '_blank', 'noreferrer'),
      },
      ...(session?.auth === 'session' ? [{ g: 'Session', label: 'Sign out', run: onSignOut }] : []),
    ];
  }, [devices, cams, nav, setCam, session, onSignOut]);
  const matches = cmds.filter(
    c => !q.trim() || `${c.label} ${c.g}`.toLowerCase().includes(q.trim().toLowerCase()),
  );
  const run = (c: Cmd | undefined) => {
    if (!c) return;
    setOpen(false);
    c.run();
  };
  useEffect(() => {
    listRef.current?.querySelector(`#cmdk-${idx}`)?.scrollIntoView({ block: 'nearest' });
  }, [idx]);

  let g: string | null = null;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog-pos" aria-label="Command palette">
          <div className="dialog glass">
            <input
              className="cmdk-input"
              type="text"
              placeholder="Type a command or a device…"
              value={q}
              autoFocus
              role="combobox"
              aria-expanded="true"
              aria-controls="cmdk-list"
              aria-activedescendant={`cmdk-${idx}`}
              aria-label="Command"
              autoComplete="off"
              spellCheck={false}
              onChange={e => {
                setQ(e.target.value);
                setIdx(0);
              }}
              onKeyDown={e => {
                const n = matches.length;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (n) setIdx((idx + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  run(matches[idx]);
                }
              }}
            />
            <div
              className="cmdk-list"
              id="cmdk-list"
              role="listbox"
              aria-label="Commands"
              ref={listRef}
            >
              {matches.length === 0 && <div className="cmdk-group">No matching command.</div>}
              {matches.map((c, i) => (
                <div key={`${c.g}|${c.label}`}>
                  {c.g !== g && <div className="cmdk-group">{(g = c.g)}</div>}
                  <button
                    type="button"
                    tabIndex={-1}
                    id={`cmdk-${i}`}
                    className="cmdk-item"
                    role="option"
                    aria-selected={i === idx}
                    onClick={() => run(c)}
                    onMouseMove={() => setIdx(i)}
                  >
                    <span>{c.label}</span>
                    {c.kbd && <span className="kbd">{c.kbd}</span>}
                  </button>
                </div>
              ))}
            </div>
            <div className="dialog-foot t3" style={{ justifyContent: 'space-between' }}>
              <span>
                <span className="kbd">↑</span> <span className="kbd">↓</span> to move ·{' '}
                <span className="kbd">↵</span> to run
              </span>
              <span>
                <span className="kbd">esc</span> to close
              </span>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ToastView() {
  const { toast } = useStore();
  if (!toast) return null;
  return (
    <div key={toast.id} className="toast glass" role={toast.kind === 'err' ? 'alert' : 'status'}>
      <span className={`dot ${toast.kind === 'info' ? '' : toast.kind}`} />
      <span>{toast.msg}</span>
    </div>
  );
}

export function Login() {
  const { session, refreshSession } = useStore();
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const configured = session?.login_configured !== false;
  return (
    <main className="login">
      <form
        className="panel"
        onSubmit={async e => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            await api.login(pw);
            await refreshSession();
            if (window.location.hash === '#/login') window.location.hash = '#/cameras';
          } catch (ex) {
            setErr(ex instanceof Error ? ex.message : String(ex));
          } finally {
            setBusy(false);
          }
        }}
      >
        <span
          className="ws-mark"
          style={{ margin: '0 auto', width: 36, height: 36, fontSize: 16 }}
          aria-hidden="true"
        >
          P
        </span>
        <h1 style={{ fontSize: 17, textAlign: 'center' }}>Sign in to PetKit</h1>
        {configured ? (
          <>
            <label className="field">
              Password
              <input
                className="input"
                type="password"
                autoComplete="current-password"
                autoFocus
                required
                value={pw}
                onChange={e => setPw(e.target.value)}
              />
            </label>
            {err && (
              <p className="err-text" role="alert">
                {err}
              </p>
            )}
            <button type="submit" className="btn primary" disabled={busy || !pw}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </>
        ) : (
          <p className="t2" style={{ textAlign: 'center' }}>
            This server has an API token but no portal password, so a browser has no way in. Set{' '}
            <span className="mono">PETKIT_PORTAL_PASSWORD_FILE</span> and restart.
          </p>
        )}
      </form>
    </main>
  );
}

const PHONE = /iPhone|iPod|Android.+Mobile|Windows Phone/i;

/** Phones get the app handoff instead of a squeezed desktop layout (§1). */
export function usePhoneGate() {
  const [gated, setGated] = useState(() => {
    let continued = false;
    try {
      continued = sessionStorage.getItem('petkit_continue_desktop') === '1';
    } catch {
      /* private mode */
    }
    return PHONE.test(navigator.userAgent) && !continued;
  });
  const dismiss = () => {
    try {
      sessionStorage.setItem('petkit_continue_desktop', '1');
    } catch {
      /* private mode */
    }
    setGated(false);
  };
  return [gated, dismiss] as const;
}

export function PhoneGate({ onContinue }: { onContinue: () => void }) {
  return (
    <main className="gate">
      <div className="panel gate-card">
        <span
          className="ws-mark"
          style={{ margin: '0 auto', width: 36, height: 36, fontSize: 16 }}
          aria-hidden="true"
        >
          P
        </span>
        <h1 style={{ fontSize: 17 }}>PetKit works best in the app</h1>
        <p className="t2">
          The web portal is built for a desktop screen. On your phone, the iOS app has the cameras,
          feeding and litter controls laid out for one hand.
        </p>
        <a className="btn primary" href="https://testflight.apple.com/">
          Open in TestFlight
        </a>
        <button type="button" className="btn ghost" onClick={onContinue}>
          Continue to Desktop Web
        </button>
      </div>
    </main>
  );
}
