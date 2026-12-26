'use strict';
/* While FM INSTANT PLAY is private, only listed, verified accounts reach it. Real module, real sign-in checks, no database. */
const assert = require('node:assert/strict'), http = require('node:http'), express = require('express'), jwt = require('jsonwebtoken'), mongoose = require('mongoose');
mongoose.set('bufferTimeoutMS', 60);
Object.assign(process.env, { INSTANT_PLAY_ENV: 'on', INSTANT_PLAY_TEST: 'on', JWT_SECRET: 'x'.repeat(40), INSTANT_PLAY_TESTERS: 'Tester@Example.test' });
delete process.env.INSTANT_PLAY_PUBLIC;
const id = n => String(n).padStart(24, '0'), people = {
  [id(1)]: { email: 'tester@example.test', verified: true }, [id(2)]: { email: 'customer@example.test', verified: true },
  [id(3)]: { email: 'owner@example.test', verified: true }, [id(4)]: { email: 'tester@example.test', verified: false }, [id(5)]: { email: 'elsewhere@example.test', verified: true },
};
const token = (n, scope = 'player') => jwt.sign({ id: id(n), scope }, process.env.JWT_SECRET);
const verifyToken = (req, res, next) => { try { req.user = jwt.verify(String(req.headers.authorization || '').split(' ')[1], process.env.JWT_SECRET); } catch (e) { return res.sendStatus(403); } next(); };
const app = express(); app.use(express.json());
const quiet = console.log, noisy = console.error; console.log = console.error = () => {};
require('./instant-play')({
  app, mongoose, verifyToken, verifyAdminToken: (req, res) => res.status(401).json({ code: 'ADMIN_AUTH_REQUIRED' }),
  requirePlayer: (req, res, next) => req.user.scope === 'player' ? next() : res.status(403).json({ code: 'WRONG_TOKEN_SCOPE' }),
  checkPlayEligibility: () => null, rateLimit: () => (req, res, next) => next(), testers: ['owner@example.test', id(5)],
  User: { findById: x => ({ select: () => ({ lean: async () => people[x] || null }) }) }, Shadow: { find: () => ({ lean: async () => [] }) },
});
app.get('/api/public/other', (req, res) => res.json({ ok: true }));
const server = http.createServer(app).listen(0, '127.0.0.1', async () => {
  const url = `http://127.0.0.1:${server.address().port}`, call = async (method, path, auth) => { const r = await fetch(url + path, { method, headers: auth ? { Authorization: 'Bearer ' + auth } : {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  try {
    const all = [['GET', '/state'], ['GET', '/STATE'], ['GET', '/leaderboard'], ['POST', '/offer'], ['POST', '/challenges'], ['PUT', '/challenges/a/draft'], ['POST', '/challenges/a/lock'], ['POST', '/challenges/a/finish'], ['POST', '/topup'], ['GET', '/adminx'], ['POST', '/posters/x']];
    for (const [m, p] of all) {
      const at = '/api/instant-play' + p; let r = await call(m, at); assert.equal(r.status, 401, p); assert.deepEqual(Object.keys(r.body).sort(), ['code', 'message']);
      r = await call(m, at, token(2)); assert.equal(r.body.code, 'TESTERS_ONLY', p);
      r = await call(m, at, token(4)); assert.equal(r.body.code, 'TESTERS_ONLY', p + ' unverified');
      r = await call(m, at, token(9)); assert.equal(r.body.code, 'TESTERS_ONLY', p + ' unknown');
      r = await call(m, at, token(1, 'affiliate')); assert.equal(r.status, 403); r = await call(m, at, 'forged'); assert.equal(r.status, 403);
    }
    /* A tester and the owner get past the check. There is no database here, so the game then answers with its own error. */
    for (const who of [1, 3, 5]) { const r = await call('GET', '/api/instant-play/state', token(who)); assert.equal(r.status, 500); assert.equal(r.body.code, 'SERVER'); }
    assert.equal((await call('GET', '/api/instant-play/admin/state')).body.code, 'ADMIN_AUTH_REQUIRED');
    assert.equal((await call('GET', '/api/public/other')).status, 200, 'the rest of the site is untouched');
    /* Posters: only with the exact private code. */
    const Poster = mongoose.models.InstantPlayPosters; Poster.findById = () => ({ lean: async () => ({ type: 'image/png', v: 'secretcode', body: Buffer.from('x') }) });
    assert.equal((await call('GET', '/api/instant-play/posters/a')).status, 404); assert.equal((await call('GET', '/api/instant-play/posters/a?v=guess')).status, 404); assert.equal((await call('GET', '/api/instant-play/posters/a?v=secretcode')).status, 200);
    process.env.INSTANT_PLAY_PUBLIC = 'on'; assert.equal((await call('GET', '/api/instant-play/state')).status, 500, 'the launch switch opens it');
    console.log = quiet; console.log('Instant Play private access tests passed.'); process.exit(0);
  } catch (e) { console.error = noisy; console.error(e); process.exit(1); }
});
