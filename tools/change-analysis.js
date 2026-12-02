/* =============================================================================
 * CAISSE NOIRE — « Combien de fois faut-il faire de la monnaie ? »
 * -----------------------------------------------------------------------------
 * Rejoue chaque partie en modélisant les VRAIS billets : chaque joueur tient un
 * portefeuille de coupures ; la banque paie revenus/financements en billets ; à
 * chaque paiement, si le joueur ne peut PAS faire l'appoint exact avec ses billets,
 * il sur-paie et la banque lui rend la monnaie → 1 évènement « faire de la monnaie ».
 * On compte ces évènements par partie et par joueur, pour plusieurs jeux de coupures.
 *
 * Hypothèses : la banque rend/paie au moins de billets possible (comportement réaliste ;
 * un joueur « malin » qui garde ses petites coupures ferait un peu moins de monnaie).
 *
 * Usage :  node tools/change-analysis.js [nbPartiesParN]   (défaut 2000 → 10 000 parties)
 * ============================================================================= */
'use strict';
const CN = require('../src/engine.js');

const NS = [2, 3, 4, 5, 6];
const GAMES = Math.max(50, parseInt(process.argv[2] || '2000', 10));
const SETS = { '1/3/5': [1, 3, 5], '1/2/4/8': [1, 2, 4, 8], '1/2/5/10': [1, 2, 5, 10], '1/4/12': [1, 4, 12] };

// décomposition canonique (banque, billets illimités) : glouton du plus grand au plus petit (le 1 garantit l'exactitude)
function giveNotes(counts, denoms, amount) {
  for (let i = denoms.length - 1; i >= 0 && amount > 0; i--) { const k = Math.floor(amount / denoms[i]); if (k) { counts[i] += k; amount -= k * denoms[i]; } }
}
// paie `A` depuis le portefeuille. Retourne true si un APPOINT EXACT était possible (pas de monnaie à faire).
// Met à jour le portefeuille dans tous les cas (sur-paiement + rendu de monnaie si besoin).
function payFromWallet(counts, denoms, A) {
  const total = denoms.reduce((s, d, i) => s + d * counts[i], 0);   // == argent du joueur (invariant)
  // DP borné (knapsack 0/1 par billet) : coût min + reconstruction, pour chaque somme atteignable ≤ total
  const cost = new Array(total + 1).fill(Infinity); cost[0] = 0;
  const comp = new Array(total + 1).fill(null); comp[0] = denoms.map(() => 0);
  for (let i = 0; i < denoms.length; i++) for (let u = 0; u < counts[i]; u++)
    for (let s = total; s >= denoms[i]; s--) if (cost[s - denoms[i]] + 1 < cost[s]) { cost[s] = cost[s - denoms[i]] + 1; const c = comp[s - denoms[i]].slice(); c[i]++; comp[s] = c; }
  if (cost[A] !== Infinity) { const c = comp[A]; for (let i = 0; i < denoms.length; i++) counts[i] -= c[i]; return true; }   // appoint exact
  // sinon : plus petite somme s > A atteignable → sur-paiement, la banque rend s-A
  let s = A + 1; while (s <= total && cost[s] === Infinity) s++;
  const c = comp[s]; for (let i = 0; i < denoms.length; i++) counts[i] -= c[i];
  giveNotes(counts, denoms, s - A);
  return false;   // il a fallu faire de la monnaie
}

function analyze(denoms) {
  let games = 0, changeEvents = 0, payments = 0, sumPlayers = 0, worstGame = 0;
  const perGameHist = {};
  for (const N of NS) {
    for (let g = 0; g < GAMES; g++) {
      const st = CN.createGame({ nPlayers: N, seed: (13 + g * 2654435761 + N * 40503) >>> 0 });
      let guard = 0; while (!st.over && guard++ < 4000) CN.autoStep(st);
      // rejoue la comptabilité en billets sur le ledger chronologique
      const wallets = st.players.map(() => denoms.map(() => 0));
      let ev = 0;
      for (const e of st.ledger) {
        const w = wallets[e.seat]; if (!w) continue;
        if (e.delta > 0) { giveNotes(w, denoms, e.delta); }                     // encaissement : la banque paie en billets
        else if (e.delta < 0) { payments++; if (!payFromWallet(w, denoms, -e.delta)) { ev++; changeEvents++; } }
        // fine_electeurs (delta 0) : rien en cash
      }
      games++; sumPlayers += N; if (ev > worstGame) worstGame = ev;
      perGameHist[ev] = (perGameHist[ev] || 0) + 1;
    }
  }
  // médiane du nb d'évènements/partie
  const ks = Object.keys(perGameHist).map(Number).sort((a, b) => a - b); let acc = 0; let med = 0;
  for (const k of ks) { acc += perGameHist[k]; if (acc >= games / 2) { med = k; break; } }
  return {
    parPartie: +(changeEvents / games).toFixed(1),
    parPartieMed: med,
    parJoueur: +(changeEvents / sumPlayers).toFixed(1),   // par joueur et par partie
    pctPaiements: +(100 * changeEvents / payments).toFixed(1),
    pirePartie: worstGame,
  };
}

console.log(`\n===========  « Combien de fois faire de la monnaie ? »  (${GAMES * NS.length} parties)  ===========`);
console.log(`  ${'coupures'.padEnd(12)}${'/partie'.padStart(9)}${'médiane'.padStart(9)}${'/joueur'.padStart(9)}${'% paiements'.padStart(13)}${'pire partie'.padStart(13)}`);
for (const name in SETS) { const r = analyze(SETS[name]); console.log(`  ${name.padEnd(12)}${String(r.parPartie).padStart(9)}${String(r.parPartieMed).padStart(9)}${String(r.parJoueur).padStart(9)}${(r.pctPaiements + '%').padStart(13)}${String(r.pirePartie).padStart(13)}`); }
console.log(`\n  Lecture : « /partie » = rendus de monnaie sur toute la table ; « /joueur » = pour toi seul sur une partie.`);
console.log(`  Hypothèse banque = rend au moins de billets ; un joueur qui garde ses petites coupures en fera un peu moins.\n`);
