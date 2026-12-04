import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../js/pack.js';
import { wtb03Periods, pitchHz } from '../js/synth.js';

const table = (frames, seed) => Int16Array.from({ length: frames * 256 }, (_, i) => ((i * 7919 + seed * 104729) % 60001) - 30000);

test('pack/unpack with gaps', () => {
  const tables = [table(3, 1), null, table(128, 2), table(1, 3), null, null, table(7, 4), null];
  const v = P.pack(tables);
  assert.equal(v.length, 256 * (1 + 3 + 128 + 1 + 7));
  assert.deepEqual(P.decodeHeader(v), [3, 0, 128, 1, 0, 0, 7, 0]);
  assert.deepEqual(P.unpack(v).map(t => t && [...t]), tables.map(t => t && [...t]));
});

test('header matches the Python reference layout', () => {
  // Python: wtb3_pack.header_words([5,0,128,1,64,0,2,9])
  assert.deepEqual(P.headerWords([5, 0, 128, 1, 64, 0, 2, 9]), [0x5733, 0x504B, 1, 5, 0, 128, 1, 64, 0, 2, 9, 210, 1091, 0]);
});

test('every single header bit error is detected', () => {
  const block = P.headerBlock([5, 0, 128, 1, 64, 0, 2, 9]);
  for (let i = 0; i < P.HEADER_BITS; i++) {
    const bad = block.slice(); bad[i] = -bad[i];
    assert.equal(P.decodeHeader(bad), null, `bit ${i}`);
  }
});

test('rejects bad input', () => {
  assert.throws(() => P.pack([table(129, 1), null, null, null, null, null, null, null]));
  assert.throws(() => P.pack([null]));
  const v = P.pack([table(2, 1), null, null, null, null, null, null, null]);
  const longer = new Int16Array(v.length + 256); longer.set(v);
  assert.throws(() => P.unpack(longer), /Paketlänge/);
});

test('POS mapping endpoints and pitch', () => {
  const t = table(5, 9), { periods } = wtb03Periods(t);
  assert.equal(periods.length, 128);
  assert.equal(periods[0][10], t[10] / 32768);
  assert.equal(periods[127][10], t[4 * 256 + 10] / 32768);
  assert.ok(Math.abs(pitchHz(64) - 636) < 5);
});
