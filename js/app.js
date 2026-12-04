import { readWav, asTable, writeWav16, readWav16 } from './wav.js';
import { convert, mapping } from './convert.js';
import * as P from './pack.js';
import { sdsMessages, concat, sendSds } from './sds.js';
import { wtb03Periods, pitchHz, pitchStep } from './synth.js';
import { remember, recall, ensurePermission, listTables, readBytes, writeBytes, exists } from './fs.js';

const $ = id => document.getElementById(id);
const S = {
  sourcesDir: null, tables: [], source: null,
  view: null,              // {kind, title, meta[], strip: frames[], pcm, periods, toStrip(pos)}
  packsDir: null, packs: [], pack: null, row: 0,
  ctx: null, node: null, playing: false, active: 0, target: 0,
  midi: null, sending: null, cache: new Map(),
};

function status(text, error = false) { $('status').textContent = text; $('status').className = error ? 'err' : ''; }
const fmt = n => n.toLocaleString('de-DE');

// ---------- drawing ----------
function drawWave(canvas, data, color = '#f0a030', scale = 1) {
  const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  g.clearRect(0, 0, w, h);
  g.strokeStyle = '#2a2e34'; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
  if (!data || !data.length) return;
  g.strokeStyle = color; g.lineWidth = Math.max(1, w / 320); g.beginPath();
  const n = data.length;
  for (let x = 0; x < w; x++) {
    const v = data[Math.min(n - 1, Math.floor(x * n / w))] * scale;
    const y = h / 2 - v * (h / 2 - 2);
    x ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.stroke();
}
const toFloat = pcm => Float32Array.from(pcm, v => v / 32768);
const peakOf = frames => frames.reduce((m, f) => { for (const v of f) m = Math.max(m, Math.abs(v)); return m; }, 1e-9);

function stripIndices(n) {
  if (n <= 16) return [...Array(n).keys()];
  return [0, 1, 2, 3, 4, 5, 6, 7, null, ...Array.from({ length: 8 }, (_, i) => n - 8 + i)];
}

function renderStrip() {
  const el = $('strip'); el.textContent = '';
  const v = S.view; if (!v) return;
  const n = v.strip.length, scale = 0.95 / peakOf(v.strip);
  for (const i of stripIndices(n)) {
    if (i === null) {
      const gap = document.createElement('div'); gap.className = 'gap';
      gap.innerHTML = `⋯<br>${n - 16} Frames<br>ausgelassen<br>⋯`; el.append(gap); continue;
    }
    const fig = document.createElement('figure'); fig.dataset.i = i;
    const c = document.createElement('canvas'); c.width = 96; c.height = 64;
    drawWave(c, v.strip[i], '#4fb3d9', scale);
    const cap = document.createElement('figcaption'); cap.textContent = i + 1;
    fig.append(c, cap); el.append(fig);
  }
}

function highlightStrip(pos) {
  if (!S.view) return;
  const i = S.view.toStrip(pos);
  for (const f of $('strip').children) if (f.dataset) f.classList.toggle('on', Number(f.dataset.i) === i);
}

function scopeLoop() {
  // Reschedule first: a drawing error must never stop the live display.
  requestAnimationFrame(scopeLoop);
  const v = S.view;
  if (!v) return;
  const pos = Math.min(127, Math.max(0, S.active | 0));
  try {
    drawWave($('scope'), v.periods.periods[pos], '#f0a030', 1 / 0.9);
    $('pos-out').innerHTML = `POS<b>${pos}</b>${S.playing ? `Ziel ${S.target}` : ''}`;
    highlightStrip(pos);
  } catch (e) { status(`Anzeige: ${e.message}`, true); }
}

// ---------- viewer ----------
function leftFrame(frames, pos) {
  if (frames === 128) return pos;
  if (pos === 127) return frames - 1;
  const p16 = pos * 65536, norm = p16 + Math.floor(p16 * 66052 / 8388608);
  return Math.floor(norm * (frames - 1) / 8388608);
}

function setView(view) {
  S.view = view;
  $('view-title').textContent = view.title;
  $('meta').innerHTML = view.meta.join('');
  $('play').disabled = false;
  if (!S.playing) S.active = 0;
  renderStrip();
  if (S.node) S.node.port.postMessage({ periods: view.periods.periods, delays: view.periods.delays });
  updateButtons();
}

function maxFrames() { return Number($('max-frames').value); }

async function showSource(item) {
  S.source = item;
  for (const el of document.querySelectorAll('#source-list .item')) el.classList.toggle('sel', el.dataset.path === item.path);
  try {
    const key = `${item.path}|${maxFrames()}`;
    let entry = S.cache.get(key);
    if (!entry) {
      status(`Lese ${item.path} …`);
      const audio = readWav(await readBytes(item.handle));
      const table = asTable(audio);
      const count = Math.min(maxFrames(), table.frames.length);
      const t0 = performance.now();
      const pcm = convert(table.frames, count);
      entry = { audio, table, pcm, ms: performance.now() - t0 };
      S.cache.set(key, entry);
    }
    const { audio, table, pcm } = entry, frames = pcm.length / 256;
    const map = mapping(table.frames.length, frames);
    setView({
      kind: 'source', title: item.name, pcm, strip: table.frames, periods: wtb03Periods(pcm),
      toStrip: pos => map[leftFrame(frames, pos)][0],
      meta: [
        `<span>Ordner <b>${item.folder}</b></span>`,
        `<span>Frames <b>${table.frames.length}</b> × <b>${table.frames[0].length}</b> Samples</span>`,
        `<span><b>${audio.rate}</b> Hz · <b>${audio.bits}</b> Bit${audio.floating ? ' float' : ''}</span>`,
        `<span>${table.description}</span>`,
        `<span>WTB-03 <b>${frames}</b> Frames · <b>${fmt(pcm.length)}</b> Samples</span>`,
        ...audio.warnings.map(w => `<span class="warn">${w}</span>`),
      ],
    });
    status(`${item.path}: ${table.frames.length} → ${frames} Frames`);
  } catch (e) { status(`${item.path}: ${e.message}`, true); }
}

function showEntry(e, index) {
  if (!e) return;
  const frames = e.pcm.length / 256, strip = [];
  for (let i = 0; i < frames; i++) strip.push(toFloat(e.pcm.subarray(i * 256, (i + 1) * 256)));
  setView({
    kind: 'entry', title: `${S.pack.name} · Eintrag ${index + 1}: ${e.name}`, pcm: e.pcm, strip,
    periods: wtb03Periods(e.pcm), toStrip: pos => leftFrame(frames, pos),
    meta: [
      `<span>Quelle <b>${e.source || '–'}</b></span>`,
      `<span>Quellframes <b>${e.source_frames ?? '–'}</b></span>`,
      `<span>WTB-03 <b>${frames}</b> Frames à 256</span>`,
      `<span>WAVE <b>${(S.pack.rom - 1) * 8 + index}</b></span>`,
    ],
  });
}

// ---------- audio ----------
async function togglePlay() {
  if (!S.ctx) {
    S.ctx = new AudioContext({ sampleRate: 44100 });
    await S.ctx.audioWorklet.addModule('js/worklet.js');
    S.node = new AudioWorkletNode(S.ctx, 'wtb03', { outputChannelCount: [2] });
    S.node.connect(S.ctx.destination);
    S.node.port.onmessage = e => { if (e.data.active >= 0) { S.active = e.data.active; S.target = e.data.target; } };
    if (S.view) S.node.port.postMessage({ periods: S.view.periods.periods, delays: S.view.periods.delays });
    sendAudioParams();
  }
  await S.ctx.resume();
  S.playing = !S.playing;
  S.node.port.postMessage({ playing: S.playing });
  $('play').textContent = S.playing ? '■ Stop' : '▶ Anhören';
}

function sendAudioParams() {
  const ptc = Number($('ptc').value), dur = Number($('dur').value) / 10;
  $('ptc-out').textContent = `${ptc} · ${pitchHz(ptc).toFixed(1)} Hz`;
  $('dur-out').textContent = `${dur.toFixed(1)} s`;
  if (S.node) S.node.port.postMessage({ step: pitchStep(ptc), duration: dur, gain: Number($('vol').value) / 100 });
}

// ---------- Serum folder ----------
async function openSources(dir) {
  if (!(await ensurePermission(dir, 'read'))) return;
  S.sourcesDir = dir;
  status('Durchsuche Serum-Ordner …');
  S.tables = await listTables(dir);
  renderSources();
  status(`${S.tables.length} Wavetables in „${dir.name}“`);
}

function renderSources() {
  const q = $('filter').value.trim().toLowerCase(), el = $('source-list');
  el.textContent = '';
  const groups = new Map();
  for (const t of S.tables) {
    if (q && !`${t.folder}/${t.name}`.toLowerCase().includes(q)) continue;
    if (!groups.has(t.folder)) groups.set(t.folder, []);
    groups.get(t.folder).push(t);
  }
  for (const [folder, items] of groups) {
    const d = document.createElement('details'); d.open = !!q || groups.size === 1;
    const s = document.createElement('summary'); s.textContent = `${folder} (${items.length})`; d.append(s);
    for (const t of items) {
      const div = document.createElement('div'); div.className = 'item'; div.dataset.path = t.path;
      div.textContent = t.name; div.title = t.path;
      if (S.source && S.source.path === t.path) div.classList.add('sel');
      div.onclick = () => showSource(t);
      d.append(div);
    }
    el.append(d);
  }
  if (!groups.size) el.innerHTML = '<p class="hint">Keine Treffer.</p>';
}

// ---------- packs ----------
async function openPacks(dir) {
  if (!(await ensurePermission(dir, 'readwrite'))) return;
  S.packsDir = dir;
  await refreshPacks();
}

async function refreshPacks() {
  S.packs = [];
  for await (const [name, h] of S.packsDir.entries()) {
    if (h.kind !== 'file' || !/\.json$/i.test(name)) continue;
    try {
      const doc = JSON.parse(new TextDecoder().decode(await readBytes(h)));
      if (doc.format === P.FORMAT) S.packs.push(doc);
    } catch { /* not a pack manifest */ }
  }
  S.packs.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
  renderPackList();
  status(`${S.packs.length} WTB-03-Pakete in „${S.packsDir.name}“`);
}

function renderPackList() {
  const el = $('pack-list'); el.textContent = '';
  if (!S.packs.length) { el.innerHTML = '<p class="hint">Noch keine Pakete. „Neu“ legt eines an.</p>'; return; }
  for (const doc of S.packs) {
    const div = document.createElement('div'); div.className = 'item';
    if (S.pack && S.pack.name === doc.name) div.classList.add('sel');
    const used = doc.counts.filter(c => c).length;
    div.innerHTML = `${doc.name} <small>ROM${doc.rom} · ${used}/8 · ${fmt(doc.samples)} Samples</small>`;
    div.onclick = () => loadPack(doc);
    el.append(div);
  }
}

async function loadPack(doc) {
  try {
    const pcm = readWav16(await readBytes(await S.packsDir.getFileHandle(doc.wav)));
    const tables = P.unpack(pcm);
    if (tables.some((t, i) => (t ? t.length / 256 : 0) !== doc.counts[i])) throw new Error('Manifest passt nicht zur WAV-Datei.');
    S.pack = { name: doc.name, rom: doc.rom, entries: tables.map((t, i) => t && { ...(doc.entries[i] || { name: `Eintrag ${i + 1}` }), pcm: t }) };
    S.row = 0;
    renderPack(); renderPackList();
    status(`Paket ${doc.name} geladen`);
  } catch (e) { status(`${doc.name}: ${e.message}`, true); }
}

function packCounts() { return S.pack.entries.map(e => (e ? e.pcm.length / 256 : 0)); }

function renderPack() {
  const pk = S.pack;
  $('pack-title').textContent = pk ? `Paket ${pk.name}` : 'Kein Paket geöffnet';
  $('stack').textContent = ''; $('pack-info').textContent = '';
  if (!pk) { updateButtons(); return; }
  $('rom').value = pk.rom;
  const samples = P.packSamples(packCounts());
  const warn = samples > P.VERIFIED_SLOT_SAMPLES;
  $('pack-info').innerHTML = `<span>Ziel <b>ROM${pk.rom}</b> · WAVE <b>${(pk.rom - 1) * 8}–${(pk.rom - 1) * 8 + 7}</b></span>` +
    `<span class="${warn ? 'size-warn' : ''}">Größe <b>${fmt(samples)}</b> Samples (${(samples / P.APPROX_CAPACITY * 100).toFixed(1)} % von ca. ${fmt(P.APPROX_CAPACITY)})` +
    `${warn ? ` – größer als der größte auf der MKI geprüfte Slot (${fmt(P.VERIFIED_SLOT_SAMPLES)})` : ''}</span>`;
  pk.entries.forEach((e, i) => {
    const row = document.createElement('div');
    row.className = `row${e ? '' : ' empty'}${i === S.row ? ' sel' : ''}`;
    const frames = e ? e.pcm.length / 256 : 0;
    row.innerHTML = `<span class="idx">${i + 1}</span><span class="wave">WAVE ${(pk.rom - 1) * 8 + i}</span>` +
      `<span title="${e ? e.source || '' : ''}">${e ? e.name : 'leer – stumm'}</span><span>${e ? `${frames} Frames` : ''}</span>`;
    const c = document.createElement('canvas'); c.width = 132; c.height = 30;
    if (e) {
      const g = c.getContext('2d');
      const half = document.createElement('canvas'); half.width = 64; half.height = 30;
      drawWave(half, toFloat(e.pcm.subarray(0, 256)), '#4fb3d9', 1 / 0.9); g.drawImage(half, 0, 0);
      drawWave(half, toFloat(e.pcm.subarray(e.pcm.length - 256)), '#4fb3d9', 1 / 0.9); g.drawImage(half, 68, 0);
    }
    row.append(c);
    row.onclick = () => { S.row = i; renderPack(); showEntry(e, i); };
    $('stack').append(row);
  });
  updateButtons();
}

function updateButtons() {
  const pk = S.pack;
  $('add').disabled = !pk || !(S.view && S.view.kind === 'source') || pk.entries.every(Boolean);
  $('remove').disabled = !pk || !pk.entries[S.row];
  $('up').disabled = !pk || S.row === 0;
  $('down').disabled = !pk || S.row === 7;
  $('rom').disabled = !pk;
  $('send').disabled = !pk || !!S.sending || pk.entries.every(e => !e);
}

async function sha256(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d].map(b => b.toString(16).padStart(2, '0')).join('');
}

function packBytes() {
  const pcm = P.pack(S.pack.entries.map(e => e && e.pcm));
  return { pcm, wav: writeWav16(pcm), syx: concat(sdsMessages(pcm, S.pack.rom - 1)) };
}

async function savePack() {
  const pk = S.pack, { pcm, wav, syx } = packBytes();
  const doc = {
    format: P.FORMAT, name: pk.name, rom: pk.rom, samples: pcm.length, counts: packCounts(),
    entries: pk.entries.map(e => e && { name: e.name, source: e.source, source_frames: e.source_frames, frames: e.pcm.length / 256 }),
    wav: `${pk.name}.wav`, sysex: `${pk.name}.syx`, wav_sha256: await sha256(wav), sysex_sha256: await sha256(syx),
    conversion: 'WTB-03 Packer convert.js (= tools/wtb3_convert.py)', hardware_tested: false,
  };
  await writeBytes(S.packsDir, doc.wav, wav);
  await writeBytes(S.packsDir, doc.sysex, syx);
  await writeBytes(S.packsDir, `${pk.name}.json`, new TextEncoder().encode(JSON.stringify(doc, null, 2) + '\n'));
  const i = S.packs.findIndex(d => d.name === pk.name);
  if (i >= 0) S.packs[i] = doc; else S.packs.push(doc);
  renderPackList();
  status(`Gespeichert: ${doc.wav}, ${doc.sysex}, ${pk.name}.json`);
}

async function edit(fn) {
  if (!S.pack) return;
  try { fn(); renderPack(); await savePack(); } catch (e) { status(e.message, true); }
}

async function newPack() {
  if (!S.packsDir) { status('Zuerst einen Paketordner wählen.', true); return; }
  const name = prompt('Name des neuen Pakets (A–Z, 0–9, _ und -, höchstens 32 Zeichen):', `PACK${S.packs.length + 1}`);
  if (name === null) return;
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) { status('Ungültiger Name.', true); return; }
  for (const ext of ['.json', '.wav', '.syx']) if (await exists(S.packsDir, name + ext)) { status(`${name}${ext} existiert bereits.`, true); return; }
  const used = new Set(S.packs.map(d => d.rom));
  let rom = 1; while (used.has(rom) && rom < 16) rom++;
  S.pack = { name, rom, entries: Array(8).fill(null) };
  S.row = 0;
  await edit(() => {});
}

function addSelected() {
  const v = S.view, pk = S.pack;
  if (!v || v.kind !== 'source') return;
  let i = pk.entries[S.row] ? pk.entries.findIndex(e => !e) : S.row;
  if (i < 0) throw new Error('Alle acht Einträge sind belegt.');
  pk.entries[i] = { name: S.source.name, source: S.source.path, source_frames: v.strip.length, pcm: v.pcm };
  S.row = i;
}

function move(d) {
  const e = S.pack.entries, j = S.row + d;
  if (j < 0 || j > 7) return;
  [e[S.row], e[j]] = [e[j], e[S.row]];
  S.row = j;
}

// ---------- MIDI ----------
async function ensureMidi() {
  if (S.midi) return S.midi;
  S.midi = await navigator.requestMIDIAccess({ sysex: true });
  const fill = (sel, ports) => {
    const keep = sel.value; sel.length = 1;
    for (const p of ports.values()) sel.add(new Option(p.name, p.id));
    sel.value = keep;
  };
  const refresh = () => { fill($('midi-out'), S.midi.outputs); fill($('midi-in'), S.midi.inputs); };
  refresh(); S.midi.onstatechange = refresh;
  return S.midi;
}

async function sendPack() {
  try {
    const midi = await ensureMidi();
    const out = midi.outputs.get($('midi-out').value), inp = midi.inputs.get($('midi-in').value);
    if (!out || !inp) { status('MIDI-Ausgang und -Eingang wählen (der Eingang wird für ACK/WAIT/NAK benötigt).', true); return; }
    const pk = S.pack, { pcm } = packBytes();
    if (!confirm(`Paket ${pk.name} an „${out.name}“ senden?\n\nROM${pk.rom} der aktuell geladenen Samplebank wird ersetzt ` +
      `(${fmt(pcm.length)} Samples). Bei Bedarf vorher sichern.`)) return;
    const messages = sdsMessages(pcm, pk.rom - 1);
    const ctrl = new AbortController();
    S.sending = ctrl; updateButtons();
    $('cancel-send').hidden = false; $('send-progress').hidden = false;
    $('send-progress').max = messages.length; $('send-progress').value = 0;
    $('send-status').className = ''; $('send-status').textContent = 'Sende …';
    const listeners = new Set();
    const onMsg = e => { if (e.data[0] === 0xf0) for (const cb of listeners) cb(e.data); };
    inp.addEventListener('midimessage', onMsg);
    const t0 = performance.now();
    try {
      const log = await sendSds(messages, {
        send: b => out.send(b),
        subscribe: cb => { listeners.add(cb); return () => listeners.delete(cb); },
      }, {
        signal: ctrl.signal,
        onProgress: (i, n) => { $('send-progress').value = i; $('send-status').textContent = `${i}/${n} Pakete`; },
      });
      const waits = log.reduce((a, e) => a + e.waits, 0), resends = log.filter(e => e.attempt > 0).length;
      $('send-status').className = 'ok';
      $('send-status').textContent = `Fertig: ${messages.length} Pakete bestätigt (inkl. letztes ACK), ${waits}× WAIT, ${resends}× wiederholt, ${((performance.now() - t0) / 1000).toFixed(0)} s`;
    } finally {
      inp.removeEventListener('midimessage', onMsg);
    }
  } catch (e) {
    $('send-status').className = 'err'; $('send-status').textContent = e.message;
  } finally {
    S.sending = null; $('cancel-send').hidden = true; updateButtons();
  }
}

// ---------- wiring ----------
async function pick(key, mode, open) {
  try {
    const dir = await showDirectoryPicker({ id: key, mode });
    try { await remember(key, dir); } catch { /* not persistable: works for this session only */ }
    await open(dir);
  } catch (e) { if (e.name !== 'AbortError') status(e.message, true); }
}

async function restore(key, button, open) {
  const dir = await recall(key);
  if (!dir) return;
  button.textContent = `„${dir.name}“ öffnen`;
  button.onclick = async () => {
    button.textContent = 'Ordner wählen…';
    button.onclick = () => pick(key, key === 'packs' ? 'readwrite' : 'read', open);
    if (await ensurePermission(dir, key === 'packs' ? 'readwrite' : 'read')) await open(dir);
  };
}

function init() {
  if (!('showDirectoryPicker' in window)) { $('unsupported').hidden = false; }
  for (let r = 1; r <= 16; r++) $('rom').add(new Option(`ROM${r}`, r));
  $('pick-sources').onclick = () => pick('sources', 'read', openSources);
  $('pick-packs').onclick = () => pick('packs', 'readwrite', openPacks);
  $('filter').oninput = renderSources;
  $('play').onclick = togglePlay;
  for (const id of ['ptc', 'dur', 'vol']) $(id).oninput = sendAudioParams;
  $('max-frames').onchange = () => { if (S.view && S.view.kind === 'source') showSource(S.source); };
  $('new-pack').onclick = newPack;
  $('add').onclick = () => edit(addSelected);
  $('remove').onclick = () => edit(() => { S.pack.entries[S.row] = null; });
  $('up').onclick = () => edit(() => move(-1));
  $('down').onclick = () => edit(() => move(1));
  $('rom').onchange = () => edit(() => { S.pack.rom = Number($('rom').value); });
  $('send').onclick = sendPack;
  $('cancel-send').onclick = () => S.sending && S.sending.abort();
  $('midi-out').onfocus = $('midi-in').onfocus = () => ensureMidi().catch(e => status(e.message, true));
  sendAudioParams();
  renderPack();
  restore('sources', $('pick-sources'), openSources);
  restore('packs', $('pick-packs'), openPacks);
  scopeLoop();
}
init();
