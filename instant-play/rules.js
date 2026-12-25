'use strict';
/* FM INSTANT PLAY scoring rules, server side.
   Same five scoring cards and point values as the approved preview. No other module may award points. */
const PTS = Object.freeze({ RW: 100, RL: 25, KO: 500, SP: 25 });
const PUNCH = ['HP', 'BP', 'TP'], STRIKE = ['ST', 'KI', 'KN', 'EL'];
const SPORTS = Object.freeze({
  boxing: { name: 'Boxing', stats: PUNCH },
  mma: { name: 'MMA', stats: STRIKE },
  kickboxing: { name: 'Kickboxing', stats: STRIKE },
  bareknuckle: { name: 'Bare Knuckle', stats: PUNCH },
  wrestling: { name: 'Pro Wrestling', stats: ['HP', 'BP', 'K', 'PM', 'FM'] },
});
const FINISH = ['PINFALL', 'SUBMISSION'], ENDINGS = [...FINISH, 'DQ', 'COUNT_OUT', 'NO_CONTEST', 'OTHER'];
const isSport = s => Object.prototype.hasOwnProperty.call(SPORTS, s);
const isWr = s => s === 'wrestling';
const count = v => Number.isInteger(v) && v >= 0 && v <= 999;

function officialErrors(sport, off, sched) {
  const e = []; if (!isSport(sport)) return ['Unknown sport.'];
  const k = SPORTS[sport].stats.length, wr = isWr(sport);
  if (!off || !Array.isArray(off.stats) || !off.stats.length || typeof off.rw !== 'string') return ['No round scores have been entered.'];
  if (!Number.isInteger(sched) || sched < 1 || sched > 15 || (wr && sched !== 1)) e.push('The number of scheduled rounds is not valid.');
  if (off.stats.length !== off.n || off.rw.length !== off.n) e.push('Round scores and round winners do not cover the same rounds.');
  if (/[^AB]/.test(off.rw)) e.push('A round winner is missing.');
  if (off.n > sched) e.push(`Scored ${off.n} rounds, but only ${sched} are scheduled.`);
  if (wr) { if (!ENDINGS.includes(off.method)) e.push('How the match ended is not recorded.'); }
  else {
    if (!off.fin && off.n !== sched) e.push('The fight stops early but no finish is recorded.');
    if (off.fin && (off.fin.r !== off.n || !['A', 'B'].includes(off.fin.side))) e.push('The finish is not in the last scored round.');
  }
  off.stats.forEach((r, i) => {
    if (!Array.isArray(r) || r.length !== 2) return e.push(`Round ${i + 1} needs both corners.`);
    r.forEach(side => {
      if (!Array.isArray(side) || side.length !== k) e.push(`Round ${i + 1} does not match the ${SPORTS[sport].name} card.`);
      else if (!side.every(count)) e.push(`Round ${i + 1} has a number that is negative, blank or impossible.`);
    });
  });
  return [...new Set(e)];
}

/* Scheduled rounds used by FANTASY MMADNESS. A fight of any other length stays out of play. */
const ROUNDS = { boxing: [12], mma: [3, 5], kickboxing: [5], bareknuckle: [5], wrestling: [1] };
const TIMES = ['UNDER_5', '5_TO_9_59', '10_TO_14_59', '15_TO_19_59', '20_TO_29_59', '30_PLUS'];
const CARD_ENDS = ['PINFALL', 'SUBMISSION', 'DQ', 'COUNT_OUT', 'OTHER'];

/* Returns a clean copy of the card, or a plain message saying what is wrong. Nothing unexpected is kept. */
function readCard(sport, picks, sched) {
  const k = SPORTS[sport].stats.length, wr = isWr(sport), ends = wr ? CARD_ENDS : ['A', 'B'], out = [];
  if (!Array.isArray(picks) || picks.length !== sched) return { error: `This fight needs a ${sched}-round card.` };
  for (const [i, p] of picks.entries()) {
    const where = wr ? 'Your card' : `Round ${i + 1}`;
    if (!p || !Array.isArray(p.a) || !Array.isArray(p.b) || p.a.length !== k || p.b.length !== k) return { error: `${where} does not match the ${SPORTS[sport].name} card.` };
    if ([...p.a, ...p.b].some(v => v === '' || v == null)) return { error: `${where} is not finished. Every box is required.` };
    if (![...p.a, ...p.b].every(count)) return { error: `${where} has a number outside 0 to 999.` };
    if (p.w !== 'A' && p.w !== 'B') return { error: `${where} is not finished. Pick the winner.` };
    if (!ends.includes(p.f)) return { error: `${where} is not finished. ${wr ? 'Choose how the match ends.' : 'Make your knockout pick.'}` };
    if (wr && !TIMES.includes(p.t)) return { error: `${where} is not finished. Pick the match time range.` };
    out.push({ a: [...p.a], b: [...p.b], w: p.w, f: p.f, ...(wr ? { t: p.t } : {}) });
  }
  return { card: out };
}

/* First calculation: walks the card box by box. */
function scoreCard(sport, off, picks) {
  const wr = isWr(sport), sum = { stats: 0, RW: 0, RL: 0, KO: 0, SP: 0 }, rounds = [];
  picks.forEach((p, i) => {
    if (i >= off.n) return rounds.push(0); // never fought, pays nothing
    let stats = 0, RW = 0, RL = 0, KO = 0, SP = 0;
    ['a', 'b'].forEach((side, s) => p[side].forEach((v, k) => { if (v <= off.stats[i][s][k]) stats += v; }));
    if (p.w === off.rw[i]) { RW = PTS.RW; if (!wr) RL = PTS.RL; }
    if (wr) { if (!FINISH.includes(off.method)) SP = PTS.SP; else if (p.f === off.method) KO = PTS.KO; }
    else if (off.fin && off.fin.r === i + 1) { if (p.f === off.fin.side) KO = PTS.KO; }
    else SP = PTS.SP;
    sum.stats += stats; sum.RW += RW; sum.RL += RL; sum.KO += KO; sum.SP += SP;
    rounds.push(stats + RW + RL + KO + SP);
  });
  return { rounds, sum, total: rounds.reduce((a, b) => a + b, 0) };
}
/* Second calculation, written a different way. A result is only released when both agree. */
function recheck(sport, off, picks) {
  const wr = isWr(sport), fought = picks.slice(0, off.n); let t = 0;
  for (let s = 0; s < 2; s++) for (let k = 0; k < SPORTS[sport].stats.length; k++) t += fought.reduce((x, p, i) => { const v = (s ? p.b : p.a)[k]; return x + (off.stats[i][s][k] - v >= 0 ? v : 0); }, 0);
  t += fought.filter((p, i) => p.w === off.rw.charAt(i)).length * (wr ? 100 : 125);
  if (wr) return t + (off.method === 'PINFALL' || off.method === 'SUBMISSION' ? (fought[0].f === off.method) * 500 : 25);
  t += 25 * (off.fin ? off.n - 1 : off.n);
  return t + (off.fin && fought[off.fin.r - 1].f === off.fin.side ? 500 : 0);
}
const perfect = (sport, off) => off.stats.map((r, i) => ({ a: r[0], b: r[1], w: off.rw[i], f: isWr(sport) ? (CARD_ENDS.includes(off.method) ? off.method : 'OTHER') : off.fin && off.fin.r === i + 1 ? off.fin.side : 'A', ...(isWr(sport) ? { t: '20_TO_29_59' } : {}) }));
const maxScore = (sport, off) => scoreCard(sport, off, perfect(sport, off)).total;
const targetAt = (max, pct) => Math.ceil(max * pct / 100 - 1e-9);
/* Can any real card reach the target? The 500 finish points come all at once, so gaps are possible. */
function reachable(sport, off, target) {
  const wr = isWr(sport), stats = off.stats.flat(2).reduce((a, b) => a + b, 0), each = wr ? 100 : 125, ends = wr ? FINISH.includes(off.method) : !!off.fin, sp = PTS.SP * (wr ? (ends ? 0 : 1) : off.n - (ends ? 1 : 0));
  for (let k = 0; k <= off.n; k++) for (const ko of ends ? [0, PTS.KO] : [0]) { const base = k * each + ko + sp; if (Math.max(base, target) <= base + stats) return true; }
  return false;
}
module.exports = { PTS, SPORTS, ROUNDS, TIMES, CARD_ENDS, FINISH, ENDINGS, isSport, isWr, officialErrors, readCard, scoreCard, recheck, perfect, maxScore, targetAt, reachable };
