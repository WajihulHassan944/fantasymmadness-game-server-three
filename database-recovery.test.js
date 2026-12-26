const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const R = require('./database-recovery');

const quiet = { log() {}, error() {} };
const named = (name, extra) => Object.assign(new Error('x'), { name }, extra);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function site(app, work) {
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  try { await work(base); } finally { server.closeAllConnections(); server.close(); }
}
// A pretend database: up or down, counting how often it is asked.
function pretend({ up = false, slow = 5 } = {}) {
  const f = { up, slow, connects: 0, pings: 0, silent: false };
  const connection = { readyState: 0, db: null, asPromise: async () => { while (connection.readyState === 2) await pause(2); if (connection.readyState !== 1) throw named('MongooseServerSelectionError'); } };
  const ping = async () => { f.pings += 1; if (f.silent) return new Promise(() => {}); await pause(f.slow); if (!f.up) { connection.readyState = 0; throw named('MongoServerSelectionError'); } connection.readyState = 1; return { ok: 1 }; };
  f.connection = connection;
  f.connect = async (uri, options) => { f.options = options; if (connection.readyState === 2) return f; f.connects += 1; connection.readyState = 2; await pause(f.slow); if (!f.up) { connection.readyState = 0; throw Object.assign(named('MongooseServerSelectionError'), { message: uri }); } connection.readyState = 1; connection.db = { admin: () => ({ command: ping }) }; return f; };
  return f;
}
const make = (f, extra) => R.createDatabase(f, 'mongodb://user:secret@host', { keep: 1 }, { log: quiet, retryPauseMs: 5, maxWaitMs: 400, ...extra });

test('many visitors share one attempt, each handler runs once, and no timer retries in the background', async () => {
  const f = pretend({ slow: 60 }); const d = make(f); const app = express(); let runs = 0;
  app.use(d.gate()); app.post('/enter', (_q, r) => { runs += 1; r.json({}); });
  await d.open(); assert.equal(f.connects, 1); await pause(150); assert.equal(f.connects, 1);
  await site(app, async (base) => {
    f.up = true;
    const all = await Promise.all(Array.from({ length: 20 }, () => fetch(`${base}/enter`, { method: 'POST' })));
    assert.ok(all.every((r) => r.status === 200)); assert.equal(runs, 20); assert.equal(f.connects, 2);
  });
  assert.equal(f.options.keep, 1); assert.equal(f.options.serverSelectionTimeoutMS, 15000);
});

test('a visitor arriving while the first connection is still being made really waits for it', async () => {
  const f = pretend({ up: true, slow: 80 }); f.connect('x'); const d = make(f);
  assert.equal(await d.open(), true); assert.equal(f.connection.readyState, 1); assert.equal(f.connects, 1);
});

test('the wait is limited, and a request that was refused never runs later', async () => {
  const f = pretend(); const d = make(f); const app = express(); let runs = 0;
  app.use(d.gate({ skip: ['/static'] })); app.all('*', (_q, r) => { runs += 1; r.json({}); });
  await site(app, async (base) => {
    const t = Date.now(); const r = await fetch(`${base}/pay`, { method: 'POST' });
    assert.equal(r.status, 503); assert.equal(r.headers.get('retry-after'), '10'); assert.ok(Date.now() - t < 900);
    f.up = true; await d.open(); await pause(50); assert.equal(runs, 0);
    f.up = false; f.connection.readyState = 0; assert.equal((await fetch(`${base}/static`)).status, 200);
  });
});

test('a connection that slept is checked first, and a silent check cannot block for ever', async () => {
  const f = pretend({ up: true }); const d = make(f, { checkAfterMs: 40, checkLimitMs: 30 });
  await d.open(); assert.ok(d.isReady()); await pause(60); assert.ok(!d.isReady());
  f.silent = true; const t = Date.now(); assert.equal(await d.open(), false); assert.ok(Date.now() - t < 300);
  f.silent = false; assert.equal(await d.open(), true); assert.ok(d.isReady()); assert.equal(f.connects, 1);
});

test('unanswered checks cannot pile up, and a late answer still counts', async () => {
  const f = pretend({ up: true }); const d = make(f, { checkAfterMs: 20, checkLimitMs: 10 }); await d.open(); await pause(30);
  const answers = []; f.connection.db = { admin: () => ({ command: () => new Promise((r) => { answers.push(r); }) }) };
  for (let i = 0; i < 12; i += 1) assert.equal(await d.open(), false);
  assert.equal(answers.length, 3); answers[0]({ ok: 1 }); await pause(5); assert.ok(d.isReady());
});

test('the incident monitor keeps recording, but failed requests cannot pile up as waiting writes', async () => {
  const { passiveIncidentMonitor } = require('./passive-incident-monitor'); const Incident = mongoose.models.AdminIncident; const real = Incident.findOneAndUpdate;
  const open = []; Incident.findOneAndUpdate = () => new Promise((r) => { open.push(r); });
  const app = express(); app.use(passiveIncidentMonitor); app.get('/api/x/:n', (_q, r) => r.status(503).json({}));
  try {
    await site(app, async (base) => {
      const hit = async (n) => { await Promise.all(Array.from({ length: n }, (_, i) => fetch(`${base}/api/x/${i}`))); await pause(20); };
      await hit(1); assert.equal(open.length, 1); await hit(60); assert.equal(open.length, 20);
      open.splice(0).forEach((r) => r()); await pause(5); await hit(3); assert.equal(open.length, 3);
    });
  } finally { Incident.findOneAndUpdate = real; }
});

test('a visitor who leaves while waiting is not acted on later', async () => {
  const f = pretend(); const d = make(f, { maxWaitMs: 2000 }); const app = express(); let runs = 0;
  app.use(express.json(), d.gate()); app.post('/pay', (_q, r) => { runs += 1; r.json({}); });
  await site(app, async (base) => {
    await fetch(`${base}/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}', signal: AbortSignal.timeout(80) }).catch(() => {});
    await pause(60); f.up = true; await pause(150); assert.equal(runs, 0);
  });
});

test('log lines never contain the database address', async () => {
  const lines = []; const keep = (x) => lines.push(x); const f = pretend();
  const d = make(f, { log: { log: keep, error: keep } }); await d.open(); f.up = true; await d.open();
  assert.equal(lines.length, 2); assert.ok(!lines.join().includes('secret'));
});

test('only connection failures are recognised', () => {
  for (const n of ['MongoNetworkError', 'MongoServerSelectionError', 'MongooseServerSelectionError', 'MongoPoolClearedError']) assert.ok(R.isConnectionError(named(n)), n);
  assert.ok(R.isConnectionError(named('MongoServerError', { code: 10107 })));
  assert.ok(R.isConnectionError(named('Error', { cause: named('MongoNetworkError') })));
  assert.ok(R.isConnectionError(new mongoose.Error('Operation `users.findOne()` buffering timed out after 10000ms')));
  for (const e of [new TypeError('bug'), named('MongoServerError', { code: 11000 }), named('ValidationError'), null, undefined, 'text']) assert.ok(!R.isConnectionError(e));
});

test('a failing handler answers its own request once', async () => {
  const app = express(); let runs = 0; const loud = console.error; const logged = []; console.error = (...a) => logged.push(a);
  app.get('/down', R.asyncRoute(async () => { runs += 1; throw named('MongoNetworkError'); }));
  app.get('/bug', R.asyncRoute(async () => { runs += 1; throw new TypeError('bug'); }));
  app.get('/sent', R.asyncRoute(async (_q, res) => { res.json({ paid: true }); throw new TypeError('after the answer'); }));
  try {
    await site(app, async (base) => {
      assert.equal((await fetch(`${base}/down`)).status, 503);
      const bug = await fetch(`${base}/bug`); assert.equal(bug.status, 500); assert.ok(!(await bug.text()).includes('bug'));
      assert.deepEqual(await (await fetch(`${base}/sent`)).json(), { paid: true }); assert.equal(runs, 2);
    });
    await R.watched('job', async () => { throw new Error('x'); })();
    assert.equal(logged.length, 4);
  } finally { console.error = loud; }
});

test('an unexpected error is logged and restarts the server, but a running checkout finishes first', async () => {
  const target = new EventEmitter(); const exits = []; target.exit = (c) => exits.push(c); const lines = [];
  const app = express(); app.use(R.handleUnexpected({ target, log: { error: (...a) => lines.push(a) } }));
  app.get('/checkout', async (_q, r) => { await pause(120); r.json({ paid: true }); });
  await site(app, async (base) => {
    target.emit('unhandledRejection', named('MongoNetworkError')); assert.equal(exits.length, 0);
    const p = fetch(`${base}/checkout`); await pause(40); target.emit('unhandledRejection', new TypeError('bug'));
    assert.equal(exits.length, 0); assert.equal((await fetch(`${base}/checkout`)).status, 503);
    assert.deepEqual(await (await p).json(), { paid: true }); await pause(20); assert.deepEqual(exits, [1]); assert.equal(lines.length, 2);
  });
});

test('Express is untouched, and server.js is wired correctly', () => {
  const own = fs.readFileSync(require.resolve('./database-recovery'), 'utf8'), s = fs.readFileSync(require.resolve('./server.js'), 'utf8');
  assert.ok(!/require\(|prototype|setInterval/.test(own));
  assert.ok(!/mongoose\.connect\(/.test(s)); assert.match(s, /databaseRecovery\.createDatabase\(mongoose, MONGODB_URI/);
  const gate = s.indexOf('app.use(database.gate('); assert.ok(s.indexOf('app.use(cors(') < gate && gate < s.indexOf("app.get('/api"));
});
