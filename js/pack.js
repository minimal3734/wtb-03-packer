// WTB-03 PACK v1, see tools/wtb3_pack.py of the Machinedrum Development lab.
// Samples 0..255 header (224 sign-coded bits = 14 words of 16 bits, MSB
// first; +24576 = 1, -24576 = 0), then entries 0..7 back to back, each
// counts[e] frames of 256 samples. Length = 256 * (1 + sum(counts)).
// Words: 'W3' 'PK', version 1, eight counts (0..128), S1, S2, 0.

export const FORMAT = 'WTB-03 PACK v1';
export const MAGIC = [0x5733, 0x504B];
export const ENTRIES = 8, MAX_FRAMES = 128, FRAME = 256, HIGH = 24576, HEADER_WORDS = 14;
export const HEADER_BITS = 16 * HEADER_WORDS;
export const MAX_SAMPLES = FRAME * (1 + ENTRIES * MAX_FRAMES);
// Largest single UW slot verified on MKI hardware (WTB-02 packs, 28.11.2026).
export const VERIFIED_SLOT_SAMPLES = 102912;
// Approximate total MKI UW sample capacity, derived from the memory display.
export const APPROX_CAPACITY = 988000;

export function checksums(counts) {
  let s1 = 0, s2 = 0;
  for (const v of [1, ...counts]) { s1 += v; s2 += s1; }
  return [s1, s2];
}

export function headerWords(counts) {
  if (counts.length !== ENTRIES || counts.some(c => !Number.isInteger(c) || c < 0 || c > MAX_FRAMES))
    throw new Error('Acht Einträge mit je 0–128 Frames erwartet.');
  return [...MAGIC, 1, ...counts, ...checksums(counts), 0];
}

export function headerBlock(counts) {
  const out = new Int16Array(FRAME);
  headerWords(counts).forEach((w, k) => {
    for (let i = 0; i < 16; i++) out[16 * k + i] = (w >> (15 - i)) & 1 ? HIGH : -HIGH;
  });
  return out;
}

export function decodeHeader(values) {
  if (values.length < HEADER_BITS) return null;
  const words = [];
  for (let w = 0; w < HEADER_WORDS; w++) {
    let v = 0;
    for (let i = 0; i < 16; i++) v = (v << 1) | (values[16 * w + i] > 0 ? 1 : 0);
    words.push(v);
  }
  const counts = words.slice(3, 11), [s1, s2] = checksums(counts);
  if (words[0] !== MAGIC[0] || words[1] !== MAGIC[1] || words[2] !== 1 || words[13] !== 0 ||
      counts.some(c => c > MAX_FRAMES) || words[11] !== s1 || words[12] !== s2) return null;
  return counts;
}

// tables: eight entries, null or Int16Array of whole 256-sample frames.
export function pack(tables) {
  if (tables.length !== ENTRIES) throw new Error('Genau acht Einträge erwartet.');
  const counts = tables.map(t => {
    const n = t ? t.length : 0;
    if (n % FRAME || n > MAX_FRAMES * FRAME) throw new Error('Eintrag: 0–128 Frames à 256 Samples.');
    return n / FRAME;
  });
  const out = new Int16Array(FRAME * (1 + counts.reduce((a, b) => a + b, 0)));
  out.set(headerBlock(counts), 0);
  let at = FRAME;
  for (const t of tables) if (t) { out.set(t, at); at += t.length; }
  return out;
}

export function unpack(values) {
  const counts = decodeHeader(values);
  if (!counts) throw new Error('Kein gültiger WTB-03-Paketheader.');
  if (values.length !== FRAME * (1 + counts.reduce((a, b) => a + b, 0))) throw new Error('Paketlänge passt nicht zum Header.');
  let at = FRAME;
  return counts.map(c => { const t = c ? values.slice(at, at + c * FRAME) : null; at += c * FRAME; return t; });
}

export const packSamples = counts => FRAME * (1 + counts.reduce((a, b) => a + b, 0));
