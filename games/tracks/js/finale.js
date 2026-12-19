// TRACK MX finale: the line-crossing banner, confetti, and the results card that builds up beat by beat.
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* what the rivals say after a race */
const LINES = {
  1:{ win:['Stay off my line next time.', 'You want it? Come and take it.', 'That dirt tasting good back there?'],
      lose:['Lucky. Do that again. I dare you.', 'Next time I’m not leaving you room.', 'Enjoy it. I know your number now.'] },
  2:{ win:['Too much style, not enough time!', 'Did you see that whip? Everyone else did.', 'Come on, throw something in the air!'],
      lose:['Okay, okay… that was clean!', 'I was busy looking good. My mistake.', 'Teach me that one after, yeah?'] },
  3:{ win:['Smooth is fast.', 'Good pace. You rush your landings.', 'I don’t do flashy. I just don’t miss.'],
      lose:['Respect. That was a proper ride.', 'No mistakes to blame. You were quicker.', 'Hm. I’ll be thinking about that one.'] },
};
export const quote = (i, playerWon) => { const l = (LINES[i] || LINES[3])[playerWon ? 'lose' : 'win']; return l[Math.floor(Math.random() * l.length)]; };

/* the headline: h = { mode, pos, n, margin, behind, rival, boss, champPos, best, first, medal, stars } -> { big, sub, tier } ; tier 2 = party, 1 = good, 0 = not today */
export function headline(h){
  const s = x => Math.max(0.01, x).toFixed(2) + 's';
  if (h.champPos) return h.champPos === 1 ? { big:'CHAMPION!', sub:'THE TITLE IS YOURS', tier:2 } : { big:['', '', 'RUNNER-UP', 'TITLE PODIUM', 'TOUGH SEASON'][h.champPos], sub:'CHAMPIONSHIP COMPLETE', tier:h.champPos < 4 ? 1 : 0 };
  if (h.mode === 'fs') return h.best && h.score ? { big:h.first ? 'ON THE BOARD!' : 'NEW HIGH SCORE!', sub:h.first ? 'FIRST SESSION LOGGED' : 'YOU BEAT YOUR OLD BEST', tier:h.first ? 1 : 2 } : { big:h.flips ? 'WHAT A SHOW!' : 'SESSION OVER', sub:h.flips ? h.flips + (h.flips > 1 ? ' BACKFLIPS' : ' BACKFLIP') + ' LANDED' : 'GO BIGGER NEXT TIME', tier:1 };
  if (h.mode === 'tt'){
    if (h.medal === 'gold' && h.best) return { big:'GOLD!', sub:h.first ? 'FIRST TIME OUT' : 'NEW PERSONAL BEST', tier:2 };
    if (h.best) return { big:h.first ? 'TIME SET!' : 'NEW BEST!', sub:h.first ? 'NOW BEAT IT' : h.gain ? s(h.gain) + ' FASTER' : '', tier:h.first ? 1 : 2 };
    return { big:h.behind < 1 ? 'SO CLOSE!' : 'RUN COMPLETE', sub:s(h.behind) + ' OFF YOUR BEST', tier:h.behind < 1 ? 1 : 0 };
  }
  if (h.pos === 1){
    const by = 'BY ' + s(h.margin) + ' OVER ' + h.rival;
    if (h.boss) return { big:h.rival + ' DEFEATED!', sub:'BY ' + s(h.margin), tier:2 };
    return h.margin < 0.5 ? { big:'PHOTO FINISH!', sub:'YOU TOOK IT ' + by, tier:2 } : h.margin > 8 ? { big:'UNTOUCHABLE!', sub:by, tier:2 } : { big:'WINNER!', sub:by, tier:2 };
  }
  const off = s(h.behind) + ' BEHIND ' + h.rival;
  if (h.boss) return { big:h.behind < 1.5 ? 'SO CLOSE!' : h.rival + ' HOLDS ON', sub:off, tier:0 };
  if (h.behind < 1) return { big:'SO CLOSE!', sub:off, tier:h.pos < 4 ? 1 : 0 };
  return h.pos < 4 ? { big:'PODIUM!', sub:(h.pos === 2 ? '2ND · ' : '3RD · ') + off, tier:1 } : { big:'SHAKE IT OFF', sub:off, tier:0 };
}

export function createFinale({ $, sfx, low }){
  let timers = [], onSkip = [], live = false, shownAt = 0, raf = 0, bits = [];
  const cv = $('confetti'), g = cv.getContext('2d');
  const later = (ms, fn) => { const o = { fn, id:0 }; o.id = setTimeout(() => { o.fn = null; fn(); }, ms); timers.push(o); };

  /* paper confetti, drawn over everything; the loop stops by itself when the last piece has fallen */
  function confetti(n, colors){
    if (calm()) return;
    if (low) n = Math.ceil(n * 0.45);
    if (cv.width !== innerWidth || cv.height !== innerHeight){ cv.width = innerWidth; cv.height = innerHeight; }
    const H = innerHeight, k = Math.sqrt(H / 700);
    for (let i = 0; i < n; i++){
      const L = i % 2, a = (0.18 + Math.random() * 0.3) * Math.PI, sp = (520 + Math.random() * 620) * k;
      bits.push({ x:L ? innerWidth + 10 : -10, y:H * (0.75 + Math.random() * 0.2), vx:Math.cos(a) * sp * (L ? -1 : 1), vy:-Math.sin(a) * sp * 1.15, w:5 + Math.random() * 6, h:8 + Math.random() * 8, r:Math.random() * 6, vr:(Math.random() - 0.5) * 12, p:Math.random() * 6, c:colors[i % colors.length] });
    }
    if (!raf){ let t0 = performance.now(); const tick = t => {
      const dt = Math.min(0.05, (t - t0) / 1000); t0 = t; g.clearRect(0, 0, cv.width, cv.height);
      bits = bits.filter(b => b.y < cv.height + 30);
      for (const b of bits){
        const dr = Math.exp(-1.5 * dt); b.vx *= dr; b.vy = Math.min(190, b.vy * dr + 560 * dt); b.p += dt * 7; b.x += (b.vx + Math.sin(b.p) * 30) * dt; b.y += b.vy * dt; b.r += b.vr * dt;
        g.save(); g.translate(b.x, b.y); g.rotate(b.r); g.scale(1, Math.cos(b.p)); g.fillStyle = b.c; g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h); g.restore();
      }
      raf = bits.length ? requestAnimationFrame(tick) : 0;
    }; raf = requestAnimationFrame(tick); }
  }

  function banner(h){
    const b = $('finBanner'); b.className = 'tier' + h.tier; $('finBig').textContent = h.big; $('finSub').textContent = h.sub || '';
    void b.offsetWidth; b.classList.add('go'); document.body.classList.add('finale');
  }

  function count(el, html, to, text, ms){   // roll a number up, then put the exact final markup back
    if (calm()) return;
    const t0 = performance.now(); let on = true, last = 0;
    const end = () => { on = false; el.innerHTML = html; };
    onSkip.push(end);
    const tick = t => { if (!on) return; const k = Math.min(1, (t - t0) / ms); if (k >= 1) return end(); el.textContent = text(to * (1 - Math.pow(1 - k, 3))); if (t - last > 65){ last = t; sfx.tick(k); } requestAnimationFrame(tick); };
    el.textContent = text(0); requestAnimationFrame(tick);
  }

  /* o = { tier, time:[value, formatter], credits:[value, formatter], colors } */
  function show(o){
    const S = $('summary'), q = s => [...S.querySelectorAll(s)];
    $('finBanner').className = ''; S.classList.remove('hidden'); S.querySelector('.card').scrollTop = 0; shownAt = performance.now(); live = true;
    S.classList.remove('t0', 't1', 't2'); S.classList.add('t' + o.tier);
    const stars = q('#sumStars .bigStars .st'), goals = q('#sumStars .goal'), rows = q('#standings tr, #champTable tr'), unl = q('.unl');
    const rest = [$('sumTalk'), ...q('.stats, #sumBest, #sumCr .crTot, #sumCr .crLines')], all = [...stars, ...goals, ...rows, ...unl, ...rest, $('sumHead')];
    for (const e of all){ e.classList.remove('in'); e.classList.add('rv'); }
    const put = e => e.classList.add('in');
    onSkip.push(() => all.forEach(e => e.classList.remove('rv', 'in')));
    let t = 60;
    later(t, () => { put($('sumHead')); sfx.slam(); });
    const tm = $('sumTime'); count(tm, tm.innerHTML, o.time[0], o.time[1], 800); t += 550;
    stars.forEach((e, i) => {
      const on = e.classList.contains('on'), g = goals[i];
      later(t, () => { put(e); if (g) put(g); if (on){ sfx.star(i); if (g && g.querySelector('b')) confetti(16, ['#ffd23f', '#fff3b0', '#ff8a2e']); } }); t += on ? 360 : 140;
    });
    rows.forEach(e => { later(t, () => put(e)); t += 90; });
    later(t, () => rest.slice(0, 3).forEach(put)); t += 160;
    const cr = S.querySelector('#sumCr .crTot');
    if (cr) later(t, () => { rest.slice(3).forEach(put); count(cr, cr.innerHTML, o.credits[0], o.credits[1], 700); });
    t += 500;
    unl.forEach(e => { later(t, () => { put(e); sfx.perfect(); confetti(50, o.colors); }); t += 420; });
    later(t + 400, done);
  }
  function done(){ if (!live) return; live = false; for (const o of timers) clearTimeout(o.id); timers = []; onSkip.forEach(f => f()); onSkip = []; }
  function clear(){ for (const o of timers) clearTimeout(o.id); timers = []; done(); bits = []; $('finBanner').className = ''; document.body.classList.remove('finale'); }

  // a thumb still on the button from the race must not skip the card; a key or pad press while it builds just completes it
  $('summary').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (performance.now() - shownAt < 450 && b){ e.stopPropagation(); e.preventDefault(); return; }
    if (live){ const key = e.detail === 0; done(); if (b && key){ e.stopPropagation(); e.preventDefault(); } }
  }, true);
  return { confetti, banner, show, clear, get live(){ return live; } };
}
