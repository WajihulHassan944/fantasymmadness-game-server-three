'use strict';
/* Reads fights from the existing Shadow Fight Registry. Read only: nothing here can write to it.
   Documented differences in the old records are cleaned while copying:
   - a knockout marker counts only in the round the fight really ended
   - a gold-corner round win is read from either fighter's record, so it pays 100 + 25 like red
   - both 500 and 25 finish markers mean the same thing, and a correct finish always pays 500 */
const { PTS, SPORTS, officialErrors } = require('./rules');
const OWNER_FIX = {
  '671a8ad617ad6752ffd1c22f': { skip: 'Video game gameplay, not a real fight' },
  '66ee19d922a1cfee02c10738': { sport: 'boxing' },
  '670472bece8c1629c2c6b9c7': { skip: 'On hold until the owner confirms its scores and the full names' },
};
const txt = v => String(v ?? '').trim();
/* Spelling fixed while copying. The registry itself is not changed, and the owner can still edit any name. */
const SPELL = {
  'flyod mayweather': 'Floyd Mayweather', 'mikael mayer': 'Mikaela Mayer', 'frazer clark': 'Frazer Clarke', 'khallid graidia': 'Khalid Graidia',
  'endysemeleer': 'Endy Semeleer', 'tyjani beztatati': 'Tyjani Beztati', 'yuri farcus': 'Yuri Farcas', 'stepn thompson': 'Stephen Thompson',
  'subastian fundora': 'Sebastian Fundora', 'julio ceaser chavez': 'Julio Cesar Chavez', 'olek sandr usyk': 'Oleksandr Usyk', 'fernado vargas': 'Fernando Vargas',
  'jose louis castillo': 'Jose Luis Castillo', 'jaron boots enis': 'Jaron Ennis', 'jean siva': 'Jean Silva', 'connor benn': 'Conor Benn', 'alfred angulo': 'Alfredo Angulo', 'johny lawson': 'Jonny Lawson',
};
const PLACE = { 'don king': 'Don King', 'top rank': 'Top Rank', 'netflix': 'Netflix', 'nbc sports': 'NBC Sports', 'hbo after dark': 'HBO After Dark', 'mayweather promotions': 'Mayweather Promotions', 'premier boxing': 'Premier Boxing', 'bybbkb': 'BYB BKB' };
/* Many old names were typed in capitals. The copy uses normal capitals; the owner can still edit any name. */
const typed = v => { const t = txt(v).replace(/\s+/g, ' '); return t && t === t.toUpperCase() ? t.toLowerCase().replace(/(^|[\s'’.-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/\bMc(\p{L})/gu, (_, b) => 'Mc' + b.toUpperCase()).replace(/\b(Ii|Iii|Iv)\b/g, x => x.toUpperCase()) : t; };
const person = v => { const t = typed(v); return SPELL[t.toLowerCase()] || t; }, place = v => PLACE[txt(v).toLowerCase()] || txt(v);
const n = v => (v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);
const classify = t => /bare/i.test(t) ? 'bareknuckle' : /kick/i.test(t) ? 'kickboxing' : /mixed martial|\bmma\b/i.test(t) ? 'mma' : /special|against/i.test(t) ? '' : /wrestling/i.test(t) ? 'wrestling' : /boxing/i.test(t) ? 'boxing' : '';
const when = v => { const d = new Date(v); return v && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'Date not recorded'; };

/* A mystery contest moves a past fight to a new date, so the date it was really fought comes first. */
const fought = m => m.shadowOriginalMatchDate || m.matchDate, low = v => txt(v).toLowerCase(), wr = m => m.gameMode === 'PRO_WRESTLING' || !!m.competitorA;
const sportOf = m => wr(m) ? 'wrestling' : OWNER_FIX[txt(m._id)]?.sport || classify(txt(m.matchCategoryTwo)) || classify(txt(m.matchCategory));
const styleOf = (a, b) => Math.abs([...a + b].reduce((t, c) => t * 31 + c.charCodeAt(0) | 0, 7)) % 12;

function fromRegistry(m) {
  const id = txt(m?._id?.$oid || m?._id || m?.id), name = `${txt(m?.matchFighterA || m?.competitorA?.displayName) || 'Unnamed'} vs ${txt(m?.matchFighterB || m?.competitorB?.displayName) || 'unnamed'}`, bad = why => ({ id, name, why });
  if (!m || typeof m !== 'object' || !id) return bad('Not a fight record');
  const fix = OWNER_FIX[id] || {}; if (fix.skip) return bad(fix.skip);
  let sport, off, a, b, rounds, date, venue;
  if (m.gameMode === 'PRO_WRESTLING' || m.competitorA) {
    if (m.status && m.status !== 'FINALIZED') return bad('Not finished yet');
    sport = 'wrestling'; a = person(m.competitorA?.displayName); b = person(m.competitorB?.displayName); rounds = 1; date = when(m.scheduledAt || m.matchDate); venue = place(m.venue || m.eventName);
    const s = x => SPORTS.wrestling.stats.map(k => n(x?.[k]));
    if (!['A', 'B'].includes(m.officialWinner)) return bad('No winner recorded');
    off = { n: 1, rw: m.officialWinner, stats: [[s(m.officialStats?.competitorA), s(m.officialStats?.competitorB)]], fin: null, method: txt(m.finishType).toUpperCase() || 'OTHER', winner: m.officialWinner };
  } else {
    /* A finished fight that was reused as a mystery contest is left as Closed afterwards. */
    if (m.matchStatus && m.matchStatus !== 'Finished' && !(m.matchStatus === 'Closed' && m.shadowAutoPublished === true)) return bad('Not finished yet');
    sport = fix.sport || classify(txt(m.matchCategoryTwo)) || classify(txt(m.matchCategory)); if (!sport || sport === 'wrestling') return bad('Combat sport not recognized');
    a = person(m.matchFighterA); b = person(m.matchFighterB); date = when(fought(m)); venue = place(m.venue || m.matchName);
    const M = SPORTS[sport].stats.length === 3 ? m.BoxingMatch : m.MMAMatch, order = L => [...(L || [])].sort((x, y) => (x.roundNumber || 0) - (y.roundNumber || 0)), one = order(M?.fighterOneStats), two = order(M?.fighterTwoStats);
    if (!one.length || one.length !== two.length) return bad('Round scores are missing');
    rounds = Math.max(n(m.maxRounds) || 0, one.length);
    const rw = one.map((r, i) => Number(r.RW) === PTS.RW ? 'A' : Number(two[i].RW) === PTS.RW || (Number(r.RW) === PTS.RL && Number(two[i].RL) === PTS.RW) ? 'B' : ''); if (rw.includes('')) return bad('A round has no winner');
    const mark = one.map((r, i) => Number(r.KO) === PTS.KO ? 'A' : (Number(r.KO) === 25 && Number(two[i].KO) !== 25) || (Number(two[i].KO) === PTS.KO && Number(two[i].SP) !== PTS.KO) ? 'B' : ''), hits = mark.filter(Boolean).length, every = hits === mark.length && hits > 1;
    if (hits > 1 && !every) return bad('More than one finish is recorded');
    /* The earliest records marked a corner in every round. There, a finish exists only if the fight stopped early. */
    const end = every ? (one.length < rounds ? one.length - 1 : -1) : mark.findIndex(Boolean), fin = end < 0 ? null : { r: end + 1, side: mark[end] }, len = fin ? fin.r : one.length;
    off = { n: len, rw: rw.slice(0, len).join(''), stats: one.slice(0, len).map((r, i) => [r, two[i]].map(x => SPORTS[sport].stats.map(k => n(x[k])))), fin, method: fin ? 'KO' : 'Decision' };
  }
  if (!a || !b) return bad('A fighter name is missing');
  if ([a, b].some(x => /^test\b/i.test(x))) return bad('This looks like a test entry, not a real fight');
  if (off.stats.flat(2).some(Number.isNaN)) return bad('Some round numbers are blank');
  const e = officialErrors(sport, off, rounds); if (e.length) return bad(e[0]);
  const regImage = [m.fightPosterImage, m.promotionBackground].map(txt).find(u => /^https:\/\//.test(u)) || '';
  return { id, name, off, f: { sport, a, b, date, venue: venue || 'Venue not recorded', rounds, regImage, vurl: /^https:\/\//.test(m.matchVideoUrl || '') ? m.matchVideoUrl : '', style: styleOf(a, b) } };
}

/* The registry's own final step: only an administrator can mark a fight Finished, or a wrestling match FINALIZED. */
const finalized = m => wr(m) ? m.status === 'FINALIZED' : m.matchStatus === 'Finished';
/* What the fight library may show, scored or not. Never any scores. Returns null for anything the owner has not put on display:
   drafts, switched-off fights, test entries, fights on hold, contests still to come, and a mystery contest that is open right now. */
function listing(m, now = Date.now()) {
  const id = txt(m?._id); if (!id || OWNER_FIX[id]?.skip) return null;
  if ([m.matchStatus, m.status, m.matchShadowStatus].some(v => low(v) === 'draft') || m.draft === true || m.isDraft === true || low(m.matchShadowStatus) === 'inactive') return null;
  if (m.shadowIdentityHidden === true && low(m.matchShadowOpenStatus) !== 'closed') return null;
  const w = wr(m), sport = sportOf(m), t = new Date(fought(m)).getTime();
  if (!sport || /^(cancelled|canceled)$/i.test(txt(m.status)) || (w && !finalized(m) && !(fought(m) && t < now))) return null;
  const a = person(w ? m.competitorA?.displayName : m.matchFighterA), b = person(w ? m.competitorB?.displayName : m.matchFighterB); if (!a || !b || [a, b, txt(m.matchName)].some(x => /^test\b/i.test(x))) return null;
  /* Fighter pictures from the owner's own library, cut out on a clear background. Bare knuckle keeps the approved bare-fist artwork,
     because a fighter's library picture can show gloves or wraps. */
  const pic = u => /^https:\/\/res\.cloudinary\.com\/[^\s"'<>]+\/upload\/[^\s"'<>]+\.(png|webp)$/i.test(txt(u)) ? txt(u) : '', pa = pic(w ? m.competitorA?.image : m.fighterAImage), pb = pic(w ? m.competitorB?.image : m.fighterBImage), both = pa && pb && sport !== 'bareknuckle';
  return { id, sport, a, b, date: when(fought(m)), venue: place(m.venue || (w ? m.eventName : m.matchName)) || 'Venue not recorded', rounds: w ? 1 : n(m.maxRounds) || 0, style: styleOf(a, b), pa: both ? pa : '', pb: both ? pb : '', final: finalized(m) };
}
/* The same names and pictures the rest of the website shows: the fighter library first, then what is typed on the fight. */
function named(m) {
  const A = m.fighterAId?.displayName ? m.fighterAId : null, B = m.fighterBId?.displayName ? m.fighterBId : null;
  return { ...m, matchFighterA: A?.displayName || m.matchFighterA, matchFighterB: B?.displayName || m.matchFighterB, fighterAImage: (m.fighterAImageOverride && m.fighterAImage) || A?.primaryImage || m.fighterAImage, fighterBImage: (m.fighterBImageOverride && m.fighterBImage) || B?.primaryImage || m.fighterBImage };
}
module.exports = { fromRegistry, listing, finalized, named, OWNER_FIX };
