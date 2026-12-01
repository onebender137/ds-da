// CF Pages Function: per-challenge link previews (OG / Twitter meta tags).
// Intercepts /challenge/* — rewrites the data-og meta tags from the live
// challenge data. Any failure (bad id, API error, timeout) = serve the origin
// page untouched. A broken preview must never break the page.
//
// Spec: plans/2026-12-01_challenge-og-route.md

const OG_BASE = 'https://ds-da.ca/challenge/';
const OG_GAMES = {
  tappycat: 'TappyCat',
  dropblock: 'DropBlock',
  popper: 'Machine Elves',
  pipebombs: 'Pipebombs',
  slipstream: 'Slipstream',
};
const OG_V = 1; // bump when the poster JPGs change (FB caches images by URL)

function ogFor(d) {
  const games = (d.games || []).filter((g) => OG_GAMES[g]);
  const gameTxt = games.map((g) => OG_GAMES[g]).join(' + ') || 'Arcade';
  const players = (d.players || []).filter(
    (p) => p.status === 'accepted' || p.status === 'invited',
  );
  const creator =
    d.creator || (players.find((p) => p.is_creator) || {}).handle || 'someone';
  const others = players.filter((p) => p.handle !== creator);
  const tries =
    (d.attempts || 1) + ' ' + ((d.attempts || 1) > 1 ? 'tries' : 'try');
  const settled = d.status === 'settled';
  const res = (d.results || []).slice().sort((a, b) => (a.rank || 99) - (b.rank || 99));
  const left = d.closes_at ? Math.max(0, d.closes_at - Date.now()) : 0;
  const leftTxt =
    left > 36e5
      ? Math.round(left / 36e5) + 'h left'
      : left > 6e4
        ? Math.round(left / 6e4) + 'm left'
        : 'closing now';

  // image: one game -> its poster; DropBlock bounty -> bounty poster; else the showdown poster
  let image = OG_BASE + 'og/challenge.jpg?v=' + OG_V;
  if (games.length === 1) image = OG_BASE + 'og/' + games[0] + '.jpg?v=' + OG_V;
  if (d.bounty && games.length === 1 && games[0] === 'dropblock')
    image = OG_BASE + 'og-bounty.jpg?v=2';

  let title, desc;
  if (d.bounty) {
    const sats = Number(d.bounty.prize_sats || 0).toLocaleString('en-US');
    const win = d.bounty.winner_handle || (settled && res[0] && res[0].handle);
    title = win
      ? `🏆 ${win} took the ${sats} sats pot · ${gameTxt}`
      : `🏆 ${sats} SATS BOUNTY · ${gameTxt}`;
    desc = win
      ? 'Bounty settled on BSV. Replay-verified scores. Next one drops soon.'
      : `Top verified score wins. ${tries} · ${leftTxt}. Wallet required.`;
  } else if (settled && res.length >= 2) {
    title = `🏆 ${res[0].handle} beat ${
      res.length === 2 ? res[1].handle : res.length - 1 + ' rivals'
    } · ${gameTxt}`;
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

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);

  // DEBUG: add a header to verify the Function is being triggered
  const debugHeaders = new Headers({ 'x-og-function': 'triggered' });

  // Fetch the origin page (static asset). Any failure = pass through.
  let origin;
  try {
    origin = await context.env.ASSETS.fetch(request);
  } catch (_) {
    return context.next();
  }

  // Only rewrite the challenge index page with a valid ?c=<id> param.
  const id = url.searchParams.get('c');
  const isPage =
    url.pathname === '/challenge/' || url.pathname === '/challenge/index.html';
  if (!isPage || !id || !/^[0-9A-Za-z-]{8,64}$/.test(id)) {
    const h = new Headers(origin.headers); h.set('x-og-function', 'triggered-pass');
    return new Response(origin.body, { status: origin.status, headers: h });
  }
  if (!(origin.headers.get('content-type') || '').includes('text/html'))
    return origin;

  // Fetch the challenge data from the API (same shape as GET /api/challenge/:id).
  let og;
  try {
    const r = await fetch(`https://api.ds-da.ca/api/challenge/${id}`);
    if (!r.ok) return origin;
    const d = await r.json();
    if (!d || !d.id) return origin;
    og = ogFor(d);
  } catch (_) {
    return origin;
  }

  // Rewrite the data-og meta tags (og:* and twitter:* both).
  const set = { title: og.title, desc: og.desc, image: og.image };
  const out = new HTMLRewriter()
    .on('meta[data-og]', {
      element(el) {
        const k = el.getAttribute('data-og');
        if (set[k] != null) el.setAttribute('content', set[k]);
      },
    })
    .transform(origin);
  const h = new Headers(out.headers);
  h.set('Cache-Control', 'public, max-age=0, s-maxage=60');
  h.set('x-og-function', 'triggered-rewrite');
  return new Response(out.body, { status: out.status, headers: h });
}
