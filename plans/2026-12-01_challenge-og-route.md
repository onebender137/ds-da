# Per-challenge link previews: `ds-da.ca/challenge/*` route

**Problem:** every challenge link shared the DropBlock bounty poster with "play for sats", because crawlers
(Messenger/FB, iMessage, Discord, Telegram, WhatsApp, X) read the raw HTML and never run the page's JS.

**Frontend side (done, on main with this branch):**
- Posters, 1200×630 JPG: `/challenge/og/{tappycat,dropblock,popper,pipebombs,slipstream}.jpg`,
  `/challenge/og/challenge.jpg` (multi-game + fallback). Bounty posters: `/challenge/og-bounty.jpg` (DropBlock) and `/challenge/og/bounty-tappycat.jpg` (the 100k TappyCat bounty), picked via `OG_BOUNTY`.
- `challenge/index.html` defaults are now the generic poster + "⚔ You've been challenged". Every tag
  the route should rewrite carries `data-og="title|desc|image"` (og:* and twitter:* both).

**Worker side (Danny):** a route on the proxied zone, `ds-da.ca/challenge/*` → the API Worker (or a tiny
separate one). It passes the request to the origin, then rewrites the `data-og` tags from the challenge.
`/challenge/new.html`, the images and the JS fall straight through untouched.

Checklist:
1. Confirm ds-da.ca is orange-cloud proxied (the CNAME file says GitHub Pages; the skill says CF Pages; either works if proxied).
2. Route `ds-da.ca/challenge/*` only. Never `ds-da.ca/*`.
3. Use the internal challenge read (D1) rather than a self-fetch to api.ds-da.ca if you can; the code below uses `getChallengeJSON(env, id)` as a stand-in returning the same shape as GET /api/challenge/:id.
4. Any failure (bad id, D1 error, timeout) = serve the origin page untouched. A broken preview must never break the page.
5. Short edge cache on the rewritten HTML (60 s, `s-maxage`). The query string is part of the cache key, so challenges don't bleed into each other.
6. Smoke: `curl -s 'https://ds-da.ca/challenge/?c=<id>' | grep -E 'og:(title|description|image)'` for a 1v1 invite, an open link, a settled 1v1, a DropBlock bounty, a popper challenge and a bogus id. Then paste a fresh link into the FB Sharing Debugger (developers.facebook.com/tools/debug) and hit "Scrape again".

```js
// ---- ds-da.ca/challenge/* : per-challenge link previews -------------------------------
const OG_BASE = 'https://ds-da.ca/challenge/';
const OG_GAMES = { tappycat: 'TappyCat', dropblock: 'DropBlock', popper: 'Machine Elves', pipebombs: 'Pipebombs', slipstream: 'Slipstream' };
const OG_V = 1; // bump when the poster JPGs change (FB caches images by URL)
// bounty posters by game (a bounty on a game without one falls back to that game's challenge poster)
const OG_BOUNTY = { dropblock: 'og-bounty.jpg?v=2', tappycat: 'og/bounty-tappycat.jpg?v=1' };

function ogFor(d) {
  const games = (d.games || []).filter(g => OG_GAMES[g]);
  const gameTxt = games.map(g => OG_GAMES[g]).join(' + ') || 'Arcade';
  const players = (d.players || []).filter(p => p.status === 'accepted' || p.status === 'invited');
  const creator = d.creator || (players.find(p => p.is_creator) || {}).handle || 'someone';
  const others = players.filter(p => p.handle !== creator);
  const tries = (d.attempts || 1) + ' ' + ((d.attempts || 1) > 1 ? 'tries' : 'try');
  const settled = d.status === 'settled';
  const res = (d.results || []).slice().sort((a, b) => (a.rank || 99) - (b.rank || 99));
  const left = d.closes_at ? Math.max(0, d.closes_at - Date.now()) : 0;
  const leftTxt = left > 36e5 ? Math.round(left / 36e5) + 'h left' : left > 6e4 ? Math.round(left / 6e4) + 'm left' : 'closing now';

  // image: DropBlock bounty → bounty poster; one game → its poster; else the showdown poster
  let image = OG_BASE + 'og/challenge.jpg?v=' + OG_V;
  if (games.length === 1) image = OG_BASE + 'og/' + games[0] + '.jpg?v=' + OG_V;
  if (d.bounty && games.length === 1 && OG_BOUNTY[games[0]]) image = OG_BASE + OG_BOUNTY[games[0]];

  let title, desc;
  if (d.bounty) {
    const sats = Number(d.bounty.prize_sats || 0).toLocaleString('en-US');
    const win = d.bounty.winner_handle || (settled && res[0] && res[0].handle);
    title = win ? `🏆 ${win} took the ${sats} sats pot · ${gameTxt}` : `🏆 ${sats} SATS BOUNTY · ${gameTxt}`;
    desc = win ? 'Bounty settled on BSV. Replay-verified scores. Next one drops soon.'
               : `Top verified score wins. ${tries} · ${leftTxt}. Wallet required.`;
  } else if (settled && res.length >= 2) {
    title = `🏆 ${res[0].handle} beat ${res.length === 2 ? res[1].handle : (res.length - 1) + ' rivals'} · ${gameTxt}`;
    desc = 'Replay-verified result. Think you can do better? Tap for a rematch.';
  } else if (others.length === 1) {
    title = `⚔ ${creator} challenged ${others[0].handle} · ${gameTxt}`;
    desc = `${tries} each · ${leftTxt}. Free to play in your browser. Replay-verified scores.`;
  } else if (others.length > 1) {
    title = `⚔ ${players.length}-way brawl · ${gameTxt}`;
    desc = `${creator} called it. ${tries} each · ${leftTxt}. Free to play, replay-verified.`;
  } else {
    title = `⚔ ${creator} wants a rival · ${gameTxt}`;
    desc = `Think you can beat them? ${tries} · ${leftTxt}. Free to play in your browser.`;
  }
  return { title, desc, image };
}

async function challengePage(request, env, ctx) {
  const url = new URL(request.url);
  const origin = await fetch(request);                       // pass through to the static site
  const id = url.searchParams.get('c');
  const isPage = url.pathname === '/challenge/' || url.pathname === '/challenge/index.html';
  if (!isPage || !id || !/^[0-9A-Za-z-]{8,64}$/.test(id)) return origin;
  if (!(origin.headers.get('content-type') || '').includes('text/html')) return origin;
  let og;
  try {
    const d = await getChallengeJSON(env, id);               // same shape as GET /api/challenge/:id
    if (!d || !d.id) return origin;
    og = ogFor(d);
  } catch (e) { return origin; }                              // never break the page over a preview
  const set = { title: og.title, desc: og.desc, image: og.image };
  const out = new HTMLRewriter()
    .on('meta[data-og]', { element(el) { const k = el.getAttribute('data-og'); if (set[k] != null) el.setAttribute('content', set[k]); } })
    .transform(origin);
  const h = new Headers(out.headers);
  h.set('Cache-Control', 'public, max-age=0, s-maxage=60');
  return new Response(out.body, { status: out.status, headers: h });
}
// in fetch(): if (url.hostname === 'ds-da.ca' && url.pathname.startsWith('/challenge/')) return challengePage(request, env, ctx);
```

**Phase 2 (later):** a true per-challenge card (both pfps, title, scores) rendered to PNG at
`/api/challenge/:id/og.png` (satori + resvg-wasm, fonts bundled, cached per challenge + status). The
per-game posters above stay as the fallback whenever the render fails or isn't cached yet.
