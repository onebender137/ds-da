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

function env({ W = 390, H = 844, fetchImpl, stallMs, preset = {} }) {
  const errors = [], els = {}; let now = 0; const rafs = []; const timers = [];
  const ctx = new Proxy({}, { get: (t, k) => k in t ? t[k] : (k === 'createLinearGradient' || k === 'createRadialGradient') ? () => ({ addColorStop() {} }) : () => {}, set: (t, k, v) => { t[k] = v; return true; } });
  const classList = () => { const s = new Set(); return { add: c => s.add(c), remove: c => s.delete(c), toggle: (c, f) => (f ?? !s.has(c)) ? s.add(c) : s.delete(c), contains: c => s.has(c) }; };
  const mk = id => ({ id, textContent: '', innerHTML: '', disabled: false, value: '', hidden: false, style: {}, classList: classList(), dataset: {},
    width: 0, height: 0, getContext: () => ctx, addEventListener() {}, click() { this.onclick && this.onclick(); }, closest: () => null });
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
    AbortController, TextDecoder, Image: class { constructor() { this.complete = true; this.naturalWidth = 100; } },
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
  G.AudioContext = AC; G.window = G;
  let code = main; if (stallMs) code = code.replace('const STALL_MS = 20000', 'const STALL_MS = ' + stallMs);
  const keys = Object.keys(G);
  try { new Function(...keys, code)(...keys.map(k => G[k])); } catch (e) { errors.push(e); }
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
const okResp = b => ({ ok: true, status: 200, headers: { get: k => k === 'Content-Length' ? String(b.length) : null }, body: stream(b) });
const log = [];
const fetchOf = map => async (url, opt) => { log.push(url); const h = map(url, opt); if (h instanceof Error) throw h; return h; };
async function waitLoad(e, secs = 5) { for (let i = 0; i < secs * 10 && e.$('go').textContent === 'LOADING…'; i++) await e.step(0.1); }

console.log('A · GorillaPool serves the song');
{ log.length = 0; const e = env({ fetchImpl: fetchOf(u => u.includes('gorillapool') ? okResp(SONG) : new Error('should not be asked')) });
  await waitLoad(e); ok(e.$('go').textContent === 'PLAY' && !e.$('go').disabled, 'PLAY enabled'); ok(log.length === 1 && log[0] === 'https://ordinals.gorillapool.io/content/' + OP, 'one fetch, to gorillapool content/<outpoint>');
  ok(e.$('loadBar').hidden && !e.$('load').textContent, 'loader cleared'); ok(e.errors.length === 0, 'no exceptions (gamepad blocked by the frame)' + (e.errors[0] ? ': ' + e.errors[0].stack : '')); }

console.log('B · GorillaPool 503, ORDFS serves it');
{ log.length = 0; const e = env({ fetchImpl: fetchOf(u => u.includes('gorillapool') ? { ok: false, status: 503, headers: { get: () => null } } : okResp(SONG)) });
  await waitLoad(e); ok(e.$('go').textContent === 'PLAY', 'PLAY enabled'); ok(log[1] === 'https://ordfs.network/' + OP, 'fell back to ordfs.network/<outpoint>'); ok(e.errors.length === 0, 'no exceptions'); }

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

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
