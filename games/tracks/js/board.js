// TRACK MX online top times: one arcade board per track (tracks_<trackId>), Time Trial runs only.
// The arcade board sorts HIGHEST first, so a time is stored as points = POINTS_MAX - ms (like Slipstream).
const API = '/api/board';
const SECRET = '6216cf68f4e077d3cd991f2d6bd3e878';   // arcade-wide shared board secret (same value as every cabinet)
const POINTS_MAX = 600000;                            // 10 minutes in ms
const INITS_KEY = 'dsda-initials';                    // shared with the rest of the arcade

export const boardId = (id, kind = 'tt') => (kind === 'fs' ? 'tracks_fs_' : 'tracks_') + id;   // fs = freestyle points (higher is better as-is)
export const toPoints = t => Math.max(0, POINTS_MAX - Math.round(t * 1000));
export const fromPoints = s => (POINTS_MAX - s) / 1000;
export const getInits = () => { try { return (localStorage.getItem(INITS_KEY) || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3); } catch (e){ return ''; } };
export const setInits = v => { try { localStorage.setItem(INITS_KEY, v); } catch (e){} };
export const cleanInits = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);

function fetchT(url, opts, ms = 5000){
  const c = new AbortController(), tm = setTimeout(() => c.abort(), ms);
  return fetch(url, Object.assign({ signal:c.signal }, opts)).finally(() => clearTimeout(tm));
}

// -> array of { n, s, d, h, meta } (best first), or null when the board can't be reached
export async function fetchBoard(trackId, kind = 'tt'){
  try {
    const r = await fetchT(`${API}/leaderboard?game=${boardId(trackId, kind)}`, { cache:'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return j && Array.isArray(j.top) ? j.top : null;
  } catch (e){ return null; }
}

// -> 'ok' | 'deduped' | 'closed' (board id not open on the server yet) | 'rate' | 'http-<code>' | 'offline'
export const postTime = (trackId, inits, t, meta) => postScore(trackId, 'tt', inits, toPoints(t), meta);
export async function postScore(trackId, kind, inits, score, meta){
  try {
    const r = await fetchT(`${API}/score`, {
      method:'POST', headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ initials:inits, score:Math.round(score), secret:SECRET, game:boardId(trackId, kind), meta:JSON.stringify(meta || {}).slice(0, 64) }),
    });
    if (r.ok){ try { const j = await r.json(); return j && j.deduped ? 'deduped' : 'ok'; } catch (e){ return 'ok'; } }
    if (r.status === 429) return 'rate';
    if (r.status === 400){ try { const j = await r.json(); if (/unknown game/i.test(j && j.error || '')) return 'closed'; } catch (e){} }
    return 'http-' + r.status;
  } catch (e){ return 'offline'; }
}
