// Small shared pieces for the admin pages: switches, confirm dialogs, errors.
import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useState, type ReactNode } from 'react';
import { useStore } from '../store';
import { ApiError } from '../api';

export const errText = (e: unknown) =>
  e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e);

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/**
 * A modal confirm. `typed` makes it ask for that exact text first: used for
 * what cannot be undone (a firmware patch, removing a device).
 */
export function ConfirmDialog({
  open,
  setOpen,
  title,
  children,
  go,
  danger,
  typed,
  skip,
  onConfirm,
}: {
  open: boolean;
  setOpen: (o: boolean) => void;
  title: string;
  children?: ReactNode;
  go: string;
  danger?: boolean;
  typed?: string;
  /** Act on open without asking: for the routine, recoverable actions. */
  skip?: boolean;
  onConfirm: () => Promise<unknown> | void;
}) {
  const { say } = useStore();
  useEffect(() => {
    if (!skip || !open) return;
    setOpen(false);
    Promise.resolve()
      .then(onConfirm)
      .catch(ex => say('err', errText(ex)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skip, open]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ready = !typed || text.trim() === typed;
  if (skip) return null;
  return (
    <Dialog.Root
      open={open}
      onOpenChange={o => {
        setOpen(o);
        if (!o) {
          setText('');
          setErr(null);
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog-pos" aria-label={title}>
          <form
            className="dialog glass"
            onSubmit={async e => {
              e.preventDefault();
              if (!ready || busy) return;
              setBusy(true);
              setErr(null);
              try {
                await onConfirm();
                setOpen(false);
                setText('');
              } catch (ex) {
                setErr(errText(ex));
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="dialog-body">
              <Dialog.Title render={<h3 />}>{title}</Dialog.Title>
              {children && <div className="t2">{children}</div>}
              {typed && (
                <label className="field">
                  Type <span className="mono">{typed}</span> to confirm
                  <input
                    className="input mono"
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    value={text}
                    onChange={e => setText(e.target.value)}
                  />
                </label>
              )}
              {err && (
                <p className="err-text" role="alert">
                  {err}
                </p>
              )}
            </div>
            <div className="dialog-foot">
              <Dialog.Close className="btn ghost" type="button">
                Cancel
              </Dialog.Close>
              <button
                type="submit"
                className={`btn ${danger ? 'danger' : 'primary'}`}
                disabled={!ready || busy}
                autoFocus={!typed}
              >
                {busy ? 'Working…' : go}
              </button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A wide modal holding an editor; the editor owns its own Save button. */
export function EditorDialog({
  open,
  setOpen,
  title,
  sub,
  children,
}: {
  open: boolean;
  setOpen: (o: boolean) => void;
  title: string;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog-pos" aria-label={title}>
          <div className="dialog glass xwide">
            <div className="dialog-body" style={{ paddingBottom: 0 }}>
              <Dialog.Title render={<h3 />}>{title}</Dialog.Title>
              {sub && <div className="t3">{sub}</div>}
            </div>
            {children}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** `SyncNote`: what "saved" means for a device that is not on MQTT. */
export const syncNote = (delivered: string | undefined) =>
  delivered === 'mqtt'
    ? 'Saved and sent over MQTT.'
    : delivered === 'local'
      ? 'Saved.'
      : 'Saved. The device picks it up on its next heartbeat.';

export const bytes = (n: number) =>
  n >= 1 << 20
    ? `${(n / (1 << 20)).toFixed(1)} MB`
    : n >= 1024
      ? `${Math.round(n / 1024)} KB`
      : `${n} B`;
