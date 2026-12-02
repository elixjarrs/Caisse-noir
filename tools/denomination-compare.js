/* =============================================================================
 * CAISSE NOIRE — COMPARATIF COUPURES : minimiser les conversions + peu de cartes.
 * -----------------------------------------------------------------------------
 * Score chaque option sur 3 axes :
 *   • conversions (« faire de la monnaie ») par joueur et par partie ;
 *   • nombre total de cartes-argent à imprimer (avec marge anti-erreur) ;
 *   • nombre de coupures différentes (moins = moins d'erreurs).
 * Teste les RÈGLES ACTUELLES et une variante « base-3 » (prix rebasés) en patchant
 * les coûts dans l'analyse seulement (le jeu n'est pas modifié).
 *
 * Usage :  node tools/denomination-compare.js [nbPartiesParN]   (défaut 1000)
 * ============================================================================= */
'use strict';
const CN = require('../src/engine.js');
const NS = [2, 3, 4, 5, 6];
const GAMES = Math.max(50, parseInt(process.argv[2] || '1000', 10));
const BUFFER = 1.35;   // marge anti-erreur / anti-rupture de banque

// --- applique un jeu de coûts (patch en mémoire, réversible car on réécrit tout à chaque scénario) ---
function applyRules(r) {
  CN.CONFIG.denounceCost = r.denounce; CN.CONFIG.protectCost = r.protect; CN.CONFIG.blanchCost = r.blanch;
  CN.CONFIG.income = r.income; CN.CONFIG.start = r.start;
  const byTier = { Petit: r.electeur[0], Moyen: r.electeur[1], Gros: r.electeur[2] };
  for (const v of CN.ELECTEURS) v.cost = byTier[v.tier];
}

function give(w, out, denoms, amount) { for (let i = denoms.length - 1; i >= 0 && amount > 0; i--) { const k = Math.floor(amount / denoms[i]); if (k) { w[i] += k; out[i] += k; amount -= k * denoms[i]; } } }
function pay(w, out, denoms, A) {   // retourne true si appoint exact (pas de conversion)
  const total = denoms.reduce((s, d, i) => s + d * w[i], 0);
  const cost = new Array(total + 1).fill(Infinity); cost[0] = 0;
  const comp = new Array(total + 1).fill(null); comp[0] = denoms.map(() => 0);
  for (let i = 0; i < denoms.length; i++) for (let u = 0; u < w[i]; u++)
    for (let s = total; s >= denoms[i]; s--) if (cost[s - denoms[i]] + 1 < cost[s]) { cost[s] = cost[s - denoms[i]] + 1; const c = comp[s - denoms[i]].slice(); c[i]++; comp[s] = c; }
  let exact = cost[A] !== Infinity, s = A;
  if (!exact) { s = A + 1; while (s <= total && cost[s] === Infinity) s++; }
  const c = comp[s]; for (let i = 0; i < denoms.length; i++) { w[i] -= c[i]; out[i] -= c[i]; }
  if (s > A) give(w, out, denoms, s - A);
  return exact;
}

function analyze(denoms, seedBase) {
  let games = 0, conv = 0, payments = 0, players = 0; const maxOut = denoms.map(() => 0);
  for (const N of NS) for (let g = 0; g < GAMES; g++) {
    const st = CN.createGame({ nPlayers: N, seed: (seedBase + g * 2654435761 + N * 40503) >>> 0 });
    let guard = 0; while (!st.over && guard++ < 4000) CN.autoStep(st);
    const wallets = st.players.map(() => denoms.map(() => 0)); const out = denoms.map(() => 0);
    for (const e of st.ledger) { const w = wallets[e.seat]; if (!w) continue;
      if (e.delta > 0) give(w, out, denoms, e.delta);
      else if (e.delta < 0) { payments++; if (!pay(w, out, denoms, -e.delta)) conv++; }
      for (let i = 0; i < denoms.length; i++) if (out[i] > maxOut[i]) maxOut[i] = out[i];
    }
    games++; players += N;
  }
  const print = maxOut.map(v => Math.ceil(v * BUFFER));
  return { convPart: +(conv / games).toFixed(1), convJou: +(conv / players).toFixed(2), pct: +(100 * conv / payments).toFixed(1),
    denoms, maxOut, print, cards: print.reduce((a, b) => a + b, 0) };
}

const SCEN = [
  { name: 'RÈGLES ACTUELLES (électeurs 4/8/12, dénoncer 2, protéger 5, départ 7)',
    rules: { electeur: [4, 8, 12], denounce: 2, protect: 5, blanch: 3, income: 3, start: 7 },
    sets: [[1, 2, 4, 8], [1, 2, 5, 10], [1, 2, 5], [1, 3, 5]] },
  { name: 'VARIANTE BASE-3 (électeurs 3/6/9, dénoncer 3, protéger 6, départ 6)',
    rules: { electeur: [3, 6, 9], denounce: 3, protect: 6, blanch: 3, income: 3, start: 6 },
    sets: [[3, 9], [1, 3, 9], [3, 6], [1, 3]] },
];

const L = console.log;
L(`\n=================  COMPARATIF COUPURES  (${GAMES * NS.length} parties/option, marge +${Math.round((BUFFER - 1) * 100)}%)  =================`);
for (const sc of SCEN) {
  applyRules(sc.rules);
  L(`\n▓▓ ${sc.name}`);
  L(`  ${'coupures'.padEnd(12)}${'conv/joueur'.padStart(12)}${'conv/partie'.padStart(12)}${'% paiements'.padStart(13)}${'#coupures'.padStart(11)}${'cartes'.padStart(9)}`);
  const rows = sc.sets.map((d, i) => analyze(d, 7 + i * 101));
  rows.forEach(r => L(`  ${r.denoms.join('/').padEnd(12)}${String(r.convJou).padStart(12)}${String(r.convPart).padStart(12)}${(r.pct + '%').padStart(13)}${String(r.denoms.length).padStart(11)}${String(r.cards).padStart(9)}`));
  // détail du tirage de la meilleure option (moins de conversions, puis moins de cartes)
  const best = rows.slice().sort((a, b) => (a.convJou - b.convJou) || (a.cards - b.cards))[0];
  L(`  → meilleure ici : ${best.denoms.join('/')} — tirage : ${best.denoms.map((d, i) => `${best.print[i]}×${d}`).join(', ')}`);
}
// remet les règles d'origine (hygiène, au cas où le module serait réutilisé)
applyRules(SCEN[0].rules);
L(`\n  conv/joueur = nombre de fois où TU fais de la monnaie sur une partie · cartes = à imprimer (marge incluse).\n`);
