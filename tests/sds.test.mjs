import test from 'node:test';
import assert from 'node:assert/strict';
import { sdsMessages, concat, decodeSds, splitSysex, sendSds, ACK, NAK, WAIT, CANCEL } from '../js/sds.js';

const reply = (code, seq, dev = 0) => Uint8Array.from([240, 126, dev, code, seq, 247]);
const seqOf = (i) => (i === 0 ? 0 : (i - 1) & 127);

// Scripted device: script(sendIndex, message) -> list of [delayMs, reply].
function device(script) {
  const sent = [], subs = new Set();
  return {
    sent,
    transport: {
      send(m) {
        sent.push(m);
        for (const [delay, r] of script(sent.length - 1, m) || []) setTimeout(() => { for (const cb of subs) cb(r); }, delay);
      },
      subscribe(cb) { subs.add(cb); return () => subs.delete(cb); },
    },
  };
}
const fast = { timeout: 40, waitTimeout: 150, retries: 2 };
const pcm = Int16Array.from({ length: 200 }, (_, i) => ((i * 977) % 65536) - 32768);
const msgs = sdsMessages(pcm, 3);
// Packet number of the k-th distinct message sent (by identity).
const ackAll = (i, m) => [[2, reply(ACK, seqOf(msgs.indexOf(m)))]];

test('encode/decode roundtrip and corruption detected', () => {
  assert.equal(msgs.length, 1 + 5);
  const bytes = concat(msgs);
  assert.deepEqual(decodeSds(bytes), { slot: 3, pcm });
  assert.equal(splitSysex(bytes).length, msgs.length);
  const bad = bytes.slice(); bad[21 + 10] ^= 1;
  assert.throws(() => decodeSds(bad), /Prüfsumme/);
  const short = bytes.slice(0, bytes.length - 127);
  assert.throws(() => decodeSds(short), /Paketanzahl/);
});

test('ACK for every packet including the final one', async () => {
  const d = device(ackAll);
  const log = await sendSds(msgs, d.transport, fast);
  assert.equal(d.sent.length, msgs.length);
  assert.ok(log.every(e => e.result === 'ACK'));
});

test('missing final ACK is an error', async () => {
  const d = device((i, m) => (msgs.indexOf(m) === msgs.length - 1 ? [] : ackAll(i, m)));
  await assert.rejects(sendSds(msgs, d.transport, fast), /Kein ACK für Paket 5/);
  assert.equal(d.sent.length, msgs.length + 2); // final packet sent 1 + 2 retries
});

test('WAIT extends the deadline without resending', async () => {
  const d = device((i, m) => (msgs.indexOf(m) === 0 ? [[2, reply(WAIT, 0)], [100, reply(ACK, 0)]] : ackAll(i, m)));
  const log = await sendSds(msgs, d.transport, fast);
  assert.equal(d.sent.length, msgs.length);
  assert.equal(log[0].waits, 1);
});

test('silence after WAIT fails without resend', async () => {
  const d = device((i, m) => (msgs.indexOf(m) === 2 ? [[2, reply(WAIT, 1)]] : ackAll(i, m)));
  await assert.rejects(sendSds(msgs, d.transport, fast), /Kein ACK für Paket 2/);
  assert.equal(d.sent.filter(m => m === msgs[2]).length, 1);
});

test('NAK resends, foreign replies are ignored', async () => {
  let naks = 0;
  const d = device((i, m) => {
    const k = msgs.indexOf(m);
    if (k === 1 && naks++ === 0)
      return [[1, reply(ACK, 7)], [2, reply(ACK, 0, 5)], [3, Uint8Array.from([240, 126, 0, ACK, 0])],
              [4, Uint8Array.from([240, 1, 2, 247])], [5, reply(NAK, 0)]];
    return ackAll(i, m);
  });
  const log = await sendSds(msgs, d.transport, fast);
  assert.equal(d.sent.filter(m => m === msgs[1]).length, 2);
  assert.equal(log.find(e => e.packet === 1 && e.attempt === 0).result, 'NAK');
});

test('foreign ACKs alone do not satisfy a packet', async () => {
  const d = device((i, m) => (msgs.indexOf(m) === 0 ? [[2, reply(ACK, 1)], [3, reply(ACK, 0, 9)]] : ackAll(i, m)));
  await assert.rejects(sendSds(msgs, d.transport, fast), /Paket 0/);
  assert.equal(d.sent.length, 3);
});

test('silence: bounded retries then timeout', async () => {
  const d = device(() => []);
  await assert.rejects(sendSds(msgs, d.transport, fast), /Kein ACK/);
  assert.equal(d.sent.length, 3);
});

test('CANCEL from the device aborts', async () => {
  const d = device((i, m) => (msgs.indexOf(m) === 3 ? [[2, reply(CANCEL, 2)]] : ackAll(i, m)));
  await assert.rejects(sendSds(msgs, d.transport, fast), /CANCEL/);
  assert.equal(d.sent.length, 4);
});

test('user abort sends CANCEL', async () => {
  const ctrl = new AbortController();
  const d = device((i, m) => (msgs.indexOf(m) === 2 ? (setTimeout(() => ctrl.abort(), 5), []) : ackAll(i, m)));
  await assert.rejects(sendSds(msgs, d.transport, { ...fast, signal: ctrl.signal }), /abgebrochen/);
  const last = d.sent[d.sent.length - 1];
  assert.deepEqual([...last], [240, 126, 0, CANCEL, 1, 247]);
});

test('packet numbers wrap at 128', () => {
  const big = sdsMessages(new Int16Array(40 * 130), 0);
  assert.equal(big[129][4], 128 & 127);
  assert.equal(seqOf(129), 0);
});
