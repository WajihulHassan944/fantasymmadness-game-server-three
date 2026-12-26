const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { isFightOpenForEntry } = require('./fight-entry-time');

const source = readFileSync(require.resolve('./server.js'), 'utf8');
const rules = source.slice(source.indexOf('function getFightEntryFeeEdit'), source.indexOf("app.post('/api/fights/:fightId/entries'"));

function setup({ fee = 6266, balance = 10000, withScore = true, entryClosedAt = null } = {}) {
  const predictions = [{ round: 1, rwPrediction1: 100 }];
  let card = withScore ? { _id: 'saved', playerId: 'player', predictions } : null;
  const fight = {
    id: 'fight', optionalPrizeEntryFee: fee, matchType: 'LIVE', matchTokens: 0,
    lockAt: new Date(Date.now() + 60000), entryClosedAt,
    pot: 10000, collectedFees: 0, userPredictions: [],
    async save() {},
  };
  const ledger = [];
  const user = { tokens: String(balance), async save() {} };
  const query = (value) => ({ then: (next) => Promise.resolve(value).then(next), lean: () => Promise.resolve(value), select() { return this; } });
  const ctx = vm.createContext({
    isFightOpenForEntry,
    fightEntryError: (status, message, code) => Object.assign(new Error(message), { status, code }),
    runFightEntryTransaction: (fn) => fn({}),
    withFightSession: (q) => q,
    Match: { findById: () => query(fight) },
    mongoose: { isValidObjectId: () => false },
    User: { findById: () => query(user) },
    Score: {
      findOne: () => query(card),
      async findByIdAndUpdate(id, update) {
        assert.equal(id, card._id);
        Object.assign(card, update.$set);
        return card;
      },
      async create([entry]) {
        assert.equal(card, null);
        card = { ...entry, _id: 'saved' };
        return [card];
      },
    },
    FightEntryLedger: { async create([entry]) { ledger.push(entry); } },
    checkPlayEligibility: () => null,
    fightTokenBalance: Number,
    clearPublicResponseCache() {},
  });
  vm.runInContext(rules, ctx);
  const upgrade = (prizePoolFee = fee) => ctx.createFightEntry({ userId: 'player', fightId: 'fight', prizePoolFee });
  return { ctx, fight, ledger, predictions, user, upgrade, get card() { return card; } };
}

test('blank remains free while a positive edit on a free fight opens an optional offer', () => {
  const { ctx } = setup();
  assert.equal(ctx.getFightEntryFeeEdit({}, '').patch.optionalPrizeEntryFee, undefined);
  assert.equal(ctx.getFightEntryFeeEdit({}, '6266').patch.optionalPrizeEntryFee, 6266);
  assert.equal(ctx.getFightEntryFeeEdit({}, '6266').opened, true);
  assert.equal(ctx.getFightEntryFeeEdit({ matchTokens: 1000 }, 2000).patch.matchTokens, 2000);
  assert.equal(ctx.getFightEntryFeeEdit({ optionalPrizeEntryFee: 6266, collectedFees: 6266 }, '').status, 409);
});

test('submitting the regular scorecard remains free after the optional offer opens', async () => {
  const fixture = setup({ withScore: false });
  const result = await fixture.ctx.createFightEntry({ userId: 'player', fightId: 'fight', predictions: fixture.predictions });
  assert.equal(result.entryFeeCharged, 0);
  assert.equal(fixture.card.predictions, fixture.predictions);
  assert.equal(fixture.ledger.length, 0);
});

test('a paid opt-in keeps the saved card and retry bills the wallet only once', async () => {
  const fixture = setup();
  const originalCard = fixture.card;
  assert.equal((await fixture.upgrade()).entry, originalCard);
  assert.equal((await fixture.upgrade()).idempotent, true);
  assert.equal(fixture.card.predictions, fixture.predictions);
  assert.ok(fixture.card.prizePoolEnteredAt);
  assert.equal(fixture.ledger.length, 1);
  assert.equal(fixture.user.tokens, '3734');
  assert.equal(fixture.fight.pot, 10000);
});

test('failed opt-ins never alter the scorecard or debit the wallet', async () => {
  for (const [options, fee, code] of [
    [{ balance: 0 }, 6266, 'INSUFFICIENT_FUNDS'],
    [{ withScore: false }, 6266, 'SCORECARD_REQUIRED'],
    [{ entryClosedAt: new Date() }, 6266, 'FIGHT_LOCKED'],
    [{}, 12000, 'PRIZE_POOL_FEE_CHANGED'],
  ]) {
    const fixture = setup(options);
    await assert.rejects(fixture.upgrade(fee), { code });
    assert.equal(fixture.card?.prizePoolEnteredAt, undefined);
    assert.equal(fixture.ledger.length, 0);
  }
});

test('the public leaderboard ranks opted-in scorecards separately and retains free entries', async () => {
  const start = source.indexOf("app.get('/api/matches/:matchId/leaderboard'");
  const end = source.indexOf('// PRIZE SETTLEMENT', start);
  const rows = [
    { playerId: 'free', predictions: [100] },
    { playerId: 'paid', predictions: [75], prizePoolEnteredAt: new Date() },
    { playerId: 'refunded', predictions: [125], prizePoolEnteredAt: new Date(), refunded: true },
  ];
  const query = (value) => ({ select() { return this; }, lean: async () => value });
  let handler;
  const names = source.slice(source.indexOf('function publicPlayerName('), source.indexOf("app.get('/api/public/user-directory'"));
  vm.runInNewContext(names + source.slice(start, end), {
    app: { get(_path, callback) { handler = callback; } },
    Match: { findById: () => query({ optionalPrizeEntryFee: 6266, matchCategory: 'boxing', BoxingMatch: { fighterOneStats: [], fighterTwoStats: [] } }) },
    Score: { find: () => query(rows) },
    User: { find: () => query([]) },
    calculateClassicPredictionPoints: ([score]) => score,
  });
  let body;
  await handler({ params: { matchId: 'fight' } }, {
    status(code) { assert.equal(code, 200); return this; },
    json(value) { body = value; },
  });
  assert.deepEqual(Array.from(body.leaderboard, (row) => row.userId), ['free', 'paid']);
  assert.deepEqual(Array.from(body.prizePoolLeaderboard, (row) => [row.userId, row.rank]), [['paid', 1]]);
});
