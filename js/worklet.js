// AudioWorklet: WTB-03 playback model at 44.1 kHz in 32-sample blocks.
// 128 precomputed POS periods (256 samples), phase sample-hold (no phase
// interpolation), native pitch step, 32-sample crossfade on publication and an
// approximate loader delay (10 blocks for exact frames, 18 for blends).
class Wtb03Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.periods = null; this.delays = null;
    this.step = 30240; this.duration = 4; this.gain = 0.5; this.playing = false;
    this.phase = 0; this.t = 0; this.active = -1; this.pending = -1; this.busy = 0;
    this.block = new Float32Array(32); this.fill = 32; this.report = 0; this.target = 0;
    this.port.onmessage = e => {
      const m = e.data;
      // New table: restart at the current target without a fade. Stopped
      // playback keeps POS 0, so the reported position is always valid.
      if (m.periods) { this.periods = m.periods; this.delays = m.delays; this.active = this.playing ? -1 : 0; this.pending = -1; this.busy = 0; }
      if (m.step !== undefined) this.step = m.step;
      if (m.duration !== undefined) this.duration = m.duration;
      if (m.gain !== undefined) this.gain = m.gain;
      if (m.playing !== undefined) { this.playing = m.playing; if (m.playing) { this.t = 0; } }
    };
  }
  renderBlock() {
    const b = this.block;
    if (!this.periods || !this.playing) { b.fill(0); return; }
    // Bidirectional sweep 0 -> 127 -> 0 over `duration` seconds.
    const cycle = Math.max(0.05, this.duration);
    const u = (this.t % cycle) / cycle;
    this.target = Math.round((u < 0.5 ? 2 * u : 2 - 2 * u) * 127);
    this.t += 32 / sampleRate;
    if (this.active < 0) { this.active = this.target; }
    let old = null;
    if (this.busy > 0 && --this.busy === 0) { old = this.periods[this.active]; this.active = this.pending; }
    if (this.busy === 0 && this.target !== this.active) { this.pending = this.target; this.busy = this.delays[this.target]; }
    const cur = this.periods[this.active];
    for (let j = 0; j < 32; j++) {
      const n = this.phase >>> 16;
      b[j] = (old ? old[n] + (cur[n] - old[n]) * j / 32 : cur[n]) * this.gain;
      this.phase = (this.phase + this.step * 8) & 0xffffff;
    }
  }
  process(_, outputs) {
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      if (this.fill === 32) { this.renderBlock(); this.fill = 0; }
      out[i] = this.block[this.fill++];
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if ((this.report += out.length) >= 1024 && this.active >= 0) { this.report = 0; this.port.postMessage({ active: this.active, target: this.target }); }
    return true;
  }
}
registerProcessor('wtb03', Wtb03Processor);
