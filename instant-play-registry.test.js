'use strict';
/* What the FM INSTANT PLAY library may show, and which registry fights may be played. No database. */
const assert = require('node:assert/strict'), { fromRegistry, listing, finalized, named } = require('./instant-play/registry');
const row = (n, a) => Array.from({ length: n }, (_, i) => ({ roundNumber: i + 1, HP: 20, BP: 10, TP: 30, RW: a ? 100 : 25, RL: a ? 25 : 100, KO: a ? 0 : 500, SP: a ? 0 : 500 }));
const fight = x => ({ _id: 'a'.repeat(24), matchCategory: 'boxing', matchFighterA: 'KATIE STONE', matchFighterB: 'AMANDA CRUZ', matchName: 'HBO', maxRounds: 12, matchDate: '2020-03-02', matchStatus: 'Finished', matchShadowStatus: 'active', matchShadowOpenStatus: 'open', fighterAImage: 'https://res.cloudinary.com/x/image/upload/v1/a.png', fighterBImage: 'https://res.cloudinary.com/x/image/upload/v1/b.png', BoxingMatch: { fighterOneStats: row(12, 1), fighterTwoStats: row(12) }, ...x });
let d = listing(fight()); assert.equal(d.a, 'Katie Stone'); assert.ok(d.ra && d.rb && d.final); assert.ok(fromRegistry(fight()).f && finalized(fight()));
assert.ok(!/stats|"off"|"rw"|"KO"/.test(JSON.stringify(d)), 'a listing never holds scores');
/* Shown, but not playable. */
const none = fight({ matchStatus: 'Ongoing', BoxingMatch: { fighterOneStats: [], fighterTwoStats: [] } }); assert.ok(listing(none)); assert.ok(!fromRegistry(none).f && !finalized(none));
const scoredOnly = fight({ matchStatus: 'Ongoing' }); assert.ok(listing(scoredOnly) && !fromRegistry(scoredOnly).f, 'scored but not finalized stays out');
assert.ok(!fromRegistry(fight({ BoxingMatch: { fighterOneStats: row(6, 1), fighterTwoStats: row(6) } })).f, 'finalized with rounds missing stays out');
/* Never shown. */
for (const x of [{ matchStatus: 'Draft' }, { matchShadowStatus: 'draft' }, { matchShadowStatus: 'inactive' }, { matchName: 'TEST' }, { matchFighterA: '' }, { matchCategory: 'chess' }, { _id: '670472bece8c1629c2c6b9c7' }, { shadowIdentityHidden: true }]) assert.equal(listing(fight(x)), null, JSON.stringify(x));
/* A mystery contest that has ended is a past fight again, on the date it was really fought. */
d = listing(fight({ shadowIdentityHidden: true, shadowAutoPublished: true, matchStatus: 'Closed', matchShadowOpenStatus: 'closed', matchDate: '2027-01-01', shadowOriginalMatchDate: '2020-03-02' })); assert.equal(d.date, 'Mar 2, 2020');
/* Bare knuckle keeps the bare-fist artwork, and only clear-background library pictures are used. */
const { resolve, seeThrough, prepare } = require('./instant-play/artwork'), kn = m => u => m[u], U = (x, e = 'png') => `https://res.cloudinary.com/x/image/upload/v1/${x}.${e}`, bx = (o = {}) => ({ sport: 'boxing', ra: U('a'), rb: U('b'), rp: '', ...o });
assert.equal(resolve(bx(), 'auto', kn({})).how, 'cut'); assert.equal(resolve(bx({ sport: 'bareknuckle' }), 'auto', kn({})).how, 'drawn'); assert.ok(resolve(bx({ sport: 'bareknuckle' }), 'cut', kn({})).bk);
assert.equal(resolve(bx({ rb: 'https://i.ibb.co/x/a.png' }), 'auto', kn({})).how, 'drawn'); assert.equal(resolve(bx({ rb: U('b', 'jpg') }), 'auto', kn({})).how, 'drawn'); assert.equal(resolve(bx({ rb: U('b', 'jpg') }), 'auto', kn({ [U('b', 'jpg')]: { ok: true, use: U('cut') } })).pb, U('cut'));
{ const P = U('p', 'jpg'), hi = { ok: true, w: 900, h: 1200 }, lo = { ok: false, w: 300, h: 400 }; assert.equal(resolve(bx({ rp: P }), 'auto', kn({ [P]: hi })).rp, P); assert.equal(resolve(bx({ rp: P }), 'auto', kn({ [P]: lo })).how, 'cut'); assert.equal(resolve(bx({ rp: P }), 'poster', kn({ [P]: lo })).how, 'poster'); assert.equal(resolve(bx({ rp: P }), 'drawn', kn({ [P]: hi })).how, 'drawn'); }
const wr = x => ({ _id: 'b'.repeat(24), gameMode: 'PRO_WRESTLING', competitorA: { displayName: 'Big Slam' }, competitorB: { displayName: 'Iron Mask' }, matchDate: '2023-01-01', status: 'FINALIZED', ...x });
assert.equal(listing(wr()).sport, 'wrestling'); assert.equal(listing(wr({ status: 'OPEN', matchDate: '2999-01-01' })), null, 'contests still to come are not past fights'); assert.equal(listing(wr({ status: 'CANCELLED' })), null); assert.equal(listing(wr({ status: 'SCORING' })).final, false);
assert.equal(named(fight({ fighterAId: { displayName: 'Katie S.', primaryImage: 'p' } })).fighterAImage, 'p');
console.log('Instant Play registry tests passed.');
