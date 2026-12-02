/* =============================================================================
 * CAISSE NOIRE — AUDIT COMPLET (parallélisé).
 * -----------------------------------------------------------------------------
 * Simule des dizaines de milliers de parties sur TOUS les cœurs (worker_threads)
 * et produit un rapport complet + des fichiers CSV/JSON dans tools/reports/ :
 *   • chaque PAIEMENT et chaque FINANCEMENT (par type : montant, volume, moyenne) ;
 *   • distribution des SOLDES, plus gros montant détenu par un joueur, argent total ;
 *   • évaluation des COUPURES (couverture + cartes par paiement) ;
 *   • santé de l'ÉQUILIBRAGE par nombre de joueurs (seuil 45) ;
 *   • seuil recommandé par N (calibration) → pistes de changement de jeu.
 *
 * Usage :  node tools/audit.js [nbPartiesParN]     (défaut 4000 → 20 000 parties)
 * ============================================================================= */
'use strict';
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const os = require('os');
const fs = require('fs');
const path = require('path');
const CN = require('../src/engine.js');

const NS = [2, 3, 4, 5, 6];

/* ------------------------- agrégat (feuilles = nombres) -------------------- */
function bump(o, k, by) { o[k] = (o[k] || 0) + (by == null ? 1 : by); }
function addDict(t, s) { for (const k in s) { const v = s[k]; if (typeof v === 'number') t[k] = (t[k] || 0) + v; else { t[k] = t[k] || {}; addDict(t[k], v); } } }

function simulateChunk(ns, gamesPerN, seedBase) {
  const A = { pay: {}, recv: {}, fine: {}, bal: {}, holdMax: {}, circ: {},
    payCount: {}, paySum: {}, recvCount: {}, recvSum: {}, perN: {}, txSum: 0, txGames: 0 };
  for (const N of ns) {
    A.perN[N] = { games: 0, turns: 0, seuil: 0, guard: 0, winVoix: 0, den: 0, seat: {} };
    for (let g = 0; g < gamesPerN; g++) {
      const seed = (seedBase + g * 2654435761 + N * 40503) >>> 0;
      const st = CN.createGame({ nPlayers: N, seed });
      let guard = 0, circMax = 0;
      const snap = () => { let s = 0; for (const p of st.players) s += p.money; if (s > circMax) circMax = s; };
      snap();
      while (!st.over && guard++ < 4000) { CN.autoStep(st); snap(); }
      const pgMax = {};
      for (const e of st.ledger) {
        if (e.bal != null) { bump(A.bal, e.bal); if (e.bal > (pgMax[e.seat] || 0)) pgMax[e.seat] = e.bal; }
        const amt = Math.abs(e.delta);
        if (e.type === 'fine_cash' || e.type === 'fine_electeurs') {
          const ss = e.info && e.info.saleSum; if (ss) bump(A.fine, ss);
          if (e.type === 'fine_cash' && amt) { bump(A.pay, amt); bump(A.payCount, 'fine'); bump(A.paySum, 'fine', amt); }
        } else if (e.delta < 0) { bump(A.pay, amt); bump(A.payCount, e.type); bump(A.paySum, e.type, amt); }
        else if (e.delta > 0 && e.type !== 'start') { bump(A.recv, amt); bump(A.recvCount, e.type); bump(A.recvSum, e.type, amt); }
      }
      for (const s in pgMax) bump(A.holdMax, pgMax[s]);
      bump(A.circ, circMax);
      A.txSum += st.ledger.length; A.txGames++;
      const pn = A.perN[N]; pn.games++; pn.turns += st.turn;
      if (st.endReason === 'seuil') pn.seuil++; else pn.guard++;
      pn.winVoix += st.players[st.winner].voix;
      pn.den += st.players.reduce((a, p) => a + p.denounceLaunched, 0);
      bump(pn.seat, st.winner);
    }
  }
  return A;
}

/* -------------------------------- WORKER ---------------------------------- */
if (!isMainThread) {
  parentPort.postMessage(simulateChunk(workerData.ns, workerData.gamesPerN, workerData.seedBase));
} else {
  main().catch(e => { console.error(e); process.exit(1); });
}

/* ------------------------------ helpers (main) ---------------------------- */
function hkeys(h) { return Object.keys(h).map(Number).sort((a, b) => a - b); }
function hcount(h) { return Object.values(h).reduce((a, b) => a + b, 0); }
function hmax(h) { const k = hkeys(h); return k.length ? k[k.length - 1] : 0; }
function hmean(h) { let s = 0, n = 0; for (const k in h) { s += (+k) * h[k]; n += h[k]; } return n ? s / n : 0; }
function pctile(h, q) { const ks = hkeys(h); const tot = hcount(h); let acc = 0, th = q * tot; for (const k of ks) { acc += h[k]; if (acc >= th) return k; } return ks[ks.length - 1] || 0; }
function pctRows(h) { const tot = hcount(h); return hkeys(h).map(k => ({ amount: k, n: h[k], pct: +(100 * h[k] / tot).toFixed(1) })); }
function minCards(amount, D) { const dp = new Array(amount + 1).fill(Infinity); dp[0] = 0; for (let a = 1; a <= amount; a++) for (const d of D) if (d <= a && dp[a - d] + 1 < dp[a]) dp[a] = dp[a - d] + 1; return dp[amount]; }
function evalDenoms(D, dist) { let tot = 0, cov = 0, cs = 0; for (const k in dist) { const a = +k, n = dist[k]; tot += n; const mc = minCards(a, D); if (mc !== Infinity) { cov += n; cs += mc * n; } } return { D: D.join('/'), cov: +(100 * cov / tot).toFixed(1), cards: cov ? +(cs / cov).toFixed(2) : null }; }

const TYPE_LABEL = { buy: 'Achat électeur', protect: 'Protection', blanch: 'Blanchiment', denounce_stake: 'Mise dénonciation', fine: 'Amende (cash)',
  income: 'Revenu de tour', finance_dirty: 'Financement SALE', finance_clean: 'Financement PROPRE' };

/* --------------------------------- MAIN ----------------------------------- */
async function main() {
  const perN = Math.max(50, parseInt(process.argv[2] || '4000', 10));
  const nWorkers = Math.max(1, Math.min(os.cpus().length, 10));
  const per = Math.ceil(perN / nWorkers);
  const jobs = [];
  for (let w = 0; w < nWorkers; w++) { const games = Math.min(per, perN - w * per); if (games <= 0) break; jobs.push({ ns: NS, gamesPerN: games, seedBase: (1000 + w * 7919) >>> 0 }); }

  const t0 = Date.now();
  const parts = await Promise.all(jobs.map(j => new Promise((res, rej) => {
    const wk = new Worker(__filename, { workerData: j });
    wk.on('message', m => { res(m); wk.terminate(); });
    wk.on('error', rej);
  })));
  const T = parts[0]; for (let i = 1; i < parts.length; i++) addDict(T, parts[i]);
  const ms = Date.now() - t0;
  const totalGames = NS.reduce((a, N) => a + T.perN[N].games, 0);

  const L = console.log;
  L(`\n============================  CAISSE NOIRE — AUDIT  ============================`);
  L(`Parties : ${totalGames}   ·   ${jobs.length} workers (${os.cpus().length} cœurs)   ·   ${ms} ms   ·   parti politique : RETIRÉ`);
  L(`Mouvements d'argent : ${hcount(T.bal)}   ·   moyenne ${(T.txSum / T.txGames).toFixed(1)} évènements/partie`);

  // 1. PAIEMENTS par type
  L(`\n──── 1. PAIEMENTS (joueur → banque) par type ────`);
  L(`  ${'type'.padEnd(20)}${'nb'.padStart(10)}${'volume M€'.padStart(13)}${'moyenne'.padStart(10)}${'% volume'.padStart(10)}`);
  const payVolTot = Object.values(T.paySum).reduce((a, b) => a + b, 0);
  Object.keys(T.paySum).sort((a, b) => T.paySum[b] - T.paySum[a]).forEach(t =>
    L(`  ${(TYPE_LABEL[t] || t).padEnd(20)}${String(T.payCount[t]).padStart(10)}${String(T.paySum[t]).padStart(13)}${(T.paySum[t] / T.payCount[t]).toFixed(2).padStart(10)}${(100 * T.paySum[t] / payVolTot).toFixed(1).padStart(9)}%`));

  // 2. FINANCEMENTS / encaissements par type
  L(`\n──── 2. ENCAISSEMENTS (banque → joueur) par type ────`);
  L(`  ${'type'.padEnd(20)}${'nb'.padStart(10)}${'volume M€'.padStart(13)}${'moyenne'.padStart(10)}`);
  Object.keys(T.recvSum).sort((a, b) => T.recvSum[b] - T.recvSum[a]).forEach(t =>
    L(`  ${(TYPE_LABEL[t] || t).padEnd(20)}${String(T.recvCount[t]).padStart(10)}${String(T.recvSum[t]).padStart(13)}${(T.recvSum[t] / T.recvCount[t]).toFixed(2).padStart(10)}`));

  // 3. Liste de prix (montants)
  L(`\n──── 3. LISTE DE PRIX — fréquence des montants payés ────`);
  L('  ' + pctRows(T.pay).map(r => `${r.amount}:${r.pct}%`).join('  '));
  L(`\n──── 3b. AMENDES touchées (somme sale du front) ────`);
  L('  ' + (hcount(T.fine) ? pctRows(T.fine).map(r => `${r.amount}:${r.pct}%`).join('  ') : '(aucune)'));

  // 4. Soldes
  L(`\n──── 4. SOLDES & TRÉSORERIE ────`);
  L(`  solde d'un joueur (à chaque mouvement) : médiane ${pctile(T.bal, .5)}  p90 ${pctile(T.bal, .9)}  p99 ${pctile(T.bal, .99)}  MAX ${hmax(T.bal)} M€`);
  L(`  plus gros montant tenu par un joueur DANS une partie : médiane ${pctile(T.holdMax, .5)}  p90 ${pctile(T.holdMax, .9)}  p99 ${pctile(T.holdMax, .99)}  MAX ${hmax(T.holdMax)} M€`);
  L(`  argent TOTAL en circulation (pic/partie) : médiane ${pctile(T.circ, .5)}  p90 ${pctile(T.circ, .9)}  p99 ${pctile(T.circ, .99)}  MAX ${hmax(T.circ)} M€`);
  L(`  → un joueur détient rarement plus de ${pctile(T.holdMax, .9)} M€ ; la banque doit couvrir ~${pctile(T.circ, .99)} M€ (p99).`);

  // 5. Coupures
  L(`\n──── 5. ÉVALUATION DES COUPURES (liste de prix réelle, amendes incluses) ────`);
  const dist = {}; for (const k in T.pay) dist[k] = T.pay[k]; for (const k in T.fine) dist[k] = (dist[k] || 0) + T.fine[k];
  const cands = [[1], [1, 5], [1, 2, 5], [1, 2, 5, 10], [1, 3], [1, 3, 9], [1, 4, 12], [2, 5], [3, 9], [3, 6, 12], [1, 2, 4, 8]];
  L(`  ${'coupures'.padEnd(16)}${'couverture'.padStart(12)}${'cartes/paiement'.padStart(18)}`);
  const evals = cands.map(D => evalDenoms(D, dist)).sort((a, b) => (b.cov - a.cov) || (a.cards - b.cards));
  evals.forEach(r => L(`  ${r.D.padEnd(16)}${(r.cov + '%').padStart(12)}${String(r.cards == null ? '—' : r.cards).padStart(18)}`));
  const mult3 = hkeys(dist).filter(k => k % 3 === 0).reduce((a, k) => a + dist[k], 0);
  L(`  base-3 : ${(100 * mult3 / hcount(dist)).toFixed(1)}% du volume est multiple de 3 (le reste = achats 4/8, protéger 5, dénoncer 2).`);

  // 6. Équilibrage par N (seuil actuel 45)
  L(`\n──── 6. ÉQUILIBRAGE par nombre de joueurs (seuil 45) ────`);
  L(`  ${'N'.padEnd(4)}${'manches'.padStart(9)}${'%seuil'.padStart(9)}${'voixVainq'.padStart(11)}${'écartSièges'.padStart(13)}${'dénonc/partie'.padStart(15)}`);
  for (const N of NS) { const p = T.perN[N]; const wins = NS.length && p.seat; const pcts = []; for (let s = 0; s < N; s++) pcts.push(100 * (p.seat[s] || 0) / p.games); const spread = Math.max(...pcts) - Math.min(...pcts);
    L(`  ${String(N).padEnd(4)}${(p.turns / p.games).toFixed(1).padStart(9)}${(100 * p.seuil / p.games).toFixed(0).padStart(8)}%${(p.winVoix / p.games).toFixed(1).padStart(11)}${(spread.toFixed(1) + ' pts').padStart(13)}${(p.den / p.games).toFixed(1).padStart(15)}`); }
  L(`  (%seuil bas = trop de parties finies au garde-fou faute d'électeurs ; écartSièges = avantage du 1er joueur.)`);

  // 7. Seuil recommandé (calibration) — piste de changement
  L(`\n──── 7. SEUIL RECOMMANDÉ par N (cible : ~44 tours, ≥90% par le seuil) ────`);
  const cal = CN.calibrate(300);
  for (const N of NS) { const r = cal[N]; L(r ? `  ${N}j → seuil ${String(r.X).padStart(2)}  (manches ${r.avgManches}, %seuil ${r.pctSeuil}, écart ${r.seatSpread})` : `  ${N}j → aucun ≥90% trouvé dans la plage testée`); }

  // ---- fichiers ----
  const dir = path.join(__dirname, 'reports'); fs.mkdirSync(dir, { recursive: true });
  const csv = (rows) => rows.map(r => r.join(',')).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'payments.csv'), csv([['montant', 'occurrences', 'pct_volume'], ...pctRows(T.pay).map(r => [r.amount, r.n, r.pct])]));
  fs.writeFileSync(path.join(dir, 'receipts.csv'), csv([['montant', 'occurrences'], ...hkeys(T.recv).map(k => [k, T.recv[k]])]));
  fs.writeFileSync(path.join(dir, 'fines.csv'), csv([['saleSum', 'occurrences'], ...hkeys(T.fine).map(k => [k, T.fine[k]])]));
  fs.writeFileSync(path.join(dir, 'balances.csv'), csv([['solde', 'occurrences'], ...hkeys(T.bal).map(k => [k, T.bal[k]])]));
  fs.writeFileSync(path.join(dir, 'holdings_max.csv'), csv([['max_tenu_partie', 'occurrences'], ...hkeys(T.holdMax).map(k => [k, T.holdMax[k]])]));
  fs.writeFileSync(path.join(dir, 'circulation.csv'), csv([['total_circulation_pic', 'occurrences'], ...hkeys(T.circ).map(k => [k, T.circ[k]])]));
  fs.writeFileSync(path.join(dir, 'denominations.csv'), csv([['coupures', 'couverture_pct', 'cartes_par_paiement'], ...evals.map(r => [r.D, r.cov, r.cards])]));
  fs.writeFileSync(path.join(dir, 'per_n.csv'), csv([['N', 'parties', 'manches_moy', 'pct_seuil', 'voix_vainqueur', 'denonc_moy'], ...NS.map(N => { const p = T.perN[N]; return [N, p.games, +(p.turns / p.games).toFixed(2), +(100 * p.seuil / p.games).toFixed(1), +(p.winVoix / p.games).toFixed(2), +(p.den / p.games).toFixed(2)]; })]));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ totalGames, ms, workers: jobs.length,
    payByType: T.paySum, recvByType: T.recvSum, priceList: T.pay, fines: T.fine,
    balances: { median: pctile(T.bal, .5), p90: pctile(T.bal, .9), p99: pctile(T.bal, .99), max: hmax(T.bal) },
    holdMax: { median: pctile(T.holdMax, .5), p99: pctile(T.holdMax, .99), max: hmax(T.holdMax) },
    circulation: { median: pctile(T.circ, .5), p99: pctile(T.circ, .99), max: hmax(T.circ) },
    denominations: evals, perN: T.perN, seuilRecommande: cal }, null, 2));

  L(`\n──── FICHIERS écrits dans tools/reports/ ────`);
  L(`  payments.csv · receipts.csv · fines.csv · balances.csv · holdings_max.csv · circulation.csv · denominations.csv · per_n.csv · summary.json`);
  L(`===============================================================================\n`);
}
