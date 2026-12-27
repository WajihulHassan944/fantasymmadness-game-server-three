'use strict';
/* Fight Video Management: what counts as playable, and what may be written. No database and no network. */
const assert = require('node:assert/strict'), http = require('http'), express = require('express'), V = require('./instant-play/videos'), { fromRegistry } = require('./instant-play/registry');
const L = id => 'https://www.youtube.com/watch?v=' + id, A = 'a'.repeat(11), B = 'b'.repeat(11), st = (l, c) => V.status(l, c).status;
/* links */
for (const x of [L(A), `https://youtu.be/${A}?t=9`, `https://m.youtube.com/shorts/${A}`, `https://www.youtube.com/live/${A}`, `https://www.youtube-nocookie.com/embed/${A}`]) assert.equal(V.idOf(x), A, x);
for (const x of ['', 'x', `http://youtu.be/${A}`, `https://youtube.com.evil.io/watch?v=${A}`, 'https://www.trillertv.com/watch/1', 'javascript:alert(1)', L('short')]) assert.equal(V.idOf(x), '', x);
/* the six results */
const ok = (o = {}) => ({ id: A, found: 'ok', handle: 'ufc', ...o });
assert.equal(st('', null), 'missing'); assert.equal(st('https://www.trillertv.com/x'), 'broken'); assert.equal(st(L(A), null), 'unchecked'); assert.equal(st(L(A), ok()), 'ready');
assert.equal(st(L(A), ok({ handle: 'fan' })), 'approval'); assert.equal(st(L(A), ok({ handle: 'fan', allowed: true })), 'ready'); assert.equal(st(L(A), ok({ plays: 'no' })), 'restricted');
assert.equal(st(L(A), ok({ found: 'blocked' })), 'restricted'); assert.equal(st(L(A), ok({ found: 'private', allowed: true })), 'broken'); assert.equal(st(L(B), ok()), 'unchecked', 'a check belongs to one link only');
/* what the game plays */
assert.equal(V.play({ matchVideoUrl: L(A), fightVideo: ok() }), L(A)); assert.equal(V.play({ matchVideoUrl: L(A), fightVideo: ok({ handle: 'fan' }) }), ''); assert.equal(V.play({}), '');
assert.equal(V.play({ matchVideoUrl: 'https://youtu.be/r1EEajnM6JM?t=1251' }), '', 'a fan upload waits for the owner'); assert.equal(V.play({ matchVideoUrl: 'https://youtu.be/yKdi_7cscd0?t=6' }), 'https://youtu.be/qUnUCbOswE8'); assert.equal(V.play({ matchVideoUrl: 'https://youtu.be/gaOTSMB6hLQ?t=64' }), 'https://youtu.be/gaOTSMB6hLQ?t=64');
assert.equal(V.read(A, { status: 429 }), null); assert.equal(V.read(A, { status: 200, url: 'https://www.youtube.com/@UFC' }).handle, 'ufc'); assert.equal(V.read(A, { status: 200, url: 'https://evil.io/@ufc' }).handle, '');
(async () => {
  const id = n => String(n).repeat(24), rows = [{ _id: id(1), matchVideoUrl: L(A), scores: 7 }, { _id: id(2), matchVideoUrl: L(B), scores: 8 }, { _id: id(3), scores: 9 }], wrote = [];
  const q = v => ({ select: () => q(v), lean: async () => JSON.parse(JSON.stringify(v)) }), Shadow = { find: () => q(rows), findById: i => q(rows.find(r => r._id === i) || null), updateOne: async (f, u, o) => { const r = rows.find(r => r._id === f._id && (!('matchVideoUrl' in f) || r.matchVideoUrl === f.matchVideoUrl)); wrote.push({ u, o }); if (r) { Object.assign(r, u.$set); for (const k in u.$unset || {}) delete r[k]; } } };
  let yt = {}, up = true, calls = 0; const ask = async u => { calls++; const v = V.idOf(new URL(u).searchParams.get('url')); if (!up) return { status: 403, json: async () => ({}) }; if (['gaOTSMB6hLQ', 'lGXQFpdtGQY'].includes(v)) return { status: 200, json: async () => ({}) }; const x = yt[v] || [404]; return { status: x[0], json: async () => ({ title: 'T', author_name: x[1], author_url: 'https://www.youtube.com/@' + x[1] }) }; };
  const app = express(); app.use(express.json()); let told = 0;
  const m = require('./fight-videos')({ app, mongoose: { isValidObjectId: x => /^[0-9a-f]{24}$/.test(x) }, verifyAdminToken: (req, res, next) => req.headers.authorization === 'Bearer boss' ? next() : res.status(401).json({ code: 'ADMIN_AUTH_REQUIRED' }), Shadow, ask }); m.onChange(() => told++);
  const s = http.createServer(app); await new Promise(r => s.listen(0, r)); const call = async (method, p = '', body, who = 'boss') => { const r = await fetch(`http://127.0.0.1:${s.address().port}/api/admin/fight-videos${p}`, { method, headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: 'Bearer ' + who } : {}) }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  /* administrators only */
  for (const [a, b] of [['GET', ''], ['POST', '/look'], ['POST', '/check'], ['PUT', '/' + id(1)]]) for (const who of ['', 'player']) assert.equal((await call(a, b, a === 'GET' ? undefined : {}, who)).status, 401); assert.equal(wrote.length, 0);
  assert.deepEqual((await call('GET')).videos.map(v => v.status), ['unchecked', 'unchecked', 'missing']);
  yt = { [A]: [200, 'ufc'], [B]: [200, 'somefan'] }; assert.equal((await call('POST', '/look', { link: L(A) })).status, 'ready'); assert.equal(wrote.length, 0, 'a preview saves nothing');
  /* add, approve, replace, remove */
  let r = await call('PUT', '/' + id(3), { link: L(A), plays: 'yes' }); assert.equal(r.video.status, 'ready'); assert.equal(r.video.playing, L(A)); assert.equal(told, 1); assert.equal(r.video.id, id(3)); assert.equal(r.video.ytId, A);
  r = await call('PUT', '/' + id(2), { link: L(B) }); assert.equal(r.video.status, 'approval'); assert.equal(r.video.playing, ''); r = await call('PUT', '/' + id(2), { link: L(B), allowed: true }); assert.equal(r.video.status, 'ready');
  r = await call('PUT', '/' + id(2), { link: L(A) }); assert.equal(r.video.approved, false, 'approval does not carry over to another video');
  r = await call('PUT', '/' + id(3), { link: '' }); assert.equal(r.video.status, 'missing'); assert.ok(!('fightVideo' in rows[2]));
  /* refused, and nothing written */
  const before = JSON.stringify(rows), n = wrote.length; yt.ccccccccccc = [401];
  for (const x of ['https://www.trillertv.com/x', L('d'.repeat(11)), L('ccccccccccc'), 'javascript:alert(1)']) assert.equal((await call('PUT', '/' + id(1), { link: x })).status, 400, x);
  assert.equal((await call('PUT', '/' + id(9), { link: L(A) })).status, 404); assert.equal((await call('PUT', '/nope', { link: L(A) })).status, 404); assert.equal((await call('PUT', '/' + id(1), { link: { $ne: 1 } })).status, 400); assert.equal(wrote.length, n); assert.equal(JSON.stringify(rows), before);
  /* checks: a removed video leaves the game, and one refused in a real browser does too */
  r = await call('POST', '/check', { items: [{ id: id(1), ytId: A, plays: 'no' }] }); assert.equal(r.videos[0].status, 'restricted'); r = await call('POST', '/check', { items: [{ id: id(1), ytId: A, plays: 'yes' }] }); assert.equal(r.videos[0].status, 'ready'); assert.deepEqual(wrote.at(-1).o, { timestamps: false });
  yt[A] = [404]; r = await call('POST', '/check', { items: [{ id: id(1), ytId: A }] }); assert.equal(r.videos[0].status, 'broken');
  /* only the two video fields are ever written, and scores are untouched */
  for (const w of wrote) assert.ok(Object.keys({ ...w.u.$set, ...w.u.$unset }).every(k => ['matchVideoUrl', 'fightVideo'].includes(k))); assert.deepEqual(rows.map(x => x.scores), [7, 8, 9]);
  s.close();
  /* YouTube turning this server away must not switch anything off; the browser's answer is used instead */
  const app2 = express(); app2.use(express.json()); up = false; rows[0].fightVideo = { id: A, found: 'ok', handle: 'ufc', at: 1 }; const m2 = require('./fight-videos')({ app: app2, mongoose: { isValidObjectId: () => true }, verifyAdminToken: (q, r, n) => n(), Shadow, ask }), k = wrote.length;
  assert.equal(await m2.auto(rows), 0); assert.equal(wrote.length, k); assert.equal(V.status(rows[0].matchVideoUrl, rows[0].fightVideo).status, 'ready');
  const s2 = http.createServer(app2); await new Promise(r => s2.listen(0, r)); const put = async b => { const r = await fetch(`http://127.0.0.1:${s2.address().port}/api/admin/fight-videos/${id(3)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; };
  assert.equal((await put({ link: L(B) })).status, 503); assert.equal((await put({ link: L(B), seen: { status: 200, title: 'T', channel: 'BKFC', url: 'https://www.youtube.com/@BKFC' } })).video.status, 'ready'); s2.close();
  /* links typed on the older screens are checked by themselves */
  up = true; yt = { [A]: [200, 'toprank'] }; rows[1].matchVideoUrl = L(A); delete rows[1].fightVideo; const m3 = require('./fight-videos')({ app: express(), mongoose: {}, verifyAdminToken: (q, r, n) => n(), Shadow, ask }); assert.ok(await m3.auto(rows) >= 1); assert.equal(V.play(rows[1]), L(A)); calls = 0; await m3.auto(rows.slice(1, 2)); assert.equal(calls, 0, 'not checked again until it is due');
  console.log('Fight video tests passed.');
})().catch(e => { console.error(e); process.exit(1); });
