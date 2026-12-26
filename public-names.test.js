'use strict';
// The three public lists show the chosen display name only; order, points,
// referral counts and ids are exactly what the database and scoring return.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (from) => { const at = source.indexOf(from); assert(at > 0, from); return source.slice(at, source.indexOf('\n});', at) + 4); };
const helpers = source.slice(source.indexOf('function publicPlayerName('), source.indexOf("app.get('/api/public/user-directory'"));
const id = (n) => String(n).padStart(24, '0');
const accounts = [
  { _id: id(1), firstName: 'Realone', lastName: 'Secretlast', playerName: 'KO King', profileUrl: 'https://img.test/1.png', email: 'a@private.test' },
  { _id: id(2), firstName: 'Realtwo', lastName: 'Secretlast', email: 'b@private.test' },
  { _id: id(3), firstName: 'Realthree', lastName: 'Secretlast', playerName: 'c@private.test' },
  { _id: id(4), firstName: 'Realfour', lastName: 'Secretlast', playerName: '775-555-1234' },
];
const query = (rows) => { let f; const q = { select: (v) => { f = v.split(' '); return q; }, limit: () => q, lean: async () => rows.map((r) => (f ? Object.fromEntries(Object.entries(r).filter(([k]) => f.includes(k))) : r)) }; return q; };
const routes = {}, dig = (o, p) => p.replace('$referrerDetails.', '').split('.').reduce((x, k) => x?.[k], o);
const scores = [[2, 90, 1], [1, 120, 0], [3, 40, 1], [4, 10, 0], [5, 5, 0]].map(([n, p, paid]) => ({ playerId: id(n), predictions: p, ...(paid ? { prizePoolEnteredAt: 1 } : {}) }));
const context = {
  console, Map, Set, String, Number, Array, Object, parsePositiveInteger: (v, d) => d,
  app: { get: (p, h) => { routes[p] = h; } }, User: { find: () => query(accounts) },
  Referral: { aggregate: async (steps) => { const shape = steps.at(-1).$project.referrer; return [[1, 7], [2, 3], [3, 1]].map(([n, c]) => ({ referralsCount: c, referrer: JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(shape).map(([k, p]) => [k, dig(accounts[n - 1], p)])))) })); } },
  Match: { findById: () => ({ lean: async () => ({ matchCategory: 'boxing', optionalPrizeEntryFee: 5, BoxingMatch: { fighterOneStats: [], fighterTwoStats: [] } }) }) }, Shadow: {}, Score: { find: () => ({ lean: async () => scores }) },
  calculateClassicPredictionPoints: (p) => p,
};
vm.runInNewContext([helpers, cut("app.get('/api/public/user-directory'"), cut("app.get('/api/referrals'"), cut("app.get('/api/matches/:matchId/leaderboard'")].join('\n'), context);
const get = async (p) => { let out; const res = { status: (s) => { assert.equal(s, 200); return res; }, json: (b) => { out = JSON.parse(JSON.stringify(b)); return res; } }; await routes[p]({ query: {}, params: { matchId: 'm' } }, res); return out; };
(async () => {
  const label = (n) => `Player ${id(n).slice(-6)}`, names = ['KO King', label(2), label(3), label(4)];
  const people = await get('/api/public/user-directory'), refs = await get('/api/referrals'), fight = await get('/api/matches/:matchId/leaderboard');
  assert.doesNotMatch(JSON.stringify([people, refs, fight]), /Real|Secret|@|555/);
  assert.deepEqual(people.map((p) => [p._id, p.firstName, p.lastName, p.playerName]), names.map((n, i) => [id(i + 1), n, '', n]));
  assert.equal(people[0].profileUrl, 'https://img.test/1.png');
  assert.deepEqual(refs.map((r) => [r.referrer._id, r.referrer.firstName, r.referrer.lastName, r.referralsCount]), [[id(1), 'KO King', '', 7], [id(2), names[1], '', 3], [id(3), names[2], '', 1]]);
  assert.deepEqual(fight.leaderboard.map((r) => [r.userId, r.firstName, r.totalPoints, r.rank]), [[id(1), 'KO King', 120, 1], [id(2), names[1], 90, 2], [id(3), names[2], 40, 3], [id(4), names[3], 10, 4], [id(5), label(5), 5, 5]]);
  // Prize-pool standings exist only where the optional prize entry has shipped.
  if (source.includes('prizePoolLeaderboard')) assert.deepEqual(fight.prizePoolLeaderboard.map((r) => [r.userId, r.totalPoints, r.rank]), [[id(2), 90, 1], [id(3), 40, 2]]);
  assert.equal(fight.entrants, 5);
  console.log('Public name tests passed.');
})().catch((e) => { console.error(e); process.exit(1); });
