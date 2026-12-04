'use strict';
// HTTP surface of the 14-engine outreach system inside the production Growth service.
// Needs express/jsonwebtoken (installed in CI).
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { createProductionPreparationApp } = require('./growth-production-preparation-http');
const { PROJECT, resolvePreparationConfig } = require('./growth-production-preparation-config');
const { signProductionSession } = require('./growth-production-session');
const { createOutreachSystem, resolveOutreachConfig } = require('./growth-outreach-system');
const { createSuppression } = require('./growth-suppression');
const { memDb } = require('./growth-outreach-memdb.test.helper');

const OWNER = 'a'.repeat(24);
function env() {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  return { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40), GROWTH_PREPARATION_VERIFIED_SHA: 'a'.repeat(40), VERCEL_PROJECT_ID: PROJECT, VERCEL_DEPLOYMENT_ID: 'dpl_new', GROWTH_PREPARATION_MODE: 'production_preparation', GROWTH_PREPARATION_APPROVED: 'true',
    GROWTH_PREPARATION_MONGODB_URI: 'mongodb+srv://u:p' + '@' + 'production.example.invalid/fmgrowthproduction', GROWTH_PREPARATION_ATLAS_HOST: 'production.example.invalid', GROWTH_PREPARATION_OWNER_IDS: OWNER,
    GROWTH_OUTBOUND_ENABLED: 'false', GROWTH_SOCIAL_PUBLISHING_APPROVED: 'false', GROWTH_AUTOMATION_LIVE_APPROVED: 'false', GROWTH_AUTOMATIC_APPROVAL_ENABLED: 'false', GROWTH_PAYMENT_MUTATIONS_ENABLED: 'false', GROWTH_DELIVERY_PROVIDER: 'none', GROWTH_SOCIAL_PROVIDER: 'none',
    JWT_SECRET_ADMIN: crypto.randomBytes(40).toString('hex'), GROWTH_UNSUBSCRIBE_SECRET: crypto.randomBytes(40).toString('hex'), CRON_SECRET: crypto.randomBytes(40).toString('hex'), GROWTH_OUTREACH_INGEST_SECRET: crypto.randomBytes(40).toString('hex'),
    GROWTH_SSO_SITE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }), GROWTH_SSO_SITE_ORIGINS: 'https://fantasymmadness.com,https://www.fantasymmadness.com' };
}

test('outreach routes: cron, owner approval, opt-out ingest, unsubscribe and auth', { timeout: 20000 }, async () => {
  const e = env();
  const resolved = resolvePreparationConfig(e);
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const db = memDb();
  const suppression = createSuppression(db.collection('growth_suppressions'), { secret: e.GROWTH_UNSUBSCRIBE_SECRET, testMode: true });
  const sent = [];
  const pages = { 'https://acmewatches.com/': '<a href="mailto:sponsorship@acmewatches.com">Sponsorship</a>' };
  const fetchImpl = async (url) => url.startsWith('https://cloudflare-dns.com/') ? { ok: true, json: async () => ({ Answer: [{ type: 15 }] }) } : pages[url] ? { ok: true, headers: { get: () => 'text/html' }, text: async () => pages[url] } : { ok: false, status: 404, headers: { get: () => 'text/html' } };
  const oc = resolveOutreachConfig({ GROWTH_OUTREACH_SENDING_ENABLED: 'true', GROWTH_OUTREACH_POSTAL_ADDRESS: '123 Example Street, Reno, NV 89501, USA' });
  const outreach = createOutreachSystem({ db, suppression, config: oc.config, owners: [OWNER], fetchImpl, search: null, seeds: [{ engine: 13, name: 'Acme Watches', domain: 'acmewatches.com' }], mailer: { send: async (d) => { sent.push(d); return { ok: true, receipt: { id: 'r1' } }; } } });
  await outreach.init();
  const context = async () => ({ outreach, distribution: null, status: async () => ({ scheduler: {} }), unsubscribe: (t) => suppression.unsubscribe(t), sessionCollections: { nonces: db.collection('n'), revocations: { find: () => ({ toArray: async () => [] }) }, audit: db.collection('a') } });
  const app = createProductionPreparationApp({ env: e, context }), server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/growth';
  const session = signProductionSession(e.JWT_SECRET_ADMIN, { adminId: OWNER, sid: 'sid-1', iatMs: Date.now(), ttl: '1h' }, resolved.config.sessionAudience);
  const other = signProductionSession(e.JWT_SECRET_ADMIN, { adminId: 'b'.repeat(24), sid: 'sid-2', iatMs: Date.now(), ttl: '1h' }, resolved.config.sessionAudience);
  const call = (method, path, { token, body, auth } = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(auth ? { Authorization: auth } : {}) }, body: body ? JSON.stringify(body) : undefined });
  try {
    assert.equal((await call('GET', '/admin/outreach')).status, 401, 'anonymous denied');
    assert.equal((await call('GET', '/admin/outreach', { token: other })).status, 401, 'non-owner denied');
    assert.equal((await call('GET', '/internal/outreach')).status, 401, 'cron needs secret');
    const tick = await (await call('GET', '/internal/outreach', { auth: 'Bearer ' + e.CRON_SECRET })).json();
    assert.equal(tick.ok, true);
    assert.equal(Object.keys(tick.run.engines).length, 14);
    assert.equal(tick.run.delivery.sent, 0, 'no send before approval');
    const status = await (await call('GET', '/admin/outreach', { token: session })).json();
    assert.equal(status.engines.length, 14);
    const { batches } = await (await call('GET', '/admin/outreach/batches', { token: session })).json();
    assert.equal(batches.length, 1);
    const detail = await (await call('GET', '/admin/outreach/batches/' + batches[0].id, { token: session })).json();
    assert.equal(detail.emails[0].address, 'sponsorship@acmewatches.com');
    assert.equal((await call('POST', '/admin/outreach/batches/' + batches[0].id + '/approve', { token: session, body: { confirmation: 'nope' } })).status, 409);
    const ok = await (await call('POST', '/admin/outreach/batches/' + batches[0].id + '/approve', { token: session, body: { confirmation: 'SEND THIS BATCH' } })).json();
    assert.equal(ok.approved, 1);
    const run = await (await call('GET', '/internal/outreach', { auth: 'Bearer ' + e.CRON_SECRET })).json();
    assert.equal(run.run.delivery.sent, 1);
    assert.equal(sent.length, 1);
    // one-click unsubscribe link from the sent email records the opt-out for outreach as well
    const token = new URL(sent[0].listUnsubscribe).searchParams.get('token');
    const un = await fetch(base + '/production-unsubscribe?token=' + encodeURIComponent(token), { method: 'POST' });
    assert.equal(un.status, 200);
    assert.equal(await suppression.isSuppressed('sponsorship@acmewatches.com'), true);
    const responses = await (await call('GET', '/admin/outreach/responses', { token: session })).json();
    assert.equal(responses.responses[0].type, 'opt_out');
    // mailbox forwarder ingest requires its own secret
    assert.equal((await call('POST', '/outreach/responses', { body: { address: 'x@y.com', type: 'bounce' } })).status, 401);
    const ing = await call('POST', '/outreach/responses', { auth: 'Bearer ' + e.GROWTH_OUTREACH_INGEST_SECRET, body: { address: 'press@acmewatches.com', type: 'bounce', messageId: 'm-1' } });
    assert.equal(ing.status, 200);
    assert.equal(await suppression.isSuppressed('press@acmewatches.com'), true);
    // pause control
    const paused = await (await call('POST', '/admin/outreach/pause', { token: session, body: { paused: true } })).json();
    assert.equal(paused.paused, true);
    // existing production routes are untouched
    assert.equal((await call('GET', '/admin/session', { token: session })).status, 200);
  } finally { server.close(); }
});
