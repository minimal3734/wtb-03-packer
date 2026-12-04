// MIDI Sample Dump Standard (PCM16) for the Machinedrum UW, see
// tools/sds_pcm.py and scripts/upload_wtb_02_packs.py (exchange) of the
// Machinedrum Development lab. Encoding is byte-identical to the Python tools.

export const ACK = 0x7f, NAK = 0x7e, CANCEL = 0x7d, WAIT = 0x7c;

function field(v) { return [v & 127, (v >> 7) & 127, (v >> 14) & 127]; }

// values: Int16Array/Array PCM16; slot 0-based. Returns array of Uint8Array.
export function sdsMessages(values, slot = 0, rate = 32000) {
  if (!values.length || values.length >= 2 ** 21 || slot < 0 || slot >= 48) throw new Error('SDS: Größe oder Slot ungültig.');
  const n = values.length;
  const messages = [Uint8Array.from([240, 126, 0, 1, slot, 0, 16, ...field(Math.round(1e9 / rate)),
    ...field(n), ...field(0), ...field(n - 1), 127, 247])];
  for (let first = 0; first < n; first += 40) {
    const packet = [240, 126, 0, 2, (first / 40) & 127];
    for (let i = 0; i < 40; i++) {
      const v = first + i < n ? values[first + i] : 0;
      if (v < -32768 || v > 32767 || !Number.isInteger(v)) throw new Error('Kein PCM16.');
      const word = (v + 32768) << 5;
      packet.push((word >> 14) & 127, (word >> 7) & 127, word & 127);
    }
    let x = 0;
    for (const b of packet.slice(1)) x ^= b;
    packet.push(x, 247);
    messages.push(Uint8Array.from(packet));
  }
  return messages;
}

export function concat(messages) {
  const out = new Uint8Array(messages.reduce((a, m) => a + m.length, 0));
  let at = 0;
  for (const m of messages) { out.set(m, at); at += m.length; }
  return out;
}

// Split a .syx file into its SysEx messages (F0 ... F7).
export function splitSysex(bytes) {
  const out = [];
  let start = -1;
  bytes.forEach((b, i) => {
    if (b === 0xf0) start = i;
    else if (b === 0xf7 && start >= 0) { out.push(bytes.slice(start, i + 1)); start = -1; }
  });
  return out;
}

// Decode and validate an SDS file of this encoder's shape. Returns {slot, pcm}.
export function decodeSds(bytes) {
  const msgs = splitSysex(bytes);
  const h = msgs[0];
  if (!h || h.length !== 21 || h[0] !== 240 || h[1] !== 126 || h[3] !== 1 || h[6] !== 16 || h[19] !== 127)
    throw new Error('Kein PCM16-SDS-Header.');
  const num = at => h[at] | (h[at + 1] << 7) | (h[at + 2] << 14);
  const length = num(10), count = Math.ceil(length / 40);
  if (msgs.length !== 1 + count) throw new Error('SDS-Paketanzahl passt nicht zur Länge.');
  const pcm = new Int16Array(length);
  for (let i = 0; i < count; i++) {
    const p = msgs[1 + i];
    if (p.length !== 127 || p[3] !== 2 || p[4] !== (i & 127)) throw new Error('SDS-Paketfolge fehlerhaft.');
    let x = 0;
    for (let j = 1; j < 126; j++) x ^= p[j];
    if (x) throw new Error('SDS-Prüfsumme fehlerhaft.');
    for (let k = 0; k < 40 && i * 40 + k < length; k++) {
      const v = (p[5 + 3 * k] << 14) | (p[6 + 3 * k] << 7) | p[7 + 3 * k];
      pcm[i * 40 + k] = (v >> 5) - 32768;
    }
  }
  return { slot: h[4], pcm };
}

// Handshake sender.
// transport: { send(Uint8Array), subscribe(cb) -> unsubscribe }
// opts: timeout (ms, per reply), waitTimeout (ms after WAIT), retries (resends
// after NAK or silence), onProgress(i, total, event), signal (AbortSignal).
// Rules: ACK with matching packet number continues; NAK resends (bounded);
// WAIT extends the deadline without resending; CANCEL aborts; replies with
// other numbers, other device IDs or other shapes are ignored. Silence after a
// WAIT is an error without resend (could duplicate data). The final packet
// needs its ACK as well.
export async function sendSds(messages, transport, opts = {}) {
  const { timeout = 5000, waitTimeout = 300000, retries = 2, onProgress = () => {}, signal = null, deviceId = 0 } = opts;
  const queue = [];
  let wake = null;
  const unsubscribe = transport.subscribe(m => { queue.push(m); if (wake) wake(); });
  const log = [];
  const next = until => new Promise(resolve => {
    if (queue.length) return resolve(queue.shift());
    const left = until - performance.now();
    if (left <= 0) return resolve(null);
    const timer = setTimeout(() => { wake = null; resolve(null); }, left);
    const onAbort = () => { clearTimeout(timer); wake = null; resolve('abort'); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    wake = () => { clearTimeout(timer); wake = null; if (signal) signal.removeEventListener('abort', onAbort); resolve(queue.shift()); };
  });
  try {
    for (let i = 0; i < messages.length; i++) {
      const seq = i === 0 ? 0 : (i - 1) & 127;
      let done = false;
      for (let attempt = 0; attempt <= retries && !done; attempt++) {
        if (signal && signal.aborted) throw abort(transport, deviceId, seq);
        transport.send(messages[i]);
        const event = { packet: i, seq, attempt, replies: 0, waits: 0, result: null };
        log.push(event);
        let deadline = performance.now() + timeout, nak = false;
        while (!nak) {
          const m = await next(deadline);
          if (m === 'abort') throw abort(transport, deviceId, seq);
          if (m === null) break;
          event.replies++;
          if (m.length !== 6 || m[0] !== 240 || m[1] !== 126 || m[2] !== deviceId || m[5] !== 247 || m[4] !== seq) continue;
          if (m[3] === ACK) { event.result = 'ACK'; done = true; break; }
          if (m[3] === NAK) nak = true;
          else if (m[3] === CANCEL) { event.result = 'CANCEL'; throw new Error(`Gerät hat bei Paket ${i} abgebrochen (CANCEL).`); }
          else if (m[3] === WAIT) { event.waits++; deadline = performance.now() + waitTimeout; }
        }
        if (done) break;
        event.result = nak ? 'NAK' : 'timeout';
        if (!nak && event.waits) break;
      }
      if (!done) throw new Error(`Kein ACK für Paket ${i} (Nummer ${seq}).`);
      onProgress(i + 1, messages.length, log[log.length - 1]);
    }
    return log;
  } finally {
    unsubscribe();
  }
}

function abort(transport, deviceId, seq) {
  transport.send(Uint8Array.from([240, 126, deviceId, CANCEL, seq, 247]));
  return new Error('Übertragung abgebrochen.');
}
