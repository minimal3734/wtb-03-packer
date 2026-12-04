// Test helper for the Python cross-checks (tests/test_wtb3_webapp.py):
//   node cli.mjs inspect FILE...        -> JSON lines {file, ok, frames, size, description, warnings, digest|error}
//   node cli.mjs convert FILE COUNT     -> JSON {pcm: base64 Int16 LE}
//   node cli.mjs pack ROM FILE:MAX ...  -> raw SysEx bytes on stdout ('-' = empty entry)
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readWav, asTable } from '../js/wav.js';
import { convert } from '../js/convert.js';
import { pack } from '../js/pack.js';
import { sdsMessages, concat } from '../js/sds.js';

const [mode, ...args] = process.argv.slice(2);
const load = f => asTable(readWav(new Uint8Array(readFileSync(f))));
if (mode === 'inspect') {
  for (const file of args) {
    try {
      const t = load(file), h = createHash('sha256');
      for (const f of t.frames) h.update(Buffer.from(f.buffer, f.byteOffset, f.byteLength));
      console.log(JSON.stringify({ file, ok: true, frames: t.frames.length, size: t.frames[0].length, description: t.description, digest: h.digest('hex') }));
    } catch (e) { console.log(JSON.stringify({ file, ok: false, error: e.message })); }
  }
} else if (mode === 'convert') {
  const pcm = convert(load(args[0]).frames, Number(args[1]));
  console.log(JSON.stringify({ pcm: Buffer.from(pcm.buffer).toString('base64') }));
} else if (mode === 'pack') {
  const rom = Number(args[0]);
  const tables = args.slice(1).map(spec => {
    if (spec === '-') return null;
    const m = /^(.*):(\d+)$/.exec(spec), t = load(m[1]);
    return convert(t.frames, Math.min(Number(m[2]), t.frames.length));
  });
  while (tables.length < 8) tables.push(null);
  process.stdout.write(concat(sdsMessages(pack(tables), rom - 1)));
} else { console.error('mode?'); process.exit(2); }
