// Offline test of the Polkaman cart: runs the cart's own script against a stub DOM, canvas, Web Audio and fetch.
// usage: node test-cart.mjs <polkaman.html> <inscribed song.mp3> <chart.json>
import fs from 'fs'; import crypto from 'crypto';
const [,, cartPath, songPath, chartPath] = process.argv;
const html = fs.readFileSync(cartPath, 'utf8');
const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
const chartTxt = scripts.find(m => /id="chartData"/.test(m[1]))[2];
const main = scripts[scripts.length - 1][2];
const SONG = new Uint8Array(fs.readFileSync(songPath));
const OP = '4aa69e164333aec171919155849ae825c31e27d192d07fb8d6e6afab4a153877_0';
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

// chart sync: the inlined chart is chart.json, and the ordinal's audio decodes identically to the charted song (checked with ffmpeg separately)
ok(JSON.stringify(JSON.parse(chartTxt)) === JSON.stringify(JSON.parse(fs.readFileSync(chartPath, 'utf8'))), 'inlined chart is identical to chart.json');
ok(main.includes(OP), 'cart points at the song outpoint');
const ids = [...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]);
for (const id of ids) ok(ids.filter(x => x === id).length === 1, 'unique id ' + id) || 0;

let curErrors = null; process.on('unhandledRejection', e => curErrors && curErrors.push(e));
function env({ W = 390, H = 844, fetchImpl, stallMs, preset = {}, tc = null }) {
  const errors = [], els = {}; let now = 0; const rafs = []; const timers = [];
  const ctx = new Proxy({}, { get: (t, k) => k in t ? t[k] : (k === 'createLinearGradient' || k === 'createRadialGradient') ? () => ({ addColorStop() {} }) : () => {}, set: (t, k, v) => { t[k] = v; return true; } });
  const classList = () => { const s = new Set(); return { add: c => s.add(c), remove: c => s.delete(c), toggle: (c, f) => (f ?? !s.has(c)) ? s.add(c) : s.delete(c), contains: c => s.has(c) }; };
  const mk = id => ({ id, textContent: '', innerHTML: '', disabled: false, value: '', hidden: false, style: {}, classList: classList(), dataset: {},
    width: 0, height: 0, getContext: () => ctx, on: {}, addEventListener(k, f) { this.on[k] = f; }, click() { this.onclick && this.onclick(); }, closest: () => null,
    toBlob(cb) { cb({ arrayBuffer: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]).buffer }); } });
  const $ = id => els[id] || (els[id] = mk(id));
  $('chartData').textContent = chartTxt;
  const listeners = {};
  const G = {
    document: { getElementById: $, createElement: () => mk(''), addEventListener() {}, hidden: false },
    location: { hash: '#dev' }, innerWidth: W, innerHeight: H, devicePixelRatio: 2,
    localStorage: (() => { const m = { ...preset }; return { getItem: k => k in m ? m[k] : null, setItem: (k, v) => { m[k] = String(v); } }; })(),
    navigator: { getGamepads() { throw new Error('SecurityError: gamepad blocked by permissions policy'); } },
    performance: { now: () => now * 1000 },
    requestAnimationFrame: f => rafs.push(f),
    addEventListener: (k, f) => (listeners[k] = f),
    setTimeout: (f, ms) => { const t = { at: now + ms / 1000, f }; timers.push(t); return t; }, clearTimeout: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    AbortController, TextDecoder, TextEncoder, crypto: globalThis.crypto, btoa, setInterval: () => 0, Image: class { constructor() { this.complete = true; this.naturalWidth = 100; } },
    fetch: fetchImpl,
  };
  class AC { constructor() { this.state = 'suspended'; this.outputLatency = 0; this.baseLatency = 0; this.destination = {}; }
    get currentTime() { return now; } resume() { this.state = 'running'; return Promise.resolve(); } suspend() { this.state = 'suspended'; return Promise.resolve(); }
    decodeAudioData(b, res, rej) { const u = new Uint8Array(b); const good = u.length === SONG.length && crypto.createHash('sha256').update(u).digest('hex') === crypto.createHash('sha256').update(SONG).digest('hex');
      return new Promise((r, j) => setImmediate(() => good ? (res && res({ duration: 147.67 }), r({ duration: 147.67 })) : (rej && rej(new Error('EncodingError')), j(new Error('EncodingError'))))); }
    createBufferSource() { return { connect() {}, start() {}, stop() {} }; }
    createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
    createGain() { return { connect() {}, gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
    createBiquadFilter() { return { connect() {}, frequency: {} }; } }
  G.AudioContext = AC; G.window = G; if (tc) G.treechat = tc;
  let code = main; if (stallMs) code = code.replace('const STALL_MS = 20000', 'const STALL_MS = ' + stallMs);
  const keys = Object.keys(G);
  try { new Function(...keys, code)(...keys.map(k => G[k])); } catch (e) { errors.push(e); }
  curErrors = errors;
  const step = async (secs, fps = 60) => {   // advance simulated time, running frames and timers
    const end = now + secs;
    while (now < end) { now += 1 / fps;
      for (const t of timers.slice()) if (t.at <= now) { timers.splice(timers.indexOf(t), 1); try { t.f(); } catch (e) { errors.push(e); } }
      const fs_ = rafs.splice(0); for (const f of fs_) { try { f(now * 1000); } catch (e) { errors.push(e); } }
      await new Promise(r => setImmediate(r)); }
  };
  return { $, G, errors, step, get api() { return G.window.__polka; } };
}
const stream = (bytes, chunk = 65536, delay = 0) => new ReadableStream({ async start(c) { for (let i = 0; i < bytes.length; i += chunk) { c.enqueue(bytes.slice(i, i + chunk)); if (delay) await new Promise(r => setTimeout(r, delay)); } c.close(); } });
const searchQ = u => { const m = /search\?q=([^&]+)/.exec(u); return m ? JSON.parse(Buffer.from(decodeURIComponent(m[1]), 'base64').toString()).map : null; };
const jsonResp = j => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => j });
const okResp = b => ({ ok: true, status: 200, headers: { get: k => k === 'Content-Length' ? String(b.length) : null }, body: stream(b) });
const log = [];
const fetchOf = map => async (url, opt) => { log.push(url); const h = map(url, opt); if (h instanceof Error) throw h; return h; };
async function waitLoad(e, secs = 5) { for (let i = 0; i < secs * 10 && e.$('go').textContent === 'LOADING…'; i++) await e.step(0.1); }

console.log('A · GorillaPool serves the song');
{ log.length = 0; const e = env({ fetchImpl: fetchOf(u => u.includes('gorillapool') ? okResp(SONG) : new Error('should not be asked')) });
  await waitLoad(e); ok(e.$('go').textContent === 'PLAY' && !e.$('go').disabled, 'PLAY enabled'); const ct = log.filter(u => u.includes('/content/')); ok(ct.length === 1 && ct[0] === 'https://ordinals.gorillapool.io/content/' + OP, 'one song fetch, to gorillapool content/<outpoint>');
  ok(e.$('loadBar').hidden && !e.$('load').textContent, 'loader cleared'); ok(e.errors.length === 0, 'no exceptions (gamepad blocked by the frame)' + (e.errors[0] ? ': ' + e.errors[0].stack : '')); }

console.log('B · GorillaPool 503, ORDFS serves it');
{ log.length = 0; const e = env({ fetchImpl: fetchOf(u => u.includes('gorillapool') ? { ok: false, status: 503, headers: { get: () => null } } : okResp(SONG)) });
  await waitLoad(e); ok(e.$('go').textContent === 'PLAY', 'PLAY enabled'); ok(log.includes('https://ordfs.network/' + OP), 'fell back to ordfs.network/<outpoint>'); ok(e.errors.length === 0, 'no exceptions'); }

console.log('C · GorillaPool hangs, then ORDFS (stall timeout shortened to 2 s for the test)');
{ log.length = 0; const e = env({ stallMs: 2000, fetchImpl: fetchOf((u, o) => u.includes('gorillapool') ? new Promise((_, rej) => o.signal.addEventListener('abort', () => { const x = new Error('aborted'); x.name = 'AbortError'; rej(x); })) : okResp(SONG)) });
  await e.step(1); ok(/GorillaPool/.test(e.$('load').textContent), 'shows it is waiting on GorillaPool: "' + e.$('load').textContent + '"');
  await waitLoad(e, 8); ok(e.$('go').textContent === 'PLAY', 'gave up after the stall and played from ORDFS'); }

console.log('D · gateway returns junk (an HTML error page with 200), ORDFS good');
{ log.length = 0; const junk = new TextEncoder().encode('<html>oops</html>'); const e = env({ fetchImpl: fetchOf(u => u.includes('gorillapool') ? okResp(junk) : okResp(SONG)) });
  await waitLoad(e); ok(e.$('go').textContent === 'PLAY', 'undecodable bytes skipped, played from ORDFS'); }

console.log('E · both fail, then TRY AGAIN works');
{ let up = false; const e = env({ fetchImpl: fetchOf(u => up ? okResp(SONG) : new Error('Failed to fetch')) });
  await waitLoad(e); ok(e.$('go').disabled && e.$('go').textContent === 'NO SONG YET', 'PLAY stays off'); ok(!e.$('retry').hidden, 'TRY AGAIN shown');
  ok(e.$('load').classList.contains('err') && /GorillaPool: Failed to fetch · ORDFS: Failed to fetch/.test(e.$('load').textContent), 'error says what failed: "' + e.$('load').textContent + '"');
  up = true; e.$('retry').click(); await waitLoad(e); ok(e.$('go').textContent === 'PLAY' && e.$('retry').hidden, 'retry loaded the song'); }

const CH = JSON.parse(chartTxt);
for (const [W, H, label] of [[390, 844, 'phone portrait'], [844, 390, 'phone landscape'], [360, 360, 'small square frame'], [1280, 720, 'desktop']]) {
  console.log(`F · watch mode, whole song, ${label} ${W}x${H}`);
  for (const d of ['easy', 'normal', 'hard']) {
    const e2 = env({ W, H, fetchImpl: fetchOf(() => okResp(SONG)), preset: { 'polkaman:diff': d } });
    await waitLoad(e2); e2.$('watch').click(); await e2.step(152, 30);
    const s = e2.api.state();
    ok(s.state === 'end' && s.counts.perfect === CH.charts[d].length && s.counts.miss === 0 && e2.errors.length === 0 && !e2.$('end').hidden,
      `${d}: ${s.counts.perfect}/${CH.charts[d].length} perfect, ended, ${e2.errors.length} exceptions` + (e2.errors[0] ? ' ' + e2.errors[0].stack : ''));
  }
}

console.log('G · a player tapping exactly on the chart times (normal, phone portrait)');
{ const e = env({ fetchImpl: fetchOf(() => okResp(SONG)) }); await waitLoad(e); e.$('go').click();
  const notes = CH.charts.normal; let i = 0;
  // song time = now - startAt; startAt = click time + 2 s
  const t0 = e.G.performance.now() / 1000 + 2;
  while (i < notes.length) { const target = t0 + notes[i][0]; const dt = target - e.G.performance.now() / 1000; if (dt > 0) await e.step(dt, 1 / Math.max(dt, 1e-4) > 1000 ? 1000 : 1 / dt);
    while (i < notes.length && t0 + notes[i][0] <= e.G.performance.now() / 1000 + 1e-6) { e.api.hit(notes[i][1]); i++; } }
  await e.step(4, 30); const s = e.api.state();
  ok(s.state === 'end' && s.counts.perfect + s.counts.good === notes.length && s.counts.whiff === 0 && s.counts.miss === 0, `hit ${s.counts.perfect} perfect + ${s.counts.good} good of ${notes.length}, ${s.counts.whiff} whiffs`);
  ok(e.$('eGrade').textContent === 'S', 'grade S'); ok(e.errors.length === 0, 'no exceptions'); }


// ================= v2: on-chain leaderboard, tip jar, songs found on chain, song drop =================
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function h160(addr) { let n = 0n; for (const ch of addr) n = n * 58n + BigInt(B58.indexOf(ch)); let h = n.toString(16).padStart(50, '0'); return h.slice(2, 42); }
const PAY = '1JWnWzLGv9HKRZ8oqV7ZVYUxFEkMvJoHyL', OWNER = '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', OTHER = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const FAKE_ORD = '1A3odL' + 'Qx7'.repeat(6) + '9ESBe';   // matches the built-in pattern for DSDA's ordinals wallet
// parse a 1Sat inscription script: content type, content, P2PKH hash, MAP
function parseIns(hexs) {
  const b = Buffer.from(hexs, 'hex'); let i = 0; const out = { pushes: [] };
  const rd = () => { const op = b[i++]; if (op === 0) return Buffer.alloc(0); let n;
    if (op < 76) n = op; else if (op === 0x4c) { n = b[i]; i += 1; } else if (op === 0x4d) { n = b.readUInt16LE(i); i += 2; } else if (op === 0x4e) { n = b.readUInt32LE(i); i += 4; } else return { op };
    const d = b.subarray(i, i + n); i += n; return d; };
  if (b[0] !== 0 || b[1] !== 0x63) return null; i = 2;
  if (rd().toString() !== 'ord' || b[i++] !== 0x51) return null;
  out.type = rd().toString(); if (b[i++] !== 0) return null; out.data = rd(); if (b[i++] !== 0x68) return null;
  if (b.subarray(i, i + 3).toString('hex') !== '76a914') return null; out.pkh = b.subarray(i + 3, i + 23).toString('hex'); i += 25;
  if (b[i++] !== 0x6a) return null; const pre = rd().toString(), set = rd().toString(); if (pre !== '1PuQa7K62MiKCtssSLKy1kh56WWU7MtUR5' || set !== 'SET') return null;
  out.map = {}; while (i < b.length) { const k = rd().toString(), v = rd().toString(); out.map[k] = v; }
  return out;
}
function fakeTC(viewer, { refuse = false, users = {}, viewerIsOwner = false } = {}) {
  const t = { calls: [], viewerAsked: 0, ctx: { version: 2, capabilities: [], viewerIsOwner } };
  t.context = async () => t.ctx;
  t.viewer = async () => { t.viewerAsked++; return viewer; };
  t.users = async a => Object.fromEntries(a.filter(x => users[x]).map(x => [x, { username: users[x] }]));
  t.wallet = () => ({ createAction: async a => { t.calls.push(a); if (refuse) throw Object.assign(new Error('User rejected the action'), { code: 4001 }); return { txid: crypto.randomBytes(32).toString('hex') }; } });
  return t;
}
const CHART2 = JSON.parse(JSON.stringify(CH)); CHART2.title = 'Beer Barrel Test'; for (const d of ['easy', 'normal', 'hard']) CHART2.charts[d] = CHART2.charts[d].filter((_, i) => i % 2 === 0);
const C2_OP = 'c2'.repeat(32) + '_0', C3_OP = 'c3'.repeat(32) + '_0', BAD_OP = 'c4'.repeat(32) + '_0', A2 = 'a2'.repeat(32) + '_0';
const rowOf = (op, owner, map) => ({ outpoint: op, owner, origin: { outpoint: op, data: { map } } });
const scoreRow = (owner, diff, score, ms, name, song = 'prevails') => rowOf(crypto.randomBytes(32).toString('hex') + '_0', owner, { app: 'polkaman', type: 'score', song, diff, score: String(score), ms: String(ms), name, grade: 'A' });
const nN = CH.charts.normal.length;
function chainFetch({ scores = [], charts = [], songRows = [], c2 = CHART2 } = {}) {
  return fetchOf(u => {
    const q = searchQ(u);
    if (q) { if (q.type === 'score') return jsonResp(scores.filter(r => r.origin.data.map.song === q.song)); if (q.type === 'chart') return jsonResp(charts); if (q.type === 'song-test') return jsonResp(songRows); return jsonResp([]); }
    if (u.endsWith('/content/' + OP) || u.endsWith('/content/' + A2)) return okResp(SONG);
    if (u.endsWith('/content/' + C2_OP) || u.endsWith('/content/' + C3_OP)) return okResp(new TextEncoder().encode(JSON.stringify(c2)));
    return { ok: false, status: 404, headers: { get: () => null } };
  });
}
const strip = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

console.log('H · leaderboard read from chain (normal)');
{ const scores = [scoreRow(OTHER, 'normal', 52000, 147000, 'cardname1'), scoreRow(OTHER, 'normal', 41000, 147000, 'cardname1'), scoreRow(OWNER, 'normal', 61000, 147000, 'x'),
    scoreRow(FAKE_ORD, 'normal', nN * 800 + 1, 147000, 'cheater'), scoreRow(FAKE_ORD, 'normal', 99999, 5000, 'tooshort'), scoreRow(OTHER, 'hard', 70000, 147000, 'cardname1'),
    scoreRow(OTHER, 'normal', 90000, 147000, 'othersong', 'zzzz')];
  const e = env({ tc: fakeTC(null, { users: { [OTHER]: 'alice', [OWNER]: 'bender' } }), fetchImpl: chainFetch({ scores }) });
  await waitLoad(e); await e.step(0.5);
  const t = strip(e.$('mBoard').innerHTML);
  ok(!e.$('mBoard').hidden && /High scores · Normal/.test(t), 'menu shows the Normal board: "' + t.slice(0, 120) + '"');
  ok(t.indexOf('bender') >= 0 && t.indexOf('bender') < t.indexOf('alice') && /61,000/.test(t) && /52,000/.test(t) && !/41,000/.test(t), 'best per player, highest first, names from Treechat');
  ok(!/cheater|tooshort|70,000|90,000/.test(t), 'drops impossible scores, short runs, other charts and other songs');
  e.$('diffs').on.click({ target: { closest: () => ({ dataset: { d: 'hard' } }) } }); ok(/High scores · Hard/.test(strip(e.$('mBoard').innerHTML)) && /70,000/.test(e.$('mBoard').innerHTML), 'switching to Hard shows the Hard board');
  ok(e.errors.length === 0, 'no exceptions' + (e.errors[0] ? ': ' + e.errors[0].stack : '')); }

console.log('I · songs found on chain: only charts held by the DSDA wallet');
{ const charts = [rowOf(C3_OP, OWNER, { app: 'polkaman', type: 'chart', audio: A2, title: 'Via song-1 owner', artist: 'Polkahole' }),
    rowOf(BAD_OP, OTHER, { app: 'polkaman', type: 'chart', audio: A2, title: 'Impostor song' }),
    rowOf('c5'.repeat(32) + '_0', FAKE_ORD, { app: 'polkaman', type: 'chart', audio: 'not-an-outpoint', title: 'Broken' }),
    rowOf(C2_OP, FAKE_ORD, { app: 'polkaman', type: 'chart', audio: A2, title: 'Beer <b>Barrel</b>', artist: 'Polkahole', bytes: String(SONG.length) })];   // newest first, as GorillaPool sends
  const songRows = [rowOf(OP, OWNER, { app: 'polkaman', type: 'song-test' })];
  log.length = 0; const e = env({ tc: fakeTC(null), fetchImpl: chainFetch({ charts, songRows }) });
  await waitLoad(e); await e.step(0.5);
  const h = e.$('songs').innerHTML;
  ok(!e.$('songs').hidden && (h.match(/class="song"/g) || []).length === 3, 'song list shows 3 songs: built-in + 2 trusted');
  ok(!/Impostor|Broken/.test(h), 'skips a chart held by someone else and one with a bad audio outpoint');
  ok(h.indexOf('Beer') < h.indexOf('Via song-1') && !/<b>Barrel/.test(h), 'oldest first, titles escaped');
  e.$('songs').on.click({ target: { closest: () => ({ dataset: { i: '1' } }) } });
  ok(e.$('mTitle').textContent === 'Beer Barrel', 'title switches to the picked song ("' + e.$('mTitle').textContent + '")');
  await waitLoad(e);
  ok(e.$('go').textContent === 'PLAY' && log.some(u => u.endsWith('/content/' + C2_OP)) && log.some(u => u.endsWith('/content/' + A2)), 'loaded its chart and its audio from chain');
  ok(e.$('diffs').innerHTML.includes(CHART2.charts.normal.length + ' notes'), 'difficulty buttons show the new chart');
  e.$('watch').click(); await e.step(152, 30); const s = e.api.state();
  ok(s.state === 'end' && s.n === CHART2.charts.normal.length && s.counts.perfect === s.n, `new song plays to the end: ${s.counts.perfect}/${s.n} perfect`);
  ok(e.errors.length === 0, 'no exceptions' + (e.errors[0] ? ': ' + e.errors[0].stack : '')); }

async function playSome(e, secs) {   // start a real run, tap the chart exactly for `secs`, then end it
  e.$('go').click(); const notes = CH.charts.normal; let i = 0; const t0 = e.G.performance.now() / 1000 + 2;
  while (i < notes.length && notes[i][0] < secs) { const target = t0 + notes[i][0]; const dt = target - e.G.performance.now() / 1000; if (dt > 0) await e.step(dt, 1 / Math.max(dt, 1e-4) > 1000 ? 1000 : 1 / dt);
    while (i < notes.length && t0 + notes[i][0] <= e.G.performance.now() / 1000 + 1e-6) { e.api.hit(notes[i][1]); i++; } }
  e.api.end(); return e.api.state();
}
console.log('J · post a score card');
{ const tc = fakeTC({ username: 'bender', ordinalsAddress: OWNER, paymentAddress: PAY });
  const e = env({ tc, fetchImpl: chainFetch({ scores: [scoreRow(OTHER, 'normal', 300, 147000, 'alice')] }) }); await waitLoad(e); await e.step(0.3);
  const s = await playSome(e, 40); await e.step(0.2);
  ok(/id="postBtn"/.test(e.$('ePost').innerHTML), 'end card offers POST MY SCORE ON CHAIN (score ' + s.score + ')');
  ok(!e.$('tipJar').hidden && /250k/.test(e.$('tipJar').innerHTML), 'tip jar shows 100k / 250k / 1M');
  e.$('postBtn').click(); await e.step(0.5);
  ok(tc.viewerAsked === 1 && tc.calls.length === 1, 'asked Treechat to connect, then one createAction');
  const o = tc.calls[0] && tc.calls[0].outputs; const p = o && parseIns(o[0].lockingScript);
  ok(o && o.length === 1 && o[0].satoshis === 1 && p && p.type === 'image/png' && p.data[0] === 0x89, 'one 1-sat output: a PNG inscription');
  ok(p && p.pkh === h160(OWNER), 'inscribed to the player\'s ordinals address');
  ok(p && p.map.app === 'polkaman' && p.map.type === 'score' && p.map.song === 'prevails' && p.map.diff === 'normal' && p.map.score === String(s.score) && p.map.name === 'bender' && +p.map.ms > 20000, 'MAP tags: ' + JSON.stringify(p && p.map));
  ok(/On the board at #1/.test(e.$('ePost').innerHTML) && !/postBtn/.test(e.$('ePost').innerHTML), 'says it is on the board at #1, no second post button');
  ok(/class="me"/.test(e.$('eBoard').innerHTML) && /\*/.test(e.$('eBoard').innerHTML), 'board shows your pending row highlighted');
  // a worse run doesn't offer a post
  await playSome(e, 22); await e.step(0.2); ok(!/postBtn/.test(e.$('ePost').innerHTML) && /Beat it to post again/.test(e.$('ePost').innerHTML), 'a lower score is not offered for posting');
  ok(e.errors.length === 0, 'no exceptions' + (e.errors[0] ? ': ' + e.errors[0].stack : '')); }

console.log('K · tips');
{ const tc = fakeTC({ username: 'fan', ordinalsAddress: OTHER, paymentAddress: OTHER });
  const e = env({ tc, fetchImpl: chainFetch() }); await waitLoad(e); await e.step(0.3); await playSome(e, 25); await e.step(0.1);
  e.$('tipJar').on.click({ target: { closest: () => ({ dataset: { n: '250000' } }) } }); await e.step(0.3);
  const o = tc.calls[0] && tc.calls[0].outputs;
  ok(o && o.length === 1 && o[0].satoshis === 250000 && o[0].lockingScript === '76a914' + h160(PAY) + '88ac', '250k tip: one output, 250,000 sats, P2PKH to the creator ' + PAY);
  ok(/Danke! 250,000 sats/.test(e.$('tipJar').innerHTML), 'thanks the player');
  e.$('tipJar').on.click({ target: { closest: () => ({ dataset: { n: '5' } }) } }); await e.step(0.2); ok(tc.calls.length === 1, 'an amount that is not on the buttons is ignored');
  const tc2 = fakeTC({ username: 'fan', ordinalsAddress: OTHER }, { refuse: true }); const e2 = env({ tc: tc2, fetchImpl: chainFetch() }); await waitLoad(e2); await playSome(e2, 25);
  e2.$('tipJar').on.click({ target: { closest: () => ({ dataset: { n: '1000000' } }) } }); await e2.step(0.3);
  ok(/No tip sent: User rejected the action/.test(e2.$('tipJar').innerHTML) && !/disabled/.test(e2.$('tipJar').innerHTML), 'a declined tip says so and the buttons come back');
  ok(e.errors.length + e2.errors.length === 0, 'no exceptions'); }

console.log('L · song drop (DSDA wallet only)');
{ const songRows = [rowOf(OP, OWNER, { app: 'polkaman', type: 'song-test' })];
  const fan = fakeTC({ username: 'fan', ordinalsAddress: OTHER, paymentAddress: OTHER });
  const ef = env({ tc: fan, fetchImpl: chainFetch({ songRows }) }); await waitLoad(ef); await ef.step(0.3); ef.$('connect').click(); await ef.step(0.2);
  ok(ef.$('dropBtn').hidden, 'hidden for any other wallet');
  const tc = fakeTC({ username: 'bender', ordinalsAddress: OWNER, paymentAddress: PAY });
  const e = env({ tc, fetchImpl: chainFetch({ songRows }) }); await waitLoad(e); await e.step(0.3);
  ok(e.$('dropBtn').hidden && !e.$('connect').hidden, 'before connecting: CONNECT shown, SONG DROP hidden');
  e.$('connect').click(); await e.step(0.2); ok(!e.$('dropBtn').hidden && e.$('connect').hidden, 'connected as the DSDA wallet: SONG DROP shown');
  e.$('dropBtn').click(); ok(!e.$('drop').hidden && e.$('menu').hidden && e.$('dGo').disabled, 'drop screen opens, nothing to inscribe yet');
  e.$('dOp').value = 'nope'; e.$('dOp').on.input(); ok(e.$('dGo').disabled && /should look like/.test(e.$('dInfo').innerHTML), 'a bad outpoint is caught');
  e.$('dOp').value = '';
  e.$('dMp3').files = [{ arrayBuffer: async () => SONG.slice().buffer }]; await e.$('dMp3').on.change({ target: e.$('dMp3') });
  const c2txt = JSON.stringify(CHART2); e.$('dChart').files = [{ arrayBuffer: async () => new TextEncoder().encode(c2txt).buffer }]; await e.$('dChart').on.change({ target: e.$('dChart') });
  ok(e.$('dTitle').value === 'Beer Barrel Test', 'title filled from the chart');
  ok(!e.$('dGo').disabled && /INSCRIBE THE SONG AND ITS CHART/.test(e.$('dGo').textContent) && /sats/.test(e.$('dInfo').innerHTML), 'ready: "' + strip(e.$('dInfo').innerHTML).slice(0, 140) + '"');
  e.$('dGo').click(); await e.step(0.5);
  const [c1, c2] = tc.calls; const p1 = c1 && parseIns(c1.outputs[0].lockingScript), p2 = c2 && parseIns(c2.outputs[0].lockingScript);
  ok(p1 && p1.type === 'audio/mpeg' && Buffer.compare(p1.data, Buffer.from(SONG)) === 0 && p1.pkh === h160(OWNER) && p1.map.type === 'song' && c1.outputs[0].satoshis === 1, 'first: the whole MP3 (' + SONG.length + ' B, PUSHDATA4) to your ordinals address, MAP type=song');
  const txid1 = c1 && c1.outputs && null;
  ok(p2 && p2.type === 'application/json' && JSON.stringify(JSON.parse(p2.data.toString())) === c2txt && p2.map.type === 'chart' && /^[0-9a-f]{64}_0$/.test(p2.map.audio) && p2.map.title === 'Beer Barrel Test', 'second: the chart, MAP type=chart audio=<the MP3 outpoint>');
  ok((e.$('songs').innerHTML.match(/class="song"/g) || []).length === 2 && /is on the chain and in your song list now/.test(e.$('dInfo').innerHTML), 'the new song is in the list straight away');
  e.$('dClose').click(); ok(!e.$('menu').hidden && e.$('drop').hidden, 'back to the menu');
  ok(e.errors.length === 0 && ef.errors.length === 0, 'no exceptions' + (e.errors[0] ? ': ' + e.errors[0].stack : '')); }

console.log('M · outside Treechat');
{ const e = env({ fetchImpl: chainFetch() }); await waitLoad(e); await e.step(0.3); await playSome(e, 25); await e.step(0.1);
  ok(/Open Polkaman on Treechat/.test(e.$('ePost').innerHTML) && e.$('tipJar').hidden && e.$('connect').hidden && e.$('dropBtn').hidden, 'no post button, no tip jar, no connect, no drop');
  ok(e.errors.length === 0, 'no exceptions'); }

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);

