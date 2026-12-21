// BLE provisioning over Web Bluetooth, ported line for line from the Admin
// Console's static/js/provision.js. The protocol and its timings came from
// captures of PetKit's own app and were confirmed on hardware, so this file
// changes how it reports (a `log` callback instead of the DOM) and nothing else.
// Keep the two in step: a fix found here belongs there too.
//
// TWO protocols, because PetKit uses two chips. Which one a device speaks is
// decided by asking it, not by a model table: connect, then look for whichever
// GATT service it exposes.
// 1. PetKit Ingenic devices (T5/T6/T7/D4H/D4SH/W7H): framed JSON written to
//    0xAAA2, answered on 0xAAA1.
// 2. PetKit ESP32 devices (T4, D4): PetKit JSON carried as custom data on
//    service 0xFFFF, write 0xFF01, notify 0xFF02.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;
type Log = (line: string) => void;

const BLE_SERVICE = '0000aaa0-0000-1000-8000-00805f9b34fb';
const BLE_TX = '0000aaa1-0000-1000-8000-00805f9b34fb';
const BLE_RX = '0000aaa2-0000-1000-8000-00805f9b34fb';

const BLUFI_SERVICE = '0000ffff-0000-1000-8000-00805f9b34fb';
const BLUFI_P2E = '0000ff01-0000-1000-8000-00805f9b34fb'; // app -> device, write
const BLUFI_E2P = '0000ff02-0000-1000-8000-00805f9b34fb'; // device -> app, notify
export const BLUFI_TYPE_DATA = 0x01;
export const BLUFI_DATA_CUSTOM = 0x13;
export const BLUFI_FC_FRAG = 0x10;
// Read, never sent: a device that fails at the BLUFI layer says so in one of
// these two. Values from ESP-IDF's own `btc_blufi_prf.h`.
const BLUFI_DATA_WIFI_REP = 0x0f;
const BLUFI_DATA_ERROR_INFO = 0x12;
// PetKit's ESP32 firmware receives custom data in 12-byte JSON chunks.
const BLUFI_FRAG_LEN = 12;
// Timeouts from real captures. Observed worst cases:
// 110 reply 161 ms, 151 ack 270 ms, credentials-ack to state 7 ~11 s
// (to state 10, which we do not wait for, 114 s).
const T_IDENT = 5000;
const T_ACK = 10000;
const T_JOIN = 120000;

/** Advertised-name prefixes of BLE-only accessories, which have no WiFi. */
const BLE_ACCESSORY_PREFIXES = [
  'Petkit_W5',
  'Petkit_W4X',
  'Petkit_CTW2',
  'Petkit_CTW3',
  'Petkit_K2',
  'Petkit_K3',
];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Why provisioning cannot run on this page, or '' when it can. Secure context first:
 *  on plain HTTP the browser hides `navigator.bluetooth` entirely, so testing for
 *  the API first blames the browser for what is the page's fault. */
export function provisionBlocker(): string {
  if (!window.isSecureContext)
    return 'Web Bluetooth only works on a secure (HTTPS) page, and this one is plain HTTP.';
  if (!(navigator as any).bluetooth?.requestDevice)
    return 'This browser has no Web Bluetooth. Use Chrome or Edge, on desktop or Android. Safari and iOS cannot provision.';
  return '';
}

/** Advisory only: the page works, the URL is just one some hardware cannot use. */
export function provisionUrlWarnings(value: string): string[] {
  const out: string[] = [];
  if (/\.local(?=[:/]|$)/i.test(value || ''))
    out.push(
      'The server URL uses a .local mDNS host, which most PetKit devices cannot resolve. Use an IP address instead.',
    );
  try {
    const u = new URL(value);
    const port = u.port || (u.protocol === 'http:' ? '80' : u.protocol === 'https:' ? '443' : '');
    if (port && port !== '80')
      out.push(
        'ESP32 devices such as the T4 and D4 need the API server on port 80; provisioning them fails with this URL.',
      );
  } catch {
    /* the field may still be half-typed */
  }
  return out;
}

function blufiFrame(seq: number, data: Uint8Array, frag: boolean, totalLen: number) {
  const head = [
    BLUFI_TYPE_DATA | (BLUFI_DATA_CUSTOM << 2),
    frag ? BLUFI_FC_FRAG : 0x00,
    seq & 0xff,
    frag ? data.length + 2 : data.length,
  ];
  const body = frag ? [totalLen & 0xff, (totalLen >> 8) & 0xff, ...data] : [...data];
  return new Uint8Array([...head, ...body]);
}

export async function blufiSend(
  write: (b: Uint8Array) => Promise<unknown>,
  ctr: { seq: number },
  data: Uint8Array | number[],
) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length <= BLUFI_FRAG_LEN) {
    await write(blufiFrame(ctr.seq++, bytes, false, 0));
    return;
  }
  for (let off = 0; off < bytes.length; off += BLUFI_FRAG_LEN) {
    const chunk = bytes.slice(off, off + BLUFI_FRAG_LEN);
    // `total_len` is what REMAINS including this chunk, which is what the
    // device reassembles against, not the length of the whole message.
    const remaining = bytes.length - off;
    const last = off + BLUFI_FRAG_LEN >= bytes.length;
    await write(blufiFrame(ctr.seq++, chunk, !last, remaining));
  }
}

/** One notification from 0xFF02, explained; any PetKit document lands in ctx.replies. */
export function blufiExplain(
  view: DataView | Uint8Array,
  ctx: { frag: Uint8Array[]; replies: Record<number, Json> },
) {
  const b = pkBytes(view);
  if (b.length < 4) return 'short frame (' + b.length + 'B)';
  const pktType = b[0] & 0x03;
  const subtype = b[0] >> 2;
  const fc = b[1];
  let data = b.slice(4, 4 + b[3]);

  if (pktType === BLUFI_TYPE_DATA && subtype === BLUFI_DATA_CUSTOM) {
    if (fc & BLUFI_FC_FRAG) {
      ctx.frag.push(data.slice(2));
      return 'custom data, partial (' + (data.length - 2) + 'B)';
    }
    ctx.frag.push(data);
    const whole = ctx.frag.reduce<number[]>((all, part) => all.concat([...part]), []);
    ctx.frag.length = 0;
    data = new Uint8Array(whole);
    const msg = pkParse(data);
    if (!msg || msg.key === undefined) {
      return 'custom data, not a PetKit document: ' + new TextDecoder().decode(data);
    }
    ctx.replies[msg.key] = msg.payload || {};
    return 'key ' + msg.key + ' ' + JSON.stringify(msg.payload || {});
  }
  if (pktType === BLUFI_TYPE_DATA && subtype === BLUFI_DATA_WIFI_REP) {
    // opmode, sta_conn_state, softap_conn_num, then TLVs
    return 'wifi status: ' + (data[1] === 0 ? 'CONNECTED' : 'not connected (' + data[1] + ')');
  }
  if (pktType === BLUFI_TYPE_DATA && subtype === BLUFI_DATA_ERROR_INFO) {
    return 'BLUFI error report, code ' + data[0];
  }
  return 'ignored ESP32 packet type ' + pktType + ' subtype 0x' + subtype.toString(16);
}

type Cfg = { ssid: string; pwd: string; language: string; payload: Json };

async function provisionBlufi(service: any, cfg: Cfg, plog: Log): Promise<boolean> {
  const p2e = await service.getCharacteristic(BLUFI_P2E);
  const e2p = await service.getCharacteristic(BLUFI_E2P);

  const ctx = { frag: [] as Uint8Array[], replies: {} as Record<number, Json> };
  await e2p.startNotifications();
  e2p.addEventListener('characteristicvaluechanged', (ev: any) => {
    plog('device: ' + blufiExplain(ev.target.value, ctx));
  });

  const write = p2e.writeValueWithResponse
    ? p2e.writeValueWithResponse.bind(p2e)
    : p2e.writeValue.bind(p2e);
  const ctr = { seq: 0 };
  const enc = new TextEncoder();

  const send = async (obj: Json) => {
    const custom = JSON.stringify(obj);
    plog('ESP32: key ' + obj.key + ' custom data (' + enc.encode(custom).length + ' bytes)');
    await blufiSend(write, ctr, enc.encode(custom));
  };
  let live = true;
  if (service.device) {
    service.device.addEventListener('gattserverdisconnected', () => {
      live = false;
    });
  }
  const until = (ms: number) => {
    const end = Date.now() + ms;
    return () => live && Date.now() < end;
  };

  plog('asking the device who it is (key 110)…');
  await send({ key: 110 });
  await sleep(2000);
  if (live && !ctx.replies[110]) {
    plog('no identity reply yet — retrying key 110 once…');
    await send({ key: 110 });
  }
  const identing = until(T_IDENT);
  while (identing() && !ctx.replies[110]) await sleep(250);
  if (!ctx.replies[110]) {
    plog(
      live
        ? 'timed out waiting for the device identity.'
        : 'the device disconnected before identifying itself.',
    );
    return false;
  }

  plog('sending Wi-Fi credentials and server address (key 151)…');
  await send({ key: 151, payload: cfg.payload });
  const acking = until(T_ACK);
  while (acking() && !(ctx.replies[151] && ctx.replies[151].state === 1)) {
    if (pkJoinFailed(ctx.replies[151])) {
      plog('the device refused the credentials: ' + pkJoinState(ctx.replies[151]));
      return false;
    }
    await sleep(250);
  }
  if (!(ctx.replies[151] && ctx.replies[151].state === 1)) {
    plog(
      live
        ? 'timed out waiting for the device to accept the credentials.'
        : 'the device disconnected before accepting the credentials.',
    );
    return false;
  }

  plog('credentials accepted — waiting for the device to join the network…');
  await send({ key: 112 });
  let shown: unknown = null;
  let askedWifiDetails = false;
  let sentLanguage = false;
  const joining = until(T_JOIN);
  while (joining()) {
    await sleep(1000);
    const state = (ctx.replies[112] || {}).state;
    if (state !== shown) {
      shown = state;
      plog('device: ' + pkJoinState(ctx.replies[112]));
      if (pkJoinWarn(ctx.replies[112])) {
        plog(
          'warning: the device reported a wrong Wi-Fi password. Seen on ESP32 to ' +
            'recover and join with unchanged credentials, so this is not treated as ' +
            'fatal — still waiting.',
        );
      }
    }
    if (pkJoinFailed(ctx.replies[112])) {
      plog('the device gave up: ' + pkJoinState(ctx.replies[112]));
      return false;
    }
    if (pkJoined(ctx.replies[112])) {
      if (!sentLanguage) {
        sentLanguage = true;
        await send({ key: 114, payload: { language: cfg.language } });
      }
      plog('device joined — sending completion (key 101)…');
      await send({ key: 101 });
      return true;
    }
    if (state === 6 && !askedWifiDetails) {
      askedWifiDetails = true;
      await send({ key: 111 });
    } else {
      await send({ key: 112 });
    }
  }
  plog(
    (live
      ? 'timed out waiting for the device to join (last status: '
      : 'the device disconnected before joining (last status: ') +
      pkJoinState(ctx.replies[112]) +
      ').',
  );
  return false;
}

// PetKit Ingenic provisioning (0xAAA0): both directions use the FA FC FD 46
// envelope, type 0x18 for app writes and type 0x13 on notifications. The
// length field includes the JSON plus the two CRC bytes.
const PK_MAGIC = [0xfa, 0xfc, 0xfd, 0x46];
const PK_TAIL = 0xfb;
const PK_TYPE_OUT = 0x18;

/** CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, xorout 0. */
export function pkCrc16(bytes: Uint8Array | number[]) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

/** Wrap one JSON object in the framed envelope. */
export function pkFrame(seq: number, obj: Json) {
  const json = new TextEncoder().encode(JSON.stringify(obj));
  const crc = pkCrc16(json);
  const len = json.length + 2;
  return new Uint8Array([
    ...PK_MAGIC,
    PK_TYPE_OUT,
    seq & 0xff,
    len & 0xff,
    (len >> 8) & 0xff,
    ...json,
    crc & 0xff,
    (crc >> 8) & 0xff,
    PK_TAIL,
  ]);
}

// Key 112 is the join report; the table is PetKit's app's own
// (`BleDeviceBindProgressPresenter`, 13.8.1).
export const PK_JOIN_STATES: Record<number, string> = {
  0: 'starting',
  1: 'looking for the network',
  2: 'connecting to the network',
  3: 'the Wi-Fi password is wrong',
  4: 'that Wi-Fi network was not found',
  5: 'could not connect to the Wi-Fi',
  6: 'on Wi-Fi, connecting to the server',
  7: 'connected to the server',
  8: 'could not connect to the server',
  9: 'connecting to MQTT',
  10: 'online',
};
const PK_JOIN_FAILED = [4, 5, 8];
const PK_JOIN_WARN = [3];
const PK_JOIN_DONE = [7, 10];

const pkJoined = (p?: Json) => !!p && PK_JOIN_DONE.includes(p.state);
const pkJoinFailed = (p?: Json) => !!p && PK_JOIN_FAILED.includes(p.state);
const pkJoinWarn = (p?: Json) => !!p && PK_JOIN_WARN.includes(p.state);
function pkJoinState(p?: Json) {
  if (!p || p.state === undefined) return 'never reported';
  const base = PK_JOIN_STATES[p.state] || 'state ' + p.state;
  return p.code !== undefined ? base + ' (code ' + p.code + ')' : base;
}

/** A DataView's own bytes, never its whole underlying buffer. */
export function pkBytes(view: DataView | Uint8Array | ArrayBuffer): Uint8Array {
  if (view instanceof Uint8Array) return view;
  if (view instanceof ArrayBuffer) return new Uint8Array(view);
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/** Parse one inbound reply: the framed envelope, or bare JSON. Null when neither. */
export function pkParse(view: DataView | Uint8Array): Json | null {
  const u = pkBytes(view);
  if (u.length >= 11 && u[0] === 0xfa && u[1] === 0xfc && u[2] === 0xfd && u[3] === 0x46) {
    const len = u[6] | (u[7] << 8);
    // len includes the trailing CRC; try that first, then fall back to
    // stripping the 8-byte header and the crc16 + tail (3 bytes).
    for (const end of [8 + len - 2, u.length - 3]) {
      try {
        return JSON.parse(new TextDecoder().decode(u.slice(8, end)));
      } catch {
        /* try next */
      }
    }
    return null;
  }
  try {
    return JSON.parse(new TextDecoder().decode(u));
  } catch {
    return null;
  }
}

async function provisionPetkit(service: any, cfg: Cfg, plog: Log): Promise<boolean> {
  const chars: any[] = await service.getCharacteristics();
  const byUuid = (uuid: string) => chars.find(c => c.uuid === uuid);
  const tx =
    byUuid(BLE_TX) ||
    chars.find(c => c.properties && (c.properties.notify || c.properties.indicate));
  const rx =
    byUuid(BLE_RX) ||
    chars.find(c => c.properties && (c.properties.writeWithoutResponse || c.properties.write));
  if (!tx || !rx) {
    plog(
      'could not find PetKit write/notify characteristics. Seen: ' +
        chars
          .map(c => {
            const p = c.properties || {};
            return (
              c.uuid +
              ' [' +
              ['notify', 'indicate', 'writeWithoutResponse', 'write'].filter(k => p[k]).join(',') +
              ']'
            );
          })
          .join(', '),
    );
    return false;
  }
  plog('PetKit notify: ' + tx.uuid);
  plog('PetKit write: ' + rx.uuid);

  const replies: Record<number, Json> = {};
  tx.addEventListener('characteristicvaluechanged', (ev: any) => {
    const msg = pkParse(ev.target.value);
    if (!msg) return;
    replies[msg.key] = msg.payload || {};
    plog('device: key ' + msg.key + ' ' + JSON.stringify(msg.payload || {}));
  });
  await tx.startNotifications();

  const write = async (frame: Uint8Array) => {
    if (rx.writeValueWithResponse) await rx.writeValueWithResponse(frame);
    else await rx.writeValue(frame);
  };
  let seq = 0;
  const send = async (obj: Json) => {
    await write(pkFrame(seq++, obj));
  };

  plog('asking the device who it is (key 110)…');
  await send({ key: 110 });
  for (let i = 0; i < 20 && !replies[110]; i++) await sleep(250);
  if (!replies[110]) {
    plog('no identity reply yet — retrying key 110 once…');
    await send({ key: 110 });
    for (let i = 0; i < 20 && !replies[110]; i++) await sleep(250);
  }
  if (!replies[110]) {
    plog('the device never answered — make sure it is still in pairing mode.');
    return false;
  }
  // Inter-step delays transcribed from captures of the official app, each
  // confirmed across two sessions:
  //   1045  key 110 reply -> key 151 write        (1.054 s, 1.048 s)
  //   3340  key 151 ack   -> first key 112 poll   (3.344 s, 3.342 s)
  //   5780  first state 10 -> confirming 112 poll (5.879 s, 5.792 s)
  //   1030  confirmed 10  -> key 101              (1.101 s, 1.038 s)
  // Do not round these.
  await sleep(1045);

  plog('sending Wi-Fi credentials and server address (key 151)…');
  await send({ key: 151, payload: cfg.payload });
  for (let i = 0; i < 20 && !(replies[151] && replies[151].state === 1); i++) await sleep(250);
  if (!(replies[151] && replies[151].state === 1)) {
    plog('the device did not accept the credentials (no state:1).');
    return false;
  }

  plog('credentials accepted — waiting for the device to join the network…');
  let shown: unknown = null;
  for (let i = 0; i < 25; i++) {
    await sleep(i === 0 ? 3340 : 3000);
    await send({ key: 112 });
    const state = (replies[112] || {}).state;
    if (state !== shown) {
      shown = state;
      plog('device: ' + pkJoinState(replies[112]));
      if (pkJoinWarn(replies[112])) {
        plog(
          'warning: the device reported a wrong Wi-Fi password. Seen on ESP32 to ' +
            'recover and join with unchanged credentials, so this is not treated as ' +
            'fatal — still waiting.',
        );
      }
    }
    if (pkJoined(replies[112])) {
      await sleep(5780);
      await send({ key: 112 });
      await sleep(1030);
      if (pkJoined(replies[112])) {
        plog('device joined — sending completion (key 101)…');
        await send({ key: 101 });
        return true;
      }
    }
    if (pkJoinFailed(replies[112])) {
      plog('the device gave up: ' + pkJoinState(replies[112]));
      return false;
    }
  }
  // Took the credentials, never reported joining, never reported failing.
  plog(
    'the device did not report joining within 25s (last status: ' +
      pkJoinState(replies[112]) +
      '). It may still get there on its own — watch the device list.',
  );
  return true;
}

export type ProvisionResult = 'provisioned' | 'unanswered' | 'accessory' | 'unknown';

/**
 * Pick a device, connect, and send it Wi-Fi + server. `timezone` is hours east
 * of UTC (the value the device stores and runs its clock on); `locale` goes out
 * as the browser's time zone NAME, as PetKit's app sends it.
 */
export async function provision(
  opts: { ssid: string; pwd: string; server: string; timezone: number },
  plog: Log,
  status: (s: string) => void,
): Promise<ProvisionResult> {
  let gatt: any = null;
  try {
    status('Choose the device in the browser’s Bluetooth dialog…');
    const device = await (navigator as any).bluetooth.requestDevice({
      filters: [{ namePrefix: 'Petkit' }],
      optionalServices: [BLE_SERVICE, BLUFI_SERVICE],
    });
    const name: string = device.name || device.id || '';
    plog('selected: ' + name);
    if (BLE_ACCESSORY_PREFIXES.some(p => name.startsWith(p))) {
      plog(
        name +
          ' is a Bluetooth-only accessory, with no Wi-Fi to configure. Pair it instead under ' +
          'the Settings tab of the litter box or feeder that will relay for it.',
      );
      return 'accessory';
    }
    status('Connecting…');
    gatt = await device.gatt.connect();
    const zoneName = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const language = (navigator.language || 'en_US').replace('-', '_');
    // The app's key-151 payload, field for field (PetKit 13.8.1): `hide` is the
    // constant 1, and the offset goes out as a string of hours.
    const cfg: Cfg = {
      ssid: opts.ssid,
      pwd: opts.pwd,
      language,
      payload: {
        ssid: opts.ssid,
        pwd: opts.pwd,
        hide: 1,
        locale: zoneName,
        timezone: opts.timezone.toFixed(1),
        apiServers: [opts.server],
        ipServers: [opts.server],
      },
    };
    // Ask for each service BY NAME, never with getPrimaryServices(): the
    // enumeration lists only what the browser has cached, and a D4SH that
    // provisions through getPrimaryService(BLE_SERVICE) can be missing from it.
    const open = async (uuid: string) => {
      try {
        return await gatt.getPrimaryService(uuid);
      } catch {
        return null;
      }
    };
    status('Sending…');
    const petkit = await open(BLE_SERVICE);
    const blufi = petkit ? null : await open(BLUFI_SERVICE);
    let heard: boolean;
    if (petkit) {
      plog('protocol: PetKit (0xAAA0)');
      heard = await provisionPetkit(petkit, cfg, plog);
    } else if (blufi) {
      plog('protocol: BLUFI (0xFFFF)');
      heard = await provisionBlufi(blufi, cfg, plog);
    } else {
      let seen: string[] = [];
      try {
        seen = (await gatt.getPrimaryServices()).map((x: any) => x.uuid);
      } catch (e) {
        seen = ['(could not be listed: ' + (e as Error).name + ')'];
      }
      plog(
        "This device answered to neither PetKit's provisioning service (0xAAA0) " +
          'nor PetKit ESP32 provisioning (0xFFFF). Older models such as the Feeder Mini ' +
          'have no Bluetooth setup and are pointed here with a DNS redirect instead. ' +
          'Services seen: ' +
          seen.join(', '),
      );
      return 'unknown';
    }
    if (!heard)
      plog(
        'The payload was written and acknowledged at the Bluetooth level, but the device ' +
          'said nothing back. It may still join; if it does not, this log is what to report.',
      );
    return heard ? 'provisioned' : 'unanswered';
  } catch (err) {
    const e = err as Error;
    const map: Record<string, string> = {
      NotFoundError: 'No device selected. Make sure it is in pairing mode.',
      SecurityError: 'Bluetooth is blocked; the page must be HTTPS.',
      NotAllowedError: 'Permission denied. Allow Bluetooth for the browser in your OS settings.',
    };
    plog('ERROR ' + e.name + ': ' + e.message);
    throw new Error(map[e.name] || `${e.name}: ${e.message}`);
  } finally {
    try {
      gatt?.disconnect();
    } catch {
      /* already gone */
    }
  }
}
