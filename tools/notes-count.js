/* =============================================================================
 * CAISSE NOIRE — « Combien de cartes d'argent par coupure imprimer ? »
 * -----------------------------------------------------------------------------
 * Rejoue les parties avec de vrais billets et suit, pour chaque coupure, le nombre
 * MAX de billets simultanément détenus par l'ensemble des joueurs (hors banque).
 * C'est le tirage minimum pour que la banque ne soit jamais à court.
 * On ajoute une marge de sécurité (réserve de rendu de monnaie).
 *
 * Usage :  node tools/notes-count.js [nbPartiesParN]   (défaut 2000 → 10 000 parties)
 * ============================================================================= */
'use strict';
const CN = require('../src/engine.js');
const NS = [2, 3, 4, 5, 6];
const GAMES = Math.max(50, parseInt(process.argv[2] || '2000', 10));
const BUFFER = 1.3;   // +30% de marge pour le rendu de monnaie de la banque
const SETS = { '1/3/5': [1, 3, 5], '1/2/4/8': [1, 2, 4, 8], '1/2/5/10': [1, 2, 5, 10], '1/4/12': [1, 4, 12] };

function give(w, out, denoms, amount) { for (let i = denoms.length - 1; i >= 0 && amount > 0; i--) { const k = Math.floor(amount / denoms[i]); if (k) { w[i] += k; out[i] += k; amount -= k * denoms[i]; } } }
function pay(w, out, denoms, A) {
  const total = denoms.reduce((s, d, i) => s + d * w[i], 0);
  const cost = new Array(total + 1).fill(Infinity); cost[0] = 0;
  const comp = new Array(total + 1).fill(null); comp[0] = denoms.map(() => 0);
  for (let i = 0; i < denoms.length; i++) for (let u = 0; u < w[i]; u++)
    for (let s = total; s >= denoms[i]; s--) if (cost[s - denoms[i]] + 1 < cost[s]) { cost[s] = cost[s - denoms[i]] + 1; const c = comp[s - denoms[i]].slice(); c[i]++; comp[s] = c; }
  let s = A; if (cost[A] === Infinity) { s = A + 1; while (s <= total && cost[s] === Infinity) s++; }
  const c = comp[s]; for (let i = 0; i < denoms.length; i++) { w[i] -= c[i]; out[i] -= c[i]; }
  if (s > A) give(w, out, denoms, s - A);   // rendu de monnaie
}

function analyze(denoms) {
  const maxOut = denoms.map(() => 0);
  for (const N of NS) for (let g = 0; g < GAMES; g++) {
    const st = CN.createGame({ nPlayers: N, seed: (91 + g * 2654435761 + N * 40503) >>> 0 });
    let guard = 0; while (!st.over && guard++ < 4000) CN.autoStep(st);
    const wallets = st.players.map(() => denoms.map(() => 0));
    const out = denoms.map(() => 0);
    for (const e of st.ledger) {
      const w = wallets[e.seat]; if (!w) continue;
      if (e.delta > 0) give(w, out, denoms, e.delta);
      else if (e.delta < 0) pay(w, out, denoms, -e.delta);
      for (let i = 0; i < denoms.length; i++) if (out[i] > maxOut[i]) maxOut[i] = out[i];
    }
  }
  return maxOut;
}

console.log(`\n=======  CARTES D'ARGENT À IMPRIMER PAR COUPURE  (${GAMES * NS.length} parties, marge +${Math.round((BUFFER - 1) * 100)}%)  =======`);
for (const name in SETS) {
  const denoms = SETS[name]; const mx = analyze(denoms);
  const print = mx.map(v => Math.ceil(v * BUFFER));
  const totCards = print.reduce((a, b) => a + b, 0);
  const totVal = print.reduce((a, b, i) => a + b * denoms[i], 0);
  console.log(`\n  ▸ ${name}`);
  console.log(`    ${'coupure'.padStart(8)}${'pic en jeu'.padStart(12)}${'à imprimer'.padStart(12)}`);
  denoms.forEach((d, i) => console.log(`    ${(d + ' M€').padStart(8)}${String(mx[i]).padStart(12)}${String(print[i]).padStart(12)}`));
  console.log(`    → ${totCards} cartes-argent au total (valeur banque ${totVal} M€)`);
}
console.log(`\n  « pic en jeu » = max de billets de cette coupure simultanément chez les joueurs (jamais dépassé).`);
console.log(`  « à imprimer » = pic + 30% de réserve pour que la banque puisse toujours rendre la monnaie.\n`);
