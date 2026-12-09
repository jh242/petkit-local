import { Popover } from '@base-ui/react/popover';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, mediaUrl, type Device } from '../api';
import { useStore } from '../store';
import { ago, camAspect, dur, Icon, nowSec, useNow } from '../util';

export type ActionDef = {
  id: string;
  label: string;
  motor?: boolean;
  title: string;
  body: string;
  go: string;
};

// Every physical actuation goes through the same confirm -> queue path (§3.3).
// `motor` marks what the API's cat-inside lock covers (MOTOR_LITTER_ACTIONS in
// web/api/v1.py). The rest still warn when a cat is inside but are not locked.
export const LITTER_ACTIONS: ActionDef[] = [
  {
    id: 'clean',
    label: 'Clean',
    motor: true,
    title: 'Start a cleaning cycle?',
    body: 'The drum rotates for about two minutes.',
    go: 'Start cleaning',
  },
  {
    id: 'level',
    label: 'Level',
    motor: true,
    title: 'Level the litter?',
    body: 'The drum rocks briefly to even out the litter.',
    go: 'Level litter',
  },
  {
    id: 'deodorize',
    label: 'Deodorize',
    title: 'Spray N60 deodorizer?',
    body: 'Runs one spray cycle.',
    go: 'Deodorize',
  },
  {
    id: 'light',
    label: 'Light',
    title: 'Toggle the box light?',
    body: 'Switches the interior light.',
    go: 'Toggle light',
  },
  {
    id: 'pause',
    label: 'Pause',
    title: 'Pause the current cycle?',
    body: 'Stops the drum where it is.',
    go: 'Pause',
  },
  {
    id: 'resume',
    label: 'Resume',
    title: 'Resume the paused cycle?',
    body: 'The drum continues from where it stopped.',
    go: 'Resume',
  },
  {
    id: 'reset',
    label: 'Reset',
    title: 'Reset the drum position?',
    body: 'Returns the drum to its home position.',
    go: 'Reset',
  },
];
export const FOUNTAIN_ACTIONS: ActionDef[] = [
  {
    id: 'flush',
    label: 'Flush',
    title: 'Flush the fountain?',
    body: 'Drains the bowl into the waste tank.',
    go: 'Flush',
  },
  {
    id: 'refill',
    label: 'Refill',
    title: 'Refill the bowl?',
    body: 'Pumps fresh water from the clean tank.',
    go: 'Refill',
  },
  {
    id: 'water_change',
    label: 'Water Change',
    title: 'Run a full water change?',
    body: 'Flushes, then refills from the clean tank.',
    go: 'Change water',
  },
  {
    id: 'pause',
    label: 'Pause',
    title: 'Pause the fountain?',
    body: 'Stops the pump until resumed.',
    go: 'Pause',
  },
  {
    id: 'resume',
    label: 'Resume',
    title: 'Resume the fountain?',
    body: 'Returns to the selected flow mode.',
    go: 'Resume',
  },
];
export const FLOW_MODES = [
  { id: 'do_not_flow', label: 'Do Not Flow' },
  { id: 'motion_activated', label: 'Motion' },
  { id: 'intermittent', label: 'Intermittent' },
  { id: 'continuous', label: 'Continuous' },
];

export const heartbeatNote = (d: Device) =>
  d.transport === 'mqtt'
    ? 'Sent immediately over MQTT.'
    : 'Queued until the device’s next heartbeat, about 15s. Its controls lock until then.';

const errText = (e: unknown) =>
  e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e);

/** A Base UI popover holding a confirm step; the trigger is the action button. */
function ConfirmShell({
  trigger,
  triggerClass,
  disabled,
  open,
  setOpen,
  label,
  children,
  pressed,
  role,
}: {
  trigger: ReactNode;
  triggerClass?: string;
  disabled?: boolean;
  open: boolean;
  setOpen: (o: boolean) => void;
  label: string;
  children: ReactNode;
  pressed?: boolean;
  role?: string;
}) {
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={triggerClass ?? 'btn'}
        disabled={disabled}
        role={role}
        aria-checked={role === 'radio' ? pressed : undefined}
      >
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          className="pop-positioner"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
        >
          <Popover.Popup className="popover glass" aria-label={label}>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Foot({
  go,
  onGo,
  disabled,
  busy,
}: {
  go: string;
  onGo: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <div className="row" style={{ justifyContent: 'flex-end' }}>
      <Popover.Close className="btn ghost">Cancel</Popover.Close>
      <button
        type="button"
        className="btn primary"
        onClick={onGo}
        disabled={disabled || busy}
        autoFocus
      >
        {busy ? 'Sending…' : go}
      </button>
    </div>
  );
}

/** Hold-to-confirm: 1.5s with a pointer, or a held Space/Enter. */
export function HoldButton({
  onDone,
  label,
  children,
}: {
  onDone: () => void;
  label: string;
  children: ReactNode;
}) {
  const [holding, setHolding] = useState(false);
  const t = useRef<number | undefined>(undefined);
  const start = () => {
    if (t.current) return;
    setHolding(true);
    t.current = window.setTimeout(() => {
      t.current = undefined;
      setHolding(false);
      onDone();
    }, 1500);
  };
  const stop = () => {
    window.clearTimeout(t.current);
    t.current = undefined;
    setHolding(false);
  };
  useEffect(() => stop, []);
  return (
    <button
      type="button"
      className={`btn warn hold ${holding ? 'holding' : ''}`}
      aria-label={label}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={e => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={e => (e.key === ' ' || e.key === 'Enter') && stop()}
      onBlur={stop}
      onClick={e => e.preventDefault()}
    >
      {children}
    </button>
  );
}

function MiniSnap({ d }: { d: Device }) {
  const { snaps } = useStore();
  const s = snaps[d.id];
  return (
    <div
      className="well"
      style={{ width: 96, aspectRatio: '1 / 1', borderRadius: 'var(--r)', flex: 'none' }}
    >
      <div className={`feed ${camAspect(d)} still`}>
        {s ? (
          <img src={mediaUrl(s.path)} alt="Latest snapshot" />
        ) : (
          <div className="empty">No snapshot</div>
        )}
      </div>
    </div>
  );
}

/** A litter or fountain action button: (locked?) -> confirm -> enqueue. */
export function ActionButton({ d, a }: { d: Device; a: ActionDef }) {
  const { submit, busyReason, session, say } = useStore();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [lockedByServer, setLockedByServer] = useState(false);
  const now = useNow();
  const catInside = !!d.cat_inside;
  const locked = !!a.motor && (catInside || lockedByServer);
  const busy = busyReason(d);

  useEffect(() => {
    if (!open) setLockedByServer(false);
  }, [open]);

  const send = async (force: boolean) => {
    setSending(true);
    try {
      const label = force ? `${a.label} (override)` : a.label;
      const ok = await submit(d, label, () =>
        d.is_litter ? api_litter(d.id, a.id, force) : api_fountain(d.id, a.id),
      );
      if (ok) setOpen(false);
    } catch (e) {
      // The lock is re-checked at commit: a cat can walk in while this is open.
      if (e instanceof ApiError && e.status === 409) setLockedByServer(true);
      else say('err', errText(e));
    } finally {
      setSending(false);
    }
  };

  const stateAge = d.last_state_report
    ? `${Math.max(0, Math.round(now - d.last_state_report))}s old`
    : 'of unknown age';
  return (
    <ConfirmShell
      open={open}
      setOpen={setOpen}
      disabled={!!busy || sending}
      triggerClass={`btn ${locked ? 'locked' : ''}`}
      label={locked ? `${a.label} is locked` : a.title}
      trigger={
        <>
          {locked && <Icon name="lock" size={12} />}
          {a.label}
          {locked && <span className="sr"> (locked, cat inside)</span>}
        </>
      }
    >
      {locked ? (
        <>
          <Popover.Title render={<h3 />}>{a.label} is locked: cat inside</Popover.Title>
          <div className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
            <MiniSnap d={d} />
            <div className="t2" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span>
                A cat is reported inside, from a state report{' '}
                <span className="mono">{stateAge}</span>.
              </span>
              <span>
                This lock is the portal’s own check and can be wrong or out of date. The box still
                pauses the drum by itself if it senses a cat.
              </span>
            </div>
          </div>
          <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
            <Popover.Close className="btn ghost" autoFocus>
              Cancel
            </Popover.Close>
            {session?.override_available ? (
              <HoldButton
                onDone={() => void send(true)}
                label={`Hold for one and a half seconds to override: the box is empty, ${a.label}`}
              >
                {sending ? 'Sending…' : 'Hold to override · box is empty'}
              </HoldButton>
            ) : (
              <span className="t3">Override is not enabled on this server.</span>
            )}
          </div>
        </>
      ) : (
        <>
          <Popover.Title render={<h3 />}>{a.title}</Popover.Title>
          <Popover.Description render={<p className="t2" />}>
            {a.body} {heartbeatNote(d)}
          </Popover.Description>
          {catInside && (
            <div className="banner">
              <Icon name="alert" />
              <span>A cat is reported inside right now.</span>
            </div>
          )}
          <Foot go={a.go} onGo={() => void send(false)} busy={sending} />
        </>
      )}
    </ConfirmShell>
  );
}

const api_litter = (id: number, action: string, force: boolean) => api.litter(id, action, force);
const api_fountain = (id: number, action: string) =>
  api.fountain(id, { action }).then(r => ({ delivered: r.results[0]?.delivered }));

/** The fountain's four flow modes: one queued write, confirmed. */
export function FlowSelector({ d, current }: { d: Device; current: string | null }) {
  const { submit, busyReason, say } = useStore();
  const [openMode, setOpenMode] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const busy = busyReason(d);
  const label = (id: string | null) => FLOW_MODES.find(m => m.id === id)?.label ?? 'unknown';
  const go = async (mode: string) => {
    setSending(true);
    try {
      if (
        await submit(d, `Flow: ${label(mode)}`, () =>
          api
            .fountain(d.id, { flow_mode: mode })
            .then(r => ({ delivered: r.results[0]?.delivered })),
        )
      )
        setOpenMode(null);
    } catch (e) {
      say('err', errText(e));
    } finally {
      setSending(false);
    }
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span className="t2" id="flow-label">
        Flow mode
      </span>
      <div
        className="seg"
        role="radiogroup"
        aria-labelledby="flow-label"
        style={{ alignSelf: 'flex-start' }}
      >
        {FLOW_MODES.map(m =>
          m.id === current ? (
            <button key={m.id} type="button" role="radio" aria-checked="true">
              {m.label}
            </button>
          ) : (
            <ConfirmShell
              key={m.id}
              role="radio"
              pressed={false}
              triggerClass=""
              disabled={!!busy || sending}
              open={openMode === m.id}
              setOpen={o => setOpenMode(o ? m.id : null)}
              label={`Switch flow to ${m.label}`}
              trigger={m.label}
            >
              <Popover.Title render={<h3 />}>Switch flow to {m.label}?</Popover.Title>
              <Popover.Description render={<p className="t2" />}>
                Currently {label(current)}. One write to the fountain. {heartbeatNote(d)}
              </Popover.Description>
              <Foot go="Switch mode" onGo={() => void go(m.id)} busy={sending} />
            </ConfirmShell>
          ),
        )}
      </div>
    </div>
  );
}

/** Dispense with the rolling 6h cap shown before, and enforced by, the API. */
export function FeedControls({ d }: { d: Device }) {
  const { submit, busyReason, say, refreshDevices } = useStore();
  const [open, setOpen] = useState(false);
  const [h, setH] = useState<[number, number]>([1, 0]);
  const [sending, setSending] = useState(false);
  const now = useNow();
  const cap = d.feed_cap;
  const dual = !!d.dual_hopper;
  const max = cap?.max_per_6h ?? 8;
  const perCall = cap?.max_per_call ?? 3;
  const used = cap?.used_6h ?? 0;
  const remaining = cap?.remaining_6h ?? max;
  const capped = remaining === 0;
  const total = h[0] + (dual ? h[1] : 0);
  const over = total > remaining;
  const busy = busyReason(d);
  // The server's reset_in_sec was true when the list was fetched; count down from it.
  const [capAt, setCapAt] = useState(nowSec());
  useEffect(() => setCapAt(nowSec()), [cap?.reset_in_sec]);
  const resetIn = Math.max(0, Math.round((cap?.reset_in_sec ?? 0) - (now - capAt)));

  const go = async () => {
    setSending(true);
    try {
      const label = dual ? `Feed H1 ${h[0]} · H2 ${h[1]}` : `Feed ${h[0]}`;
      if (await submit(d, label, () => api.feed(d.id, h[0], dual ? h[1] : 0))) setOpen(false);
    } catch (e) {
      say(
        'err',
        e instanceof ApiError && e.status === 429
          ? `Refused: the rolling 6h cap would be exceeded (${used}/${max}).`
          : errText(e),
      );
      refreshDevices();
    } finally {
      setSending(false);
    }
  };
  const step = (i: 0 | 1, label: string) => (
    <div className="row between">
      <span>{label}</span>
      <span className="stepper">
        <button
          type="button"
          className="btn icon"
          disabled={h[i] <= 0}
          aria-label={`Fewer ${label} portions`}
          onClick={() => setH(i ? [h[0], h[1] - 1] : [h[0] - 1, h[1]])}
        >
          <Icon name="minus" size={12} />
        </button>
        <span className="mono" aria-live="polite">
          {h[i]}
        </span>
        <button
          type="button"
          className="btn icon"
          disabled={h[i] >= 3 || total >= perCall}
          aria-label={`More ${label} portions`}
          onClick={() => setH(i ? [h[0], h[1] + 1] : [h[0] + 1, h[1]])}
        >
          <Icon name="plus" size={12} />
        </button>
      </span>
    </div>
  );

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="row between">
          <span className="t2">Rolling 6h safety cap</span>
          <span className="mono" style={capped ? { color: 'var(--warn)' } : undefined}>
            {used}/{max}
          </span>
        </div>
        <div
          className={`meter ${capped ? 'capped' : ''}`}
          role="meter"
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={used}
          aria-label="Portions dispensed in the last 6 hours"
        >
          <i style={{ width: `${Math.min(100, (used / max) * 100)}%` }} />
        </div>
        <p className="t3 mono">
          {used
            ? `${capped ? 'Cap reached · ' : ''}oldest portions drop off in ${dur(resetIn)}`
            : 'No portions in the last 6h'}
        </p>
      </div>
      <div className="row wrap">
        <ConfirmShell
          open={open}
          setOpen={o => {
            if (o && capped)
              return say(
                'err',
                `Feed cap reached (${max}/${max} in 6h). The API would refuse with HTTP 429.`,
              );
            setOpen(o);
          }}
          triggerClass="btn primary"
          disabled={!!busy || capped || sending}
          label="Dispense food"
          trigger="Dispense…"
        >
          <Popover.Title render={<h3 />}>Dispense food</Popover.Title>
          {step(0, dual ? 'Hopper 1' : 'Portions')}
          {dual && step(1, 'Hopper 2')}
          <p
            className={`mono ${over ? '' : 't3'}`}
            style={over ? { color: 'var(--warn)' } : undefined}
          >
            {total} portion{total === 1 ? '' : 's'} · 6h cap {used}/{max}
            {over ? ` · only ${remaining} left` : ''}
          </p>
          <p className="t2">{heartbeatNote(d)}</p>
          <Foot
            go={`Dispense ${total}`}
            onGo={() => void go()}
            disabled={total < 1 || total > perCall || over}
            busy={sending}
          />
        </ConfirmShell>
        <span className="t3">
          {dual
            ? `H1 0–3 + H2 0–3, at most ${perCall} portions per call`
            : `At most ${perCall} portions per call`}
        </span>
      </div>
    </>
  );
}

export const catAge = (d: Device, now: number) =>
  d.last_state_report ? ago(now - d.last_state_report) : 'at an unknown time';
