// WTB-03 POS mapping (same integer math as the machine, see
// scripts/test_wtb_03_pack.py period()) and the native PTC1 pitch curve.

// pcm: Int16Array of frames*256. Returns {periods: Float32Array[128], delays, frames}.
export function wtb03Periods(pcm) {
  const frames = pcm.length / 256, periods = [], delays = new Uint8Array(128);
  for (let pos = 0; pos < 128; pos++) {
    let left, fraction;
    if (frames === 128) { left = pos; fraction = 0; }
    else if (pos === 127) { left = frames - 1; fraction = 0; }
    else {
      const p16 = pos * 65536;
      const norm = p16 + Math.floor(p16 * 66052 / 8388608);
      const total = norm * (frames - 1);
      left = Math.floor(total / 8388608); fraction = total % 8388608;
    }
    const right = Math.min(left + 1, frames - 1), out = new Float32Array(256);
    for (let j = 0; j < 256; j++) {
      const a = pcm[left * 256 + j], b = pcm[right * 256 + j];
      out[j] = (a + (b - a) * fraction / 8388608) / 32768;
    }
    periods.push(out);
    delays[pos] = fraction ? 18 : 10;
  }
  return { periods, delays, frames };
}

// Host value of PTC1 (0..127) and the resulting frequency at 44.1 kHz.
export const pitchStep = v => Math.floor(1625 * (538240 / 1625) ** (v / 127) + 0.5);
export const pitchHz = v => pitchStep(v) / 8192 * 44100 / 256;
