'use strict';
/* Public leaderboards send approved fields only. */
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require.resolve('./server.js'), 'utf8');
const start = source.indexOf('function toPublicLeaderboardRow('), end = source.indexOf('async function buildClassicLeaderboard(');
const make = vm.runInNewContext(`(${source.slice(start, end).trim()})`);
const ALLOWED = ['_id', 'displayName', 'playerName', 'name', 'profileUrl', 'rank', 'globalRank', 'tierRank', 'skillTier', 'totalPoints', 'points'].sort();
const account = { _id: '0123456789abcdef01234567', firstName: 'Realfirst', lastName: 'Reallast', email: 'private@example.test', phone: '5550001111', zipCode: '99999', tokens: '777', currentPlan: 'PlanX', preferredPaymentMethod: 'PayX', billing: { address: '1 Private Road', city: 'Secretville' }, futureField: 'futuresecret', displayName: 'Realfirst Reallast', profileUrl: 'https://img.example.test/a.png', rank: 1, globalRank: 1, tierRank: 1, skillTier: 'rookie', totalPoints: 50, points: 50 };
const PRIVATE = /Realfirst|Reallast|private@|5550001111|99999|777|PlanX|PayX|Private Road|Secretville|futuresecret/;
for (const [publicName, shown] of [['Champ', 'Champ'], ['', 'Player 234567'], ['private@example.test', 'Player 234567'], ['555-000-1111', 'Player 234567']]) {
  const row = make({ ...account, publicName });
  assert.deepEqual(Object.keys(row).sort(), ALLOWED); assert.equal(row.displayName, shown); assert.doesNotMatch(JSON.stringify(row), PRIVATE);
  assert.equal(row.totalPoints, 50); assert.equal(row.rank, 1);
}
assert.equal(make({ ...account, publicName: 'A', profileUrl: 'javascript:x' }).profileUrl, '');
assert.match(source, /\.slice\(0, resolvedLimit\)\s*\.map\(toPublicLeaderboardRow\)/);
console.log('Leaderboard privacy tests passed.');
