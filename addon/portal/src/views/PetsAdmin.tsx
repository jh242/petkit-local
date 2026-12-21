// Pets management: the Admin Console's AI / Pets tab, on the Pets page.
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, adminHref, type AdminDevice, type AdminPet, type Unbound } from '../api';
import { FaceCropper } from '../components/FaceCropper';
import { ConfirmDialog, errText, Switch } from '../components/ui';
import { useStore } from '../store';
import { ago, Icon, shortName, useNow } from '../util';

/** events/store.py::MAX_FACES_PER_PET, the most PetKit's cloud was seen to serve. */
const MAX_FACES = 6;

function PetRow({ p, reload }: { p: AdminPet; reload: () => void }) {
  const { say } = useStore();
  const [name, setName] = useState(p.name);
  const [file, setFile] = useState<File | null>(null);
  const [delPet, setDelPet] = useState(false);
  const [delFace, setDelFace] = useState<number | null>(null);
  useEffect(() => setName(p.name), [p.name]);
  const dirty = name.trim() && name.trim() !== p.name;
  return (
    <div className="set" style={{ alignItems: 'flex-start' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
        <form
          className="row"
          onSubmit={async e => {
            e.preventDefault();
            if (!dirty) return;
            try {
              await adminApi.renamePet(p.id, name.trim());
              say('ok', `Renamed to ${name.trim()}`);
              reload();
            } catch (ex) {
              say('err', errText(ex));
            }
          }}
        >
          <input
            className="input auto"
            style={{ width: 200 }}
            aria-label={`Name of pet ${p.id}`}
            value={name}
            onChange={e => setName(e.target.value)}
          />
          {dirty && (
            <button type="submit" className="btn">
              Rename
            </button>
          )}
          <span className="t3 mono">#{p.id}</span>
        </form>
        <div className="mugs">
          {p.faces.map(f => (
            <span key={f.id} className="mug">
              <img src={adminHref(f.url)} alt={`${p.name} reference photo`} loading="lazy" />
              <button
                type="button"
                className="del"
                aria-label={`Delete this photo of ${p.name}`}
                onClick={() => setDelFace(f.id)}
              >
                <Icon name="x" size={11} />
              </button>
            </span>
          ))}
          {p.faces.length < MAX_FACES ? (
            <label className="btn ghost">
              <Icon name="plus" size={12} />
              Add photo
              <input
                type="file"
                accept="image/*"
                className="sr"
                aria-label={`Add a reference photo of ${p.name}`}
                onChange={e => {
                  setFile(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
            </label>
          ) : (
            <span className="t3">{MAX_FACES} photos, the most the server keeps</span>
          )}
        </div>
      </div>
      <button
        type="button"
        className="btn ghost icon"
        aria-label={`Delete ${p.name}`}
        onClick={() => setDelPet(true)}
      >
        <Icon name="trash" size={13} />
      </button>
      <FaceCropper
        file={file}
        petName={p.name}
        onClose={() => setFile(null)}
        onUpload={async jpeg => {
          await adminApi.addFace(p.id, jpeg);
          say('ok', `Photo added for ${p.name}. Devices fetch it on their next recognition sync.`);
          reload();
        }}
      />
      <ConfirmDialog
        skip
        open={delFace !== null}
        setOpen={o => !o && setDelFace(null)}
        title={`Delete this photo of ${p.name}?`}
        go="Delete photo"
        danger
        onConfirm={async () => {
          if (delFace === null) return;
          await adminApi.deleteFace(p.id, delFace);
          reload();
        }}
      />
      <ConfirmDialog
        open={delPet}
        setOpen={setDelPet}
        title={`Delete ${p.name}?`}
        go="Delete pet"
        danger
        typed={p.name}
        onConfirm={async () => {
          await adminApi.deletePet(p.id);
          say('ok', `Deleted ${p.name}`);
          reload();
        }}
      >
        Its reference photos go with it. Recorded visits stay, unattributed.
      </ConfirmDialog>
    </div>
  );
}

function UnboundRow({ u, pets, reload }: { u: Unbound; pets: AdminPet[]; reload: () => void }) {
  const { say } = useStore();
  const now = useNow(30000);
  const [pid, setPid] = useState<number | ''>('');
  return (
    <div className="set">
      <div>
        <div className="mono">{u.pet_ref}</div>
        <div className="hint">
          {u.count} event{u.count === 1 ? '' : 's'} · last {ago(now - u.last_ts)}
        </div>
      </div>
      <form
        className="row"
        onSubmit={async e => {
          e.preventDefault();
          if (pid === '') return;
          try {
            const r = await adminApi.bind(u.pet_ref, pid);
            say(
              'ok',
              `Bound to ${pets.find(p => p.id === pid)?.name}: ${r.bound_events} past events named`,
            );
            reload();
          } catch (ex) {
            say('err', errText(ex));
          }
        }}
      >
        <select
          className="input auto"
          aria-label={`Pet for identity ${u.pet_ref}`}
          value={pid}
          onChange={e => setPid(e.target.value ? Number(e.target.value) : '')}
        >
          <option value="">Choose a pet…</option>
          {pets.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="submit" className="btn" disabled={pid === ''}>
          Bind
        </button>
      </form>
    </div>
  );
}

export function PetsAdmin({ onChanged }: { onChanged?: () => void }) {
  const { devices, say } = useStore();
  const [pets, setPets] = useState<AdminPet[] | null>(null);
  const [unbound, setUnbound] = useState<Unbound[]>([]);
  const [aiDevs, setAiDevs] = useState<AdminDevice[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [importing, setImporting] = useState<AdminDevice | null>(null);

  const first = useRef(true);
  const load = useCallback(() => {
    if (!first.current) onChanged?.();
    first.current = false;
    adminApi.pets().then(
      p => (setPets(p), setErr(null)),
      e => setErr(errText(e)),
    );
    adminApi.unbound().then(setUnbound, () => setUnbound([]));
  }, [onChanged]);
  useEffect(load, [load]);

  const camIds = (devices ?? [])
    .filter(d => d.is_camera)
    .map(d => d.id)
    .join(',');
  const loadAi = useCallback(() => {
    if (!camIds) return;
    Promise.all(camIds.split(',').map(id => adminApi.device(Number(id)).catch(() => null))).then(
      ds => setAiDevs(ds.filter((d): d is AdminDevice => !!d?.aiInfo?.supports_ai)),
    );
  }, [camIds]);
  useEffect(loadAi, [loadAi]);

  if (err)
    return (
      <div className="banner err">
        <Icon name="alert" />
        <span>{err}</span>
      </div>
    );
  return (
    <div className="cols">
      <div className="stack">
        <section className="panel" aria-label="Manage pets">
          <div className="panel-head">
            <h2>Pets and reference photos</h2>
            <span className="t3">up to {MAX_FACES} photos each</span>
          </div>
          {pets === null ? (
            <div className="skeleton">Loading…</div>
          ) : (
            <div className="rows">
              {pets.map(p => (
                <PetRow key={p.id} p={p} reload={load} />
              ))}
            </div>
          )}
          <form
            className="panel-body row"
            style={{ borderTop: '1px solid var(--border)' }}
            onSubmit={async e => {
              e.preventDefault();
              if (!newName.trim()) return;
              try {
                await adminApi.createPet(newName.trim());
                say('ok', `Added ${newName.trim()}`);
                setNewName('');
                load();
              } catch (ex) {
                say('err', errText(ex));
              }
            }}
          >
            <input
              className="input auto"
              style={{ width: 200 }}
              placeholder="Name"
              aria-label="New pet name"
              value={newName}
              onChange={e => setNewName(e.target.value)}
            />
            <button type="submit" className="btn" disabled={!newName.trim()}>
              <Icon name="plus" size={12} />
              Add pet
            </button>
          </form>
        </section>
        <section className="panel" aria-label="Unrecognized identities">
          <div className="panel-head">
            <h2>Unrecognized identities</h2>
            <span className="t3">ids a device reported that match no pet</span>
          </div>
          {unbound.length ? (
            <div className="rows">
              {unbound.map(u => (
                <UnboundRow key={u.pet_ref} u={u} pets={pets ?? []} reload={load} />
              ))}
            </div>
          ) : (
            <div className="panel-body t3">
              None. A box still matching against faces cached from PetKit’s cloud reports that
              cloud’s id; it shows up here to be bound to a pet, which names its past events too.
            </div>
          )}
        </section>
      </div>
      <div className="stack">
        <section className="panel" aria-label="On-device recognition">
          <div className="panel-head">
            <h2>On-device recognition</h2>
          </div>
          {aiDevs.length ? (
            <div className="rows">
              {aiDevs.map(d => {
                const loaded = Array.isArray((d.state as { discernPic?: unknown }).discernPic)
                  ? (d.state as { discernPic: unknown[] }).discernPic.length
                  : null;
                return (
                  <div key={d.id} className="set">
                    <div>
                      <div>{shortName(d)}</div>
                      <div className="hint">
                        {loaded == null
                          ? 'No faces readback yet'
                          : `${loaded} face set${loaded === 1 ? '' : 's'} loaded on the device`}
                      </div>
                    </div>
                    <div className="row">
                      <button type="button" className="btn ghost" onClick={() => setImporting(d)}>
                        Import from PetKit…
                      </button>
                      <Switch
                        checked={!!d.aiInfo?.ai_enabled}
                        label={`Recognition on ${shortName(d)}`}
                        onChange={async v => {
                          try {
                            await adminApi.ai(d.id, v);
                            loadAi();
                          } catch (ex) {
                            say('err', errText(ex));
                          }
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="panel-body t3">No device here does on-device recognition.</div>
          )}
          <div className="panel-body t3" style={{ borderTop: '1px solid var(--border)' }}>
            Recognition runs on the device against the photos above. Turning it off stops the server
            serving them; the device keeps recording visits.
          </div>
        </section>
      </div>
      <ConfirmDialog
        skip
        open={!!importing}
        setOpen={o => !o && setImporting(null)}
        title={importing ? `Import pets from PetKit via ${shortName(importing)}?` : ''}
        go="Import"
        onConfirm={async () => {
          if (!importing) return;
          const r = await adminApi.importPets(importing.id);
          say(
            'ok',
            r.imported
              ? `Imported ${r.imported} pet${r.imported === 1 ? '' : 's'}; rename them here.`
              : 'Nothing new to import.',
          );
          load();
        }}
      >
        Asks PetKit once, signed as this device, which pets it recognises, and downloads their
        reference photos. Imported pets are named “PetKit pet &lt;id&gt;” until you rename them.
      </ConfirmDialog>
    </div>
  );
}
