// Offline fake-Treechat test of the v6 stream-test cart: runs the cart's own script with a stub DOM + fake wallet.
// usage: S=<1..5> node test-fakehost.mjs polkaman-streamtest-v6.html ../song.mp3   (the process stays up after the result; Ctrl-C)
import fs from 'fs';
const [,, cartPath, songPath] = process.argv;
const html = fs.readFileSync(cartPath, 'utf8');
const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
const clipB64 = scripts.find(m => /id="clip"/.test(m[1]))[2].trim();
const main = scripts[scripts.length - 1][2];
const song = new Uint8Array(fs.readFileSync(songPath));
const clip = Uint8Array.from(Buffer.from(clipB64, 'base64'));

function parse(hex) {   // parse an ord envelope + MAP back out of a locking script
  const b = Buffer.from(hex, 'hex'); let i = 0;
  const op = () => b[i++];
  const rd = () => { const o = op(); let n;
    if (o === 0) return Buffer.alloc(0);
    if (o < 76) n = o; else if (o === 0x4c) { n = b[i]; i += 1; } else if (o === 0x4d) { n = b.readUInt16LE(i); i += 2; } else if (o === 0x4e) { n = b.readUInt32LE(i); i += 4; } else throw new Error('not a push ' + o);
    const d = b.subarray(i, i + n); i += n; return d; };
  if (op() !== 0x00 || op() !== 0x63) throw new Error('no OP_FALSE OP_IF');
  if (rd().toString() !== 'ord') throw new Error('no ord');
  if (op() !== 0x51) throw new Error('no OP_1'); const type = rd().toString();
  if (op() !== 0x00) throw new Error('no OP_0'); const data = rd();
  if (op() !== 0x68) throw new Error('no OP_ENDIF');
  const p2pkh = b.subarray(i, i + 25).toString('hex'); i += 25;
  if (op() !== 0x6a) throw new Error('no OP_RETURN');
  const prefix = rd().toString(), set = rd().toString(), map = {};
  while (i < b.length) { const k = rd().toString(); map[k] = rd().toString(); }
  return { type, data, p2pkh, prefix, set, map };
}

async function run(name, caps, act) {
  const els = {}, logs = [];
  const mk = id => ({ id, textContent: '', disabled: false, value: '', className: '', scrollTop: 0, hidden: false, children: [],
    appendChild(c) { this.children.push(c); if (id === 'log') logs.push(c.textContent); }, append(...c) { this.children.push(...c); }, click() {} });
  const $ = id => els[id] || (els[id] = mk(id));
  $('clip').textContent = clipB64;
  const actions = [];
  globalThis.document = { getElementById: $, createElement: () => mk('') };
  globalThis.window = globalThis; globalThis.location = { hash: '#dev' };
  const mem = {}; globalThis.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
  globalThis.fetch = async () => { throw new Error('no network in test'); };
  let txn = 0;
  globalThis.treechat = {
    context: async () => ({ app: 'test' }),
    viewer: async () => ({ username: 'bender', ordinalsAddress: '1BoatSLRHtKNngkdXEeobR76b53LETtpyT' }),
    wallet: () => ({ createAction: async ({ outputs }) => {
      for (const [j, o] of outputs.entries()) if (/^[0-9a-f]+$/.test(o.lockingScript) === false || o.lockingScript.length / 2 > caps.out) throw new Error('outputs[' + j + '].lockingScript must be hex');
      if (outputs.length < 1 || outputs.length > 100) throw new Error('outputs must list 1-100 outputs');
      if (outputs.reduce((n, o) => n + o.lockingScript.length / 2, 0) > caps.total) throw new Error('outputs are too large in total');
      if (caps.cancel) throw { message: 'User rejected the request', code: 4001 };
      actions.push(outputs); return { txid: (++txn).toString(16).padStart(64, '0') };
    } }) };
  new Function(main)();
  await new Promise(r => setTimeout(r, 50));
  await $('conn').onclick(); await new Promise(r => setTimeout(r, 50));
  await act($); globalThis.__logs = logs;
  const t = Date.now(); while (Date.now() - t < 20000) { if (logs.some(l => /WHOLE SONG WENT THROUGH|parts sent|stopped|every part|parts failed/.test(l))) break; await new Promise(r => setTimeout(r, 50)); }
  await new Promise(r => setTimeout(r, 100));
  console.log('\n=== ' + name + ' ===');
  for (const l of logs) console.log('  ' + l.slice(0, 200));
  return actions;
}
const check = (c, m) => { if (!c) { console.log('FAIL: ' + m); process.exitCode = 1; } else console.log('PASS: ' + m); };
const pick = $ => $('pick').onchange({ target: { files: [{ name: 'The Polka Man Prevails.mp3', size: song.length, arrayBuffer: async () => song.buffer.slice(song.byteOffset, song.byteOffset + song.length) }], value: '' } });
const P2 = '76a914' + '6f6b5c6d5d0e4d5d6d0f8e3c4d3b4a5c6d7e8f90'.slice(0, 0);

if (false) { const a = await run("old limits only", { out: 16 * 1024, total: 400 * 1024 }, pick); console.log("actions", a.length); process.exit(0); }
if (process.env.S === '1') { // 1: limits lifted -> one whole inscription
var a = await run('lifted: full song goes whole', { out: 60e6, total: 60e6 }, pick);
check(a.length === 1 && a[0].length === 1, 'one action, one output');
var p = parse(a[0][0].lockingScript);
check(Buffer.compare(p.data, Buffer.from(song)) === 0, 'song bytes identical (' + p.data.length + ' B), via ' + a[0][0].lockingScript.slice(0, 0) + 'push opcode ' + Buffer.from(a[0][0].lockingScript, 'hex')[16 + 0].toString(16));
check(p.type === 'audio/mpeg' && p.prefix === '1PuQa7K62MiKCtssSLKy1kh56WWU7MtUR5' && p.set === 'SET', 'envelope + MAP prefix right');
check(p.map.app === 'polkaman' && p.map.type === 'song-test' && p.map.bytes === String(song.length) && p.map.song.length === 16 && p.map.title === 'The Polka Man Prevails' && p.map.v === '1', 'MAP ' + JSON.stringify(p.map));
check(p.p2pkh.startsWith('76a914') && p.p2pkh.endsWith('88ac'), 'pays to the viewer P2PKH ' + p.p2pkh);
}

if (process.env.S === '2') { // 2: built-in clip whole
a = await run('lifted: built-in clip whole', { out: 60e6, total: 60e6 }, $ => $('ins').onclick());
p = parse(a[0][0].lockingScript); check(a.length === 1 && Buffer.compare(p.data, Buffer.from(clip)) === 0, 'clip bytes identical (' + p.data.length + ' B)');
}

if (process.env.S === '3') { // 3: still capped (600 KB per output, 1.2 MB per action) -> falls back to parts
a = await run('capped: whole refused, parts fallback', { out: 600 * 1024, total: 1200 * 1024 }, pick);
const parts = a.flat().map(o => parse(o.lockingScript));
const of = +parts[0].map.of; const byI = {}; for (const q of parts) byI[+q.map.part] = q.data;
check(Object.keys(byI).length === of && parts.every(q => q.map.type === 'song-part' && q.map.song === parts[0].map.song), of + ' parts, ' + a.length + ' actions, all tagged song-part with one song id');
check(Buffer.compare(Buffer.concat([...Array(of).keys()].map(i => byI[i])), Buffer.from(song)) === 0, 'parts stitch back to the exact song');
}

if (process.env.S === '4') { // 4: old limits (16 KB per output, ~400 KB per action)
a = await run('old limits: 16 KB parts', { out: 16 * 1024, total: 400 * 1024 }, pick);
const p4 = a.flat().map(o => parse(o.lockingScript)); const b4 = {}; for (const q of p4) b4[+q.map.part] = q.data;
check(Buffer.compare(Buffer.concat([...Array(+p4[0].map.of).keys()].map(i => b4[i])), Buffer.from(song)) === 0, p4.length + ' x 15 KB parts in ' + a.length + ' actions stitch back exactly');
}

if (process.env.S === '5') { // 5: user cancels the whole-song confirm -> no fallback, nothing sent
a = await run('cancel: no fallback', { out: 60e6, total: 60e6, cancel: true }, pick);
check(a.length === 0, 'nothing sent after a cancel');
}
