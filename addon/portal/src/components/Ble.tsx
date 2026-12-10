// Bluetooth accessories relayed by one device: the Admin Console's "BLE
// accessories" card plus each accessory's own panel. An accessory has no
// network of its own; its parent scans for exactly the addresses we hand it,
// and every write travels as a thing/service/ble publish to that parent, so
// nothing here works while the parent is off MQTT.
import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminEntity, type BleAccessory, type Device } from '../api';
import { useStore } from '../store';
import { ago, Icon, useNow } from '../util';
import { EntityControl, isOn, selected } from '../views/DeviceAdmin';
import { ConfirmDialog, errText } from './ui';

const KINDS: [string, string][] = [
  ['w5', 'EverSweet 3 Pro / Solo (W5)'],
  ['w4', 'EverSweet (W4)'],
  ['ctw2', 'EverSweet Solo 2 (CTW2)'],
  ['ctw3', 'EverSweet Max Cordless (CTW3)'],
  ['k3', 'Pura Air spray (K3)'],
];
const MAC_RE = /^[0-9a-f]{12}$/i;

function reading(e: AdminEntity) {
  if (e.value === null || e.value === undefined || e.value === '') return '—';
  if (e.component === 'binary_sensor') return isOn(e.value) ? 'On' : 'Off';
  if (e.options?.length) return selected(e) || String(e.value);
  return `${String(e.value)}${e.unit ? ` ${e.unit}` : ''}`;
}

function Accessory({
  a,
  parent,
  onChanged,
}: {
  a: BleAccessory;
  parent: Device;
  onChanged: (list?: BleAccessory[]) => void;
}) {
  const { say } = useStore();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [unpair, setUnpair] = useState(false);
  const reachable = parent.online && parent.transport === 'mqtt';
  const sensors = a.entities.filter(
    e => e.component === 'sensor' || e.component === 'binary_sensor',
  );
  const controls = a.entities.filter(
    e => ['switch', 'number', 'select'].includes(e.component) && e.settable,
  );
  const buttons = a.entities.filter(e => e.component === 'button');

  const send = async (e: AdminEntity, value: string) => {
    try {
      await adminApi.bleEntity(a.petkit_id, e.key, value);
      say('ok', `${e.name}: sent to ${a.name} through ${parent.name}.`);
      onChanged();
    } catch (ex) {
      say('err', `${e.name}: ${errText(ex)}`);
      throw ex;
    }
  };
  const poll = async () => {
    setBusy(true);
    try {
      await adminApi.blePoll(a.petkit_id);
      say('ok', `Asked ${parent.name} to read ${a.name} now.`);
      setTimeout(() => onChanged(), 8000);
    } catch (ex) {
      say('err', errText(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ble-acc">
      <div className="row between wrap">
        <div className="row" style={{ minWidth: 0 }}>
          <span className={`dot ${reachable ? 'ok' : 'err'}`} />
          <b className="trunc">{a.serial_number || a.name}</b>
          <span className="chip mono">
            {a.ble_type.toUpperCase()} · #{a.petkit_id}
          </span>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn"
            disabled={busy || !reachable}
            title={reachable ? '' : `${parent.name} must be on MQTT to reach it`}
            onClick={() => void poll()}
          >
            Read now
          </button>
          {buttons.map(b => (
            <button
              key={b.key}
              type="button"
              className="btn"
              disabled={!reachable}
              onClick={() => void send(b, '').catch(() => {})}
            >
              {b.name}
            </button>
          ))}
          <button
            type="button"
            className="btn ghost icon"
            aria-label={`Unpair ${a.name}`}
            onClick={() => setUnpair(true)}
          >
            <Icon name="trash" />
          </button>
        </div>
      </div>
      <dl className="kv">
        <dt>Bluetooth address</dt>
        <dd className="mono">{a.mac}</dd>
        <dt>Last reading</dt>
        <dd>{a.last_seen ? ago(now - a.last_seen) : 'never'}</dd>
        <dt>Poll interval</dt>
        <dd className="mono">{a.interval}s</dd>
        <dt>Scan type</dt>
        <dd className="mono">{a.wire_entry?.type ?? '—'}</dd>
      </dl>
      {a.scan_type_is_guessed && (
        <div className="banner">
          <Icon name="alert" />
          <span>
            The scan type for a {a.ble_type.toUpperCase()} is a guess. If this accessory never
            reports, unpair it and pair again with a different scan type under Advanced.
          </span>
        </div>
      )}
      {sensors.length > 0 && !!a.last_seen && (
        <dl className="kv">
          {sensors.map(e => (
            <div key={e.key} style={{ display: 'contents' }}>
              <dt>{e.name}</dt>
              <dd className="mono">{reading(e)}</dd>
            </div>
          ))}
        </dl>
      )}
      {!a.last_seen && (
        <p className="t3" style={{ margin: 0 }}>
          Nothing reported yet. It only speaks when {parent.name} opens a Bluetooth session to it.
        </p>
      )}
      {controls.length > 0 && (
        <div className="rows">
          {controls.map(e => (
            <div key={e.key} className="set">
              <div className="trunc">{e.name}</div>
              <EntityControl e={e} onSet={v => send(e, v)} />
            </div>
          ))}
        </div>
      )}
      <ConfirmDialog
        skip
        open={unpair}
        setOpen={setUnpair}
        title={`Unpair ${a.serial_number || a.name}?`}
        go="Unpair"
        danger
        onConfirm={async () => {
          const r = await adminApi.bleUnpair(a.petkit_id);
          say('ok', `Unpaired. ${r.note ?? ''}`);
          onChanged();
        }}
      >
        {parent.name} stops scanning for it on its next poll.
      </ConfirmDialog>
    </div>
  );
}

function PairForm({ parent, onDone }: { parent: Device; onDone: (l: BleAccessory[]) => void }) {
  const { say } = useStore();
  const [kind, setKind] = useState('w5');
  const [mac, setMac] = useState('');
  const [secret, setSecret] = useState('');
  const [label, setLabel] = useState('');
  const [pid, setPid] = useState('');
  const [interval, setIntervalS] = useState('240');
  const [scan, setScan] = useState('');
  const [busy, setBusy] = useState(false);
  const macOk = MAC_RE.test(mac.replace(/[^0-9a-f]/gi, ''));
  const submit = async () => {
    setBusy(true);
    try {
      const list = await adminApi.blePair({
        ble_type: kind,
        mac,
        secret,
        serial_number: label,
        link_with: parent.id,
        petkit_id: Number(pid) || 0,
        interval: Number(interval) || 240,
        scan_type: Number(scan) || 0,
      });
      say('ok', `Paired. ${parent.name} picks it up on its next poll.`);
      setMac('');
      setSecret('');
      setLabel('');
      onDone(list);
    } catch (ex) {
      say('err', errText(ex));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="adv">
      <summary>Pair an accessory by hand</summary>
      <p className="t3">
        You need its Bluetooth address and pairing secret, from the accessory itself or PetKit's
        app. A factory-fresh accessory accepts eight zero bytes.
      </p>
      <div className="ble-form">
        <label>
          <span className="t3">Accessory</span>
          <select className="input" value={kind} onChange={e => setKind(e.target.value)}>
            {KINDS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="t3">Bluetooth address</span>
          <input
            className="input mono"
            placeholder="AA:BB:CC:DD:EE:FF"
            value={mac}
            onChange={e => setMac(e.target.value)}
          />
        </label>
        <label>
          <span className="t3">Pairing secret</span>
          <input
            className="input mono"
            placeholder="from the accessory"
            value={secret}
            onChange={e => setSecret(e.target.value)}
          />
        </label>
        <label>
          <span className="t3">Name (optional)</span>
          <input
            className="input"
            placeholder="serial or a label"
            value={label}
            onChange={e => setLabel(e.target.value)}
          />
        </label>
      </div>
      <details className="adv">
        <summary>Advanced</summary>
        <div className="ble-form">
          <label>
            <span className="t3">Identifier</span>
            <input
              className="input mono"
              placeholder="chosen for you"
              inputMode="numeric"
              value={pid}
              onChange={e => setPid(e.target.value)}
            />
          </label>
          <label>
            <span className="t3">Poll interval (s)</span>
            <input
              className="input mono"
              inputMode="numeric"
              value={interval}
              onChange={e => setIntervalS(e.target.value)}
            />
          </label>
          <label>
            <span className="t3">Scan type</span>
            <input
              className="input mono"
              placeholder="default"
              inputMode="numeric"
              value={scan}
              onChange={e => setScan(e.target.value)}
            />
          </label>
        </div>
      </details>
      <div className="row" style={{ marginTop: 10 }}>
        <button
          type="button"
          className="btn"
          disabled={busy || !macOk}
          onClick={() => void submit()}
        >
          Pair accessory
        </button>
        {mac && !macOk && <span className="t3">The address needs 12 hex digits.</span>}
      </div>
    </details>
  );
}

export function BlePanel({ dev }: { dev: Device }) {
  const { say } = useStore();
  const [list, setList] = useState<BleAccessory[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [ask, setAsk] = useState(false);
  const load = useCallback((fresh?: BleAccessory[]) => {
    if (fresh) return setList(fresh);
    adminApi.ble().then(
      l => (setList(l), setErr(null)),
      e => setErr(errText(e)),
    );
  }, []);
  useEffect(() => load(), [load]);
  const mine = (list ?? []).filter(a => a.link_with === dev.id);

  return (
    <section className="panel" aria-label="Bluetooth accessories">
      <div className="panel-head">
        <h2>Bluetooth accessories</h2>
        <button type="button" className="btn" disabled={importing} onClick={() => setAsk(true)}>
          {importing ? 'Asking PetKit…' : 'Import from PetKit'}
        </button>
      </div>
      <div className="panel-body stack" style={{ gap: 12 }}>
        <p className="t3" style={{ margin: 0 }}>
          A fountain or Pura Air spray with no network of its own, relayed over Bluetooth by{' '}
          {dev.name}.
          {dev.transport !== 'mqtt' && ' It is reachable only while this device is on MQTT.'}
        </p>
        {err ? (
          <div className="t2">{err}</div>
        ) : list === null ? (
          <div className="skeleton">Loading…</div>
        ) : mine.length === 0 ? (
          <div className="t2">Nothing paired.</div>
        ) : (
          mine.map(a => <Accessory key={a.petkit_id} a={a} parent={dev} onChanged={load} />)
        )}
        <PairForm parent={dev} onDone={load} />
      </div>
      <ConfirmDialog
        skip
        open={ask}
        setOpen={setAsk}
        title="Import accessories from PetKit?"
        go="Ask PetKit"
        onConfirm={async () => {
          setImporting(true);
          try {
            const r = await adminApi.bleImport(dev.id);
            const skipped = r.results.filter(
              x => !['imported', 'updated', 'unchanged'].includes(x.outcome),
            );
            say(
              skipped.length ? 'warn' : 'ok',
              (r.imported
                ? `Imported ${r.imported} accessor${r.imported === 1 ? 'y' : 'ies'}.`
                : 'Nothing new to import.') +
                (skipped.length
                  ? ` ${skipped.length} skipped: ${skipped.map(x => x.outcome).join('; ')}`
                  : ''),
            );
            load(r.accessories);
          } finally {
            setImporting(false);
          }
        }}
      >
        One request to PetKit, signed as {dev.name}, asking which accessories it owns. Their
        Bluetooth addresses and pairing secrets are copied here. Nothing else is sent.
      </ConfirmDialog>
    </section>
  );
}
