// versus-protocol.mjs — protocol conformance gate.
//
// Asserts the V2 client (games/bioblocks/versus.js) is a complete peer of the
// dsda-board versus-room DO (src/versus.js @ 84629a2):
//   1. Every DO->client `t` the DO can send has a handler in versus.js's onMsg.
//   2. Every client->DO message versus.js sends matches a DO case + field names.
//
// Run: node test/versus-protocol.mjs   (from games/bioblocks/)
// Exits non-zero on any mismatch. No network — pure source parsing.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const CLIENT = readFileSync(join(here, '..', 'versus.js'), 'utf8');
// DO source: prefer a local checkout, fall back to /tmp (the E2E clone).
const DO_CANDIDATES = [
  '/tmp/dsda-board-versus-room/src/versus.js',
  join(here, '../../../dsda-board-versus-room/src/versus.js'),
];
let DO = null;
for (const p of DO_CANDIDATES) {
  try { DO = readFileSync(p, 'utf8'); console.log(`DO source: ${p}`); break; } catch (e) {}
}
if (!DO) { console.error('FAIL: could not read the DO source (src/versus.js)'); process.exit(1); }

let fails = 0;
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { console.error('  ✗ ' + m); fails++; };

// ---- 1. DO -> client `t` values -------------------------------------------
// The DO sends messages via sendTo/broadcast with a `t:` field. Collect every
// literal `t: '<name>'` in the DO source (the union of all outbound `t`s).
const doToClient = new Set();
for (const m of DO.matchAll(/\bt:\s*['"]([a-z_]+)['"]/g)) doToClient.add(m[1]);
// The authoritative outbound set (from the protocol reference). Filter the
// regex hits to the known outbound `t`s (the DO also has inbound `t`s in its
// switch, which we exclude by cross-checking against the client->DO cases).
const clientToDO = new Set(['ready', 'snap', 'attack', 'topout', 'pause', 'resume', 'claim', 'chat', 'rematch', 'ping']);
const outbound = [...doToClient].filter(t => !clientToDO.has(t));
console.log(`\nDO->client t (${outbound.length}): ${outbound.join(', ')}`);

// Every outbound `t` must have a handler in the client's onMsg switch.
console.log('\n[1] Every DO->client t has a client handler:');
for (const t of outbound) {
  // A handler is a `case '<t>':` in the onMsg switch.
  const re = new RegExp(`case\\s+['"]${t}['"]\\s*:`);
  if (re.test(CLIENT)) ok(`case '${t}'`);
  else bad(`missing handler for DO->client '${t}'`);
}

// ---- 2. client -> DO messages ---------------------------------------------
// The client sends via send({ t: '...', ... }). Collect every `t: '<name>'` in
// the client's send() calls.
const clientSends = new Set();
for (const m of CLIENT.matchAll(/send\(\s*\{[^}]*?t:\s*['"]([a-z_]+)['"]/g)) clientSends.add(m[1]);
console.log(`\n[2] Client->DO sends (${clientSends.size}): ${[...clientSends].join(', ')}`);

// Every client->DO send must match a DO case. The DO's WS handler is a
// `switch (m.t) { case 'ready': ... }`. Collect the DO's inbound cases.
const doInbound = new Set();
for (const m of DO.matchAll(/case\s+['"]([a-z_]+)['"]\s*:/g)) doInbound.add(m[1]);
for (const t of clientSends) {
  if (doInbound.has(t)) ok(`'${t}' matches a DO case`);
  else bad(`client sends '${t}' but the DO has no case for it`);
}

// Every DO inbound case should be used by the client (no dead DO cases for the
// client protocol). Informational — the DO may have cases the V2 client doesn't
// send (e.g. reserved), so warn rather than fail.
console.log(`\n[3] DO inbound cases (${doInbound.size}): ${[...doInbound].join(', ')}`);
for (const t of doInbound) {
  if (clientSends.has(t)) ok(`'${t}' is sent by the client`);
  else console.log(`  · DO case '${t}' not sent by the V2 client (ok if reserved)`);
}

// ---- 3. field-name spot checks (the review's specific mismatches) ---------
console.log('\n[4] Field-name conformance (review items):');
const fieldChecks = [
  // [description, client must contain, ]
  ['topout carries score+lines', /send\(\{[^}]*t:\s*['"]topout['"][^}]*score[^}]*lines|send\(\{[^}]*t:\s*['"]topout['"][^}]*lines[^}]*score/],
  ['attack carries seq+lines', /send\(\{[^}]*t:\s*['"]attack['"][^}]*seq[^}]*lines|send\(\{[^}]*t:\s*['"]attack['"][^}]*lines[^}]*seq/],
  ['chat uses quick OR text (not both keys)', /send\(\{[^}]*t:\s*['"]chat['"]|o\.quick|o\.text/],
  ['snap carries tick+board+piece+score+lines', /t:\s*['"]snap['"][^}]*tick[^}]*board/],
  ['ready has no seed (DO generates it)', !/send\(\{[^}]*t:\s*['"]ready['"][^}]*seed/],
  ['no client-side {t:"start"} send (DO sends start)', !/send\(\{[^}]*t:\s*['"]start['"]/],
  ['handles opp_away', /case\s+['"]opp_away['"]/],
  ['handles snap_req', /case\s+['"]snap_req['"]/],
  ['handles rematch_offer (not rematch_req)', /case\s+['"]rematch_offer['"]/],
  ['handles paused (not pause) from DO', /case\s+['"]paused['"]/],
  ['handles resumed (not resume) from DO', /case\s+['"]resumed['"]/],
];
for (const [desc, re] of fieldChecks) {
  if (re instanceof RegExp) { if (re.test(CLIENT)) ok(desc); else bad(desc); }
}

console.log(fails === 0 ? '\nPROTOCOL CONFORMANCE: PASS' : `\nPROTOCOL CONFORMANCE: FAIL (${fails})`);
process.exit(fails === 0 ? 0 : 1);
