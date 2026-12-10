// Custom sounds for a camera feeder: the Admin Console's "Custom Sounds" card.
// The device fetches the files itself (dev_sound_get / soundList), so an upload
// only lands once the device next asks; play and select are ordinary commands.
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, type AdminDevice, type Device, type Sound } from '../api';
import { useStore } from '../store';
import { Icon } from '../util';
import { bytes, ConfirmDialog, errText, syncNote } from './ui';

const MAX_SOUNDS = 10;
const MAX_BYTES = 2 * 1024 * 1024;

export function SoundsPanel({ dev, detail }: { dev: Device; detail: AdminDevice }) {
  const { say } = useStore();
  const [sounds, setSounds] = useState<Sound[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [del, setDel] = useState<Sound | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<number | null>(
    typeof detail.settings?.selectedSound === 'number'
      ? (detail.settings.selectedSound as number)
      : null,
  );

  const load = useCallback(() => {
    adminApi.sounds(dev.id).then(
      s => (setSounds(s), setErr(null)),
      e => setErr(errText(e)),
    );
  }, [dev.id]);
  useEffect(load, [load]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (ex) {
      say('err', errText(ex));
    } finally {
      setBusy(null);
    }
  };

  const upload = (f: File) =>
    run('upload', async () => {
      if (f.size > MAX_BYTES) throw new Error(`${f.name} is ${bytes(f.size)}; the limit is 2 MB.`);
      await adminApi.uploadSound(dev.id, f);
      say('ok', `Uploaded ${f.name}. The feeder downloads it on its next sync.`);
      load();
    });

  const full = (sounds?.length ?? 0) >= MAX_SOUNDS;
  return (
    <section className="panel" aria-label="Custom sounds">
      <div className="panel-head">
        <h2>Custom sounds</h2>
        <span className="t3">
          {sounds ? `${sounds.length} of ${MAX_SOUNDS}` : ''} · up to 2 MB each
        </span>
      </div>
      {err ? (
        <div className="panel-body t2">{err}</div>
      ) : sounds === null ? (
        <div className="skeleton">Loading…</div>
      ) : sounds.length === 0 ? (
        <div className="panel-body t2">
          No custom sounds yet. Upload a short clip to use as the meal call.
        </div>
      ) : (
        <div className="panel-body" style={{ display: 'grid', gap: 6 }}>
          {sounds.map(s => (
            <div key={s.id} className="ed-row" style={{ justifyContent: 'space-between' }}>
              <div className="row grow" style={{ minWidth: 0 }}>
                <Icon name="sound" />
                <span className="trunc" style={{ fontWeight: 500 }}>
                  {s.name || `Sound ${s.id}`}
                </span>
                <span className="t3 mono">{bytes(s.size)}</span>
                {selected === s.id && <span className="chip">Meal call</span>}
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  disabled={!!busy}
                  onClick={() =>
                    run('play' + s.id, async () => {
                      const r = await adminApi.playSound(dev.id, s.id);
                      say('ok', `Playing ${s.name || 'sound'}. ${syncNote(r.delivered)}`);
                    })
                  }
                >
                  <Icon name="play" size={12} />
                  Play
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!!busy || selected === s.id}
                  onClick={() =>
                    run('sel' + s.id, async () => {
                      const r = await adminApi.selectSound(dev.id, s.id);
                      setSelected(s.id);
                      say('ok', `${s.name || 'Sound'} is the meal call. ${syncNote(r.delivered)}`);
                    })
                  }
                >
                  Use for meals
                </button>
                <button
                  type="button"
                  className="btn ghost icon"
                  aria-label={`Delete ${s.name}`}
                  disabled={!!busy}
                  onClick={() => setDel(s)}
                >
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="panel-body row">
        <input
          ref={file}
          type="file"
          accept="audio/*"
          hidden
          onChange={e => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void upload(f);
          }}
        />
        <button
          type="button"
          className="btn"
          disabled={!!busy || full || sounds === null}
          onClick={() => file.current?.click()}
        >
          <Icon name="upload" size={12} />
          {busy === 'upload' ? 'Uploading…' : 'Upload sound'}
        </button>
        {full && <span className="t3">Delete one to add another.</span>}
      </div>
      <ConfirmDialog
        skip
        open={!!del}
        setOpen={o => !o && setDel(null)}
        title={`Delete ${del?.name || 'this sound'}?`}
        go="Delete"
        danger
        onConfirm={async () => {
          if (!del) return;
          await adminApi.deleteSound(dev.id, del.id);
          say('ok', `Deleted ${del.name || 'sound'}.`);
          load();
        }}
      >
        {selected === del?.id
          ? 'It is the current meal call; the feeder falls back to its default.'
          : 'The file is removed from this server.'}
      </ConfirmDialog>
    </section>
  );
}
