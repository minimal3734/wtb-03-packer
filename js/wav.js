// WAV decoding and wavetable structure detection for Serum tables.
// Port of tools/wavetable_audio.py (read_audio/as_table, WAV part) of the
// Machinedrum Development lab, including the narrowly scoped compatibility
// rules for the inconsistent headers found in the local library.

const td = new TextDecoder('latin1');
const tag = (b, o) => td.decode(b.subarray(o, o + 4));

function compatibility(raw) {
  const warnings = [];
  if (raw.length < 12) return { raw, warnings };
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const declared = dv.getUint32(4, true) + 8;
  const patches = [];
  let offset = 12, fmt = null, marker = '';
  while (offset + 8 <= raw.length) {
    const kind = tag(raw, offset);
    const size = dv.getUint32(offset + 4, true);
    const start = offset + 8, available = raw.length - offset - 8;
    if (size > available) {
      const m = /^<!>(\d+)\s/.exec(marker);
      if (kind === 'data' && fmt && fmt.length >= 16 && m) {
        const fv = new DataView(fmt.buffer, fmt.byteOffset, fmt.byteLength);
        const n = Number(m[1]);
        if (fv.getUint16(0, true) === 1 && fv.getUint16(2, true) === 1 && fv.getUint16(12, true) === 2 &&
            fv.getUint16(14, true) === 16 && n >= 16 && n <= 8192 && size === 2 * available &&
            available % (2 * n) === 0 && declared === raw.length + available + 4) {
          patches.push([offset + 4, available]);
          patches.push([4, raw.length - 8]);
          warnings.push('Inkonsistenter WAV-Header: vorhandene vollständige Frames verwendet; ursprüngliche Länge unbestätigt');
        }
      }
      break;
    }
    if (kind === 'fmt ') fmt = raw.subarray(start, start + size);
    else if (kind === 'clm ') marker = td.decode(raw.subarray(start, start + size));
    offset = start + size + (size % 2);
  }
  if (declared === raw.length + 4 && offset === raw.length) {
    patches.push([4, raw.length - 8]);
    warnings.push('RIFF-Längenfeld um 4 Bytes zu groß; alle Chunks vollständig');
  }
  if (!patches.length) return { raw, warnings };
  const copy = new Uint8Array(raw);
  const cv = new DataView(copy.buffer);
  for (const [o, v] of patches) cv.setUint32(o, v, true);
  return { raw: copy, warnings };
}

function chunks(raw) {
  if (raw.length < 12 || tag(raw, 0) !== 'RIFF' || tag(raw, 8) !== 'WAVE') throw new Error('Keine gültige WAV-Datei.');
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const end = dv.getUint32(4, true) + 8;
  if (end > raw.length || end < 12) throw new Error('Abgeschnittene Audiodatei.');
  const parts = new Map();
  let offset = 12;
  while (offset < end) {
    if (offset + 8 > end) throw new Error('Unvollständiger Chunk-Header.');
    const kind = tag(raw, offset), size = dv.getUint32(offset + 4, true), start = offset + 8;
    if (start + size > end) throw new Error('Abgeschnittener Audio-Chunk.');
    parts.set(kind, raw.subarray(start, start + size));
    offset = start + size + (size % 2);
  }
  return parts;
}

function decode(data, bits, floating) {
  const width = bits / 8;
  if (data.length % width) throw new Error('Unvollständiges PCM-Sample.');
  const n = data.length / width, out = new Float32Array(n);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < n; i++) {
    const o = i * width;
    let v;
    if (floating) v = bits === 32 ? dv.getFloat32(o, true) : dv.getFloat64(o, true);
    else if (bits === 8) v = (data[o] - 128) / 128;
    else if (bits === 16) v = dv.getInt16(o, true) / 32768;
    else if (bits === 24) v = (((data[o + 2] << 24) | (data[o + 1] << 16) | (data[o] << 8)) >> 8) / 8388608;
    else v = dv.getInt32(o, true) / 2147483648;
    if (!Number.isFinite(v) || Math.abs(v) > 16) throw new Error('Ungültiger oder extrem übersteuerter Samplewert.');
    out[i] = v;
  }
  return out;
}

export function readWav(bytes) {
  let raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const fixed = compatibility(raw);
  raw = fixed.raw;
  const warnings = [...fixed.warnings];
  const parts = chunks(raw);
  const fmt = parts.get('fmt ');
  let data = parts.get('data');
  if (!fmt || fmt.length < 16 || !data) throw new Error('WAV benötigt fmt- und data-Chunk.');
  const fv = new DataView(fmt.buffer, fmt.byteOffset, fmt.byteLength);
  let format = fv.getUint16(0, true);
  const channels = fv.getUint16(2, true), rate = fv.getUint32(4, true);
  const byteRate = fv.getUint32(8, true), align = fv.getUint16(12, true), bits = fv.getUint16(14, true);
  if (format === 65534) {
    if (fmt.length < 40 || fv.getUint16(16, true) < 22) throw new Error('Ungültiges WAVEFORMATEXTENSIBLE.');
    const guidTail = [...fmt.subarray(28, 40)].map(b => b.toString(16).padStart(2, '0')).join('');
    if (guidTail !== '00001000800000aa00389b71') throw new Error('Unbekanntes WAV-Subformat.');
    format = fv.getUint32(24, true);
    const valid = fv.getUint16(18, true);
    if (valid !== 0 && valid !== bits) throw new Error('Abweichende gültige Bitbreite wird nicht unterstützt.');
  }
  if ((format !== 1 && format !== 3) || align !== channels * (bits / 8) || byteRate !== rate * align)
    throw new Error('Nicht unterstütztes oder inkonsistentes WAV-Format.');
  const floating = format === 3;
  if ((floating && bits !== 32 && bits !== 64) || (!floating && ![8, 16, 24, 32].includes(bits)))
    throw new Error(`Nicht unterstütztes Audioformat: ${bits} Bit.`);
  let frameSize = null, loop = null;
  const marker = parts.get('clm ');
  if (marker && marker.length) {
    const m = /^<!>(\d+)\s/.exec(td.decode(marker));
    if (!m) throw new Error('Ungültige Serum-Frame-Metadaten.');
    frameSize = Number(m[1]);
  }
  const smpl = parts.get('smpl');
  if (smpl && smpl.length >= 36) {
    const sv = new DataView(smpl.buffer, smpl.byteOffset, smpl.byteLength);
    if (sv.getUint32(28, true)) {
      if (smpl.length < 60) throw new Error('Abgeschnittener smpl-Loop.');
      const kind = sv.getUint32(40, true), begin = sv.getUint32(44, true), end = sv.getUint32(48, true);
      if (kind === 0) loop = [begin, end + 1];
    }
  }
  if (format === 1 && channels === 1 && bits === 24 && loop && loop[0] === 0 &&
      loop[1] === Math.floor(data.length / 3) && data.length % 3 === 1) {
    data = data.subarray(0, data.length - 1);
    warnings.push('Ein überzähliges Byte nach dem vollständigen PCM24-Loop ignoriert');
  }
  if (channels < 1 || channels > 2 || rate < 8000 || rate > 192000) throw new Error('Erwartet: Mono/Stereo mit 8–192 kHz.');
  if (!data.length || data.length % (channels * bits / 8)) throw new Error('Leere oder unvollständige Audiodaten.');
  return { samples: decode(data, bits, floating), rate, channels, bits, floating, frameSize, loop, warnings };
}

// Split decoded audio into source frames. Returns {frames, description}.
export function asTable(audio) {
  if (audio.channels !== 1) throw new Error('Wavetables müssen mono sein.');
  const s = audio.samples;
  let frames, description;
  const slice = size => Array.from({ length: s.length / size }, (_, i) => s.subarray(i * size, (i + 1) * size));
  if (audio.frameSize !== null) {
    const size = audio.frameSize;
    if (size < 16 || size > 8192 || s.length % size) throw new Error('Audiodaten passen nicht zur angegebenen Frame-Länge.');
    frames = slice(size);
    description = 'Frame-Länge aus Serum-Metadaten';
  } else if (audio.loop) {
    const [a, b] = audio.loop;
    if (!(a >= 0 && a < b && b <= s.length) || b - a < 16 || b - a > 8192) throw new Error('Ungültiger oder zu langer Single-Cycle-Loop.');
    frames = [s.subarray(a, b)];
    description = 'Einzelwelle aus WAV-Loop-Markern';
  } else if (s.length % 2048 === 0) {
    frames = slice(2048);
    description = 'Annahme: 2048 Samples/Frame (keine Metadaten)';
  } else if (s.length >= 16 && s.length <= 8192) {
    frames = [s];
    description = 'Annahme: gesamte Datei als Einzelwelle';
  } else throw new Error('Keine eindeutige Wavetable-Struktur oder Loop-Marker gefunden.');
  if (frames.length > 2048) throw new Error('Mehr als 2048 Frames werden nicht unterstützt.');
  return { frames, description };
}

// Minimal PCM16 mono WAV writer/reader for pack files.
export function writeWav16(pcm, rate = 32000) {
  const buf = new ArrayBuffer(44 + pcm.length * 2), dv = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < 4; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + 2 * i, pcm[i], true);
  return new Uint8Array(buf);
}

export function readWav16(bytes) {
  const a = readWav(bytes);
  if (a.channels !== 1 || a.bits !== 16 || a.floating) throw new Error('Paket-WAV muss Mono-PCM16 sein.');
  return Int16Array.from(a.samples, v => Math.round(v * 32768));
}
