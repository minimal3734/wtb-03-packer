// Source frames -> WTB-03 PCM256 frames (PCM16). Same steps as the Python
// reference tools/wtb3_convert.py of the Machinedrum Development lab:
// harmonics 1..min(127,(n-1)/2) per source frame, endpoint-preserving linear
// interpolation of the coefficients, unnormalized 256-point inverse FFT,
// one gain per table to 90 % peak, PCM16 = floor(v*gain*32767 + 0.5).

const plans = new Map();
function plan(n) {
  if (!plans.has(n)) {
    const bits = Math.log2(n);
    const reverse = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      reverse[i] = r;
    }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) { cos[k] = Math.cos(2 * Math.PI * k / n); sin[k] = Math.sin(2 * Math.PI * k / n); }
    plans.set(n, { reverse, cos, sin });
  }
  return plans.get(n);
}

export function fft(re, im, inverse = false) {
  const n = re.length, { reverse, cos, sin } = plan(n);
  const xr = new Float64Array(n), xi = new Float64Array(n);
  for (let i = 0; i < n; i++) { xr[i] = re[reverse[i]]; xi[i] = im[reverse[i]]; }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, step = n / size;
    for (let offset = 0; offset < n; offset += size) {
      for (let j = 0; j < half; j++) {
        const wr = cos[j * step], wi = sign * sin[j * step];
        const a = offset + j, b = a + half;
        const br = xr[b] * wr - xi[b] * wi, bi = xr[b] * wi + xi[b] * wr;
        xr[b] = xr[a] - br; xi[b] = xi[a] - bi;
        xr[a] = xr[a] + br; xi[a] = xi[a] + bi;
      }
    }
  }
  return [xr, xi];
}

export function spectrum(frame) {
  const n = frame.length;
  if (n < 4) throw new Error('Ungültiger Quellframe.');
  for (const v of frame) if (!Number.isFinite(v)) throw new Error('Ungültiger Quellframe.');
  const limit = Math.min(127, Math.floor((n - 1) / 2));
  const re = new Float64Array(128), im = new Float64Array(128);
  if ((n & (n - 1)) === 0) {
    const [xr, xi] = fft(Float64Array.from(frame), new Float64Array(n));
    for (let k = 1; k <= limit; k++) { re[k] = xr[k] / n; im[k] = xi[k] / n; }
  } else {
    for (let k = 1; k <= limit; k++) {
      let sr = 0, si = 0;
      for (let j = 0; j < n; j++) {
        const angle = 2 * Math.PI * ((k * j) % n) / n;
        sr += frame[j] * Math.cos(angle);
        si -= frame[j] * Math.sin(angle);
      }
      re[k] = sr / n; im[k] = si / n;
    }
  }
  return [re, im];
}

export function mapping(sourceFrames, count) {
  const out = [], den = Math.max(1, count - 1);
  for (let i = 0; i < count; i++) {
    const total = i * (sourceFrames - 1), left = Math.floor(total / den), rem = total % den;
    out.push([left, Math.min(left + 1, sourceFrames - 1), rem / den]);
  }
  return out;
}

// frames: array of Float32Array/Array. Returns Int16Array of count*256.
export function convert(frames, count = null) {
  const s = frames.length;
  if (s < 1 || s > 2048) throw new Error('1–2048 Quellframes erwartet.');
  count = count === null ? Math.min(128, s) : count;
  if (count < 1 || count > 128) throw new Error('1–128 Zielframes erwartet.');
  const spectra = new Map(), result = new Float64Array(count * 256);
  mapping(s, count).forEach(([left, right, blend], i) => {
    for (const j of [left, right]) if (!spectra.has(j)) spectra.set(j, spectrum(frames[j]));
    const [lr, li] = spectra.get(left), [rr, ri] = spectra.get(right);
    const re = new Float64Array(256), im = new Float64Array(256);
    for (let k = 1; k < 128; k++) {
      const vr = lr[k] + blend * (rr[k] - lr[k]);
      const vi = li[k] + blend * (ri[k] - li[k]);
      re[k] = vr; im[k] = vi; re[256 - k] = vr; im[256 - k] = -vi;
    }
    const [xr] = fft(re, im, true);
    result.set(xr, i * 256);
  });
  let peak = 0;
  for (const v of result) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 1e-9 ? 0.9 / peak : 0;
  return Int16Array.from(result, v => Math.floor(v * gain * 32767 + 0.5));
}
