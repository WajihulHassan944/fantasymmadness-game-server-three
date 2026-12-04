'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOutreachSystem, resolveOutreachConfig } = require('./growth-outreach-system');
const { ENGINES, SPONSORSHIP_PACKAGES, SPONSOR_INDUSTRIES, ordered, discoveryQuery } = require('./growth-outreach-engines');
const { extractEmails, contactProblems, rankContacts, createContactFinder } = require('./growth-outreach-contacts');
const { renderOutreachEmail } = require('./growth-outreach-templates');
const { SEEDS } = require('./growth-outreach-seeds');
const { createSuppression } = require('./growth-suppression');

const { memDb } = require('./growth-outreach-memdb.test.helper');

// ---------- fixtures ----------
const OWNER = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ADDRESS = '123 Example Street, Reno, NV 89501, USA';
function setup({ env = {}, pages = {}, mailer, seeds, search = null, clock } = {}) {
  const db = memDb();
  const suppression = createSuppression(db.collection('growth_suppressions'), { secret: 'x'.repeat(40), testMode: true });
  const resolved = resolveOutreachConfig({ GROWTH_OUTREACH_POSTAL_ADDRESS: ADDRESS, GROWTH_OUTREACH_SENDING_ENABLED: 'true', ...env });
  const fetchImpl = async (url) => {
    if (url.startsWith('https://cloudflare-dns.com/')) return { ok: true, json: async () => ({ Answer: [{ type: 15 }] }) };
    const body = pages[url];
    if (body === undefined) return { ok: false, status: 404, headers: { get: () => 'text/html' }, text: async () => '' };
    return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => body };
  };
  const sent = [];
  const sys = createOutreachSystem({ db, suppression, config: resolved.config, secrets: resolved.secrets, owners: [OWNER], fetchImpl, search, seeds: seeds || [], clock: clock || (() => new Date('2026-12-04T15:00:00Z')),
    mailer: mailer === undefined ? { readiness: async () => ({ ready: true }), send: async (d, { canSend }) => { if (!(await canSend())) return { ok: false, reason: 'stopped' }; sent.push(d); return { ok: true, receipt: { messageId: `m-${sent.length}` } }; } } : mailer });
  return { db, sys, sent, suppression };
}

// ---------- catalog ----------
test('14 independent engines, 13 and 14 prioritized, Engine 13 covers the required industries', () => {
  assert.equal(ENGINES.length, 14);
  assert.deepEqual(ENGINES.map((e) => e.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  assert.deepEqual(ordered().slice(0, 2).map((e) => e.id).sort(), [13, 14]);
  for (const i of ['footwear', 'luxury fashion', 'watches', 'automotive', 'aviation', 'banking', 'insurance', 'technology', 'telecommunications', 'beverages', 'hospitality', 'retail']) assert(SPONSOR_INDUSTRIES.includes(i), i);
  assert.deepEqual(SPONSORSHIP_PACKAGES.map((p) => p.price), ['$500', '$1,000', '$2,500', '$5,000', '$10,000+', 'Custom']);
  assert.match(discoveryQuery(ENGINES[12], 0), /footwear/);
  assert(SEEDS.every((s) => !s.domain.includes('@') && ENGINES.some((e) => e.id === s.engine)));
  assert(new Set(SEEDS.map((s) => `${s.engine}:${s.domain}`)).size === SEEDS.length, 'no duplicate seeds');
});

// ---------- contacts ----------
test('only addresses published on the organization domain are usable; no-reply and freemail rejected', () => {
  const html = '<a href="mailto:Partnerships@Acme.com">x</a> sponsorship&#64;acme.com noreply@acme.com someone@gmail.com logo@2x.png sales@other.com';
  const found = extractEmails(html);
  assert(found.includes('partnerships@acme.com') && found.includes('sponsorship@acme.com'));
  assert.deepEqual(contactProblems('noreply@acme.com', { siteDomain: 'acme.com' }), ['unmonitored_mailbox']);
  assert.deepEqual(contactProblems('sales@other.com', { siteDomain: 'acme.com' }), ['not_on_organization_domain']);
  assert.deepEqual(contactProblems('someone@gmail.com', { siteDomain: 'acme.com' }), ['freemail_not_allowed_for_engine']);
  assert.deepEqual(contactProblems('someone@gmail.com', { siteDomain: 'acme.com', allowFreemail: true }), []);
  assert.deepEqual(contactProblems('press@uk.acme.co.uk', { siteDomain: 'acme.co.uk' }), []);
  assert.deepEqual(rankContacts(['info@acme.com', 'sponsorship@acme.com', 'press@acme.com'], ['sponsorship', 'press', 'info']), ['sponsorship@acme.com', 'press@acme.com', 'info@acme.com']);
});

test('contact finder respects robots.txt and records evidence', async () => {
  const pages = { 'https://acme.com/robots.txt': 'User-agent: *\nDisallow: /contact', 'https://acme.com/': '<p>hello</p>', 'https://acme.com/contact': 'partnerships@acme.com', 'https://acme.com/partnerships': '<a href="mailto:partnerships@acme.com">' };
  const fetchImpl = async (url) => url.startsWith('https://cloudflare-dns.com/') ? { ok: true, json: async () => ({ Answer: [{ type: 15 }] }) } : pages[url] !== undefined ? { ok: true, headers: { get: () => 'text/html' }, text: async () => pages[url] } : { ok: false, headers: { get: () => 'text/html' } };
  const r = await createContactFinder({ fetchImpl }).find({ name: 'Acme', domain: 'acme.com' }, { roles: ['partnerships'] });
  assert.equal(r.contact.address, 'partnerships@acme.com');
  assert.equal(r.contact.page, 'https://acme.com/partnerships');
  assert(!r.pagesChecked.some((p) => p.path === '/contact'), 'disallowed path not fetched');
  assert.equal(r.contact.mxVerified, true);
});

// ---------- templates ----------
test('every engine email has the business identity, postal address, unsubscribe link and no reach claims', () => {
  for (const e of ENGINES) {
    const m = renderOutreachEmail({ engineId: e.id, orgName: 'Acme', unsubscribeUrl: 'https://u.example/x?token=t', postalAddress: ADDRESS });
    assert(m.text.includes('https://www.fantasymmadness.com') && m.text.includes('/founder') && m.text.includes(ADDRESS) && m.text.includes('https://u.example/x?token=t'), e.slug);
    assert(!/\b\d[\d,]*\s*(fans|users|followers|impressions|views)\b/i.test(m.text), `${e.slug} makes no audience claims`);
    assert(!/[\r\n]/.test(m.subject));
  }
  const e13 = renderOutreachEmail({ engineId: 13, orgName: 'Acme', unsubscribeUrl: 'https://u.example/x', postalAddress: ADDRESS }).text;
  for (const p of ['$500', '$1,000', '$2,500', '$5,000', '$10,000+', 'Quarterly and annual']) assert(e13.includes(p), p);
  const e14 = renderOutreachEmail({ engineId: 14, orgName: 'Acme', unsubscribeUrl: 'https://u.example/x', postalAddress: ADDRESS }).text;
  assert(/nonexclusive/i.test(e14) && /no upfront fees/i.test(e14) && /commission/i.test(e14));
  assert.throws(() => renderOutreachEmail({ engineId: 13, orgName: 'A', unsubscribeUrl: 'https://u.example/x', postalAddress: '' }), /postal_address_required/);
});

// ---------- end-to-end pipeline ----------
const site = (d, addr) => ({ [`https://${d}/`]: `<a href="mailto:${addr}">Partnerships</a>` });
test('discovery -> verified contact -> batch awaiting approval -> approved -> sent, with dedup and opt-out', async () => {
  const seeds = [
    { engine: 13, industry: 'watches', name: 'Acme Watches', domain: 'acmewatches.com' },
    { engine: 13, industry: 'beverages', name: 'Fizz Co', domain: 'fizz.com' },
    { engine: 14, industry: 'agency', name: 'Deal Agency', domain: 'dealagency.com' },
    { engine: 6, industry: 'equipment', name: 'Acme Watches Gear', domain: 'shop.acmewatches.com' }, // same org domain as engine 13 prospect
    { engine: 13, industry: 'retail', name: 'German Shop', domain: 'shop.de' },
    { engine: 13, industry: 'retail', name: 'No Contact Inc', domain: 'nocontact.com' },
  ];
  const pages = { ...site('acmewatches.com', 'sponsorship@acmewatches.com'), ...site('fizz.com', 'partners@fizz.com'), ...site('dealagency.com', 'hello@dealagency.com'), ...site('shop.acmewatches.com', 'sponsorship@acmewatches.com'), ...site('shop.de', 'info@shop.de'), 'https://nocontact.com/': '<p>no email here</p>' };
  const { sys, sent, db } = setup({ pages, seeds });
  await sys.init();
  const run = await sys.tick();
  assert.equal(Object.keys(run.engines).length, 14, 'all 14 engines ran');
  assert(Object.values(run.engines).every((r) => !r.error), JSON.stringify(run.engines));
  assert.equal(run.delivery.sent, 0, 'nothing sent before approval');

  const prospects = db.collection('outreach_prospects').docs;
  assert.equal(prospects.find((p) => p.domain === 'nocontact.com').status, 'no_contact');
  { const g = prospects.find((p) => p.domain === 'shop.acmewatches.com'); assert(['duplicate', 'skipped'].includes(g.status), 'lower-priority duplicate not queued: ' + JSON.stringify({ s: g.status, r: g.reason, c: g.contact && g.contact.address, d: g.orgDomain })); }
  assert.equal(prospects.find((p) => p.domain === 'acmewatches.com').status, 'queued', 'Engine 13 gets the shared contact');

  const batches = await sys.listBatches();
  const b13 = batches.find((b) => b.engine === 'corporate-sponsors');
  assert.equal(b13.status, 'pending_approval');
  assert.equal(b13.size, 2, 'restricted .de address excluded, no-contact excluded');
  assert.equal(prospects.find((p) => p.domain === 'shop.de').reason, 'restricted_country_requires_consent');

  assert.equal((await sys.approveBatch(b13.id, 'not-owner', 'SEND THIS BATCH')).ok, false);
  assert.equal((await sys.approveBatch(b13.id, OWNER, 'yes')).ok, false);
  assert.equal((await sys.approveBatch(b13.id, OWNER, 'SEND THIS BATCH')).approved, 2);

  // opt-out arrives for one address after approval: it must not be sent
  await sys.recordResponse({ address: 'partners@fizz.com', type: 'opt_out' }, OWNER);
  const d = await sys.dispatch();
  assert.equal(d.sent, 1);
  assert.equal(sent[0].recipient, 'sponsorship@acmewatches.com');
  assert(sent[0].text.includes(sent[0].listUnsubscribe) && sent[0].text.includes(ADDRESS));
  assert.equal((await db.collection('outreach_queue').findOne({ address: 'partners@fizz.com' })).status, 'cancelled');

  // re-running never re-sends or re-queues the same address
  await sys.tick(); await sys.dispatch();
  assert.equal(sent.filter((m) => m.recipient === 'sponsorship@acmewatches.com').length, 1);
  assert.equal(await db.collection('outreach_queue').countDocuments({ address: 'sponsorship@acmewatches.com' }), 1);

  const s = await sys.status();
  assert.equal(s.engines[0].slug === 'sponsorship-agencies' || s.engines[0].slug === 'corporate-sponsors', true);
  assert.equal(s.sentToday, 1);
});

test('sending is off unless enabled; emergency stop and pause block sends; daily cap enforced', async () => {
  const seeds = Array.from({ length: 5 }, (_, i) => ({ engine: 13, name: `Brand ${i}`, domain: `brand${i}.com` }));
  const pages = Object.assign({}, ...seeds.map((s) => site(s.domain, `sponsorship@${s.domain}`)));
  // disabled
  let t = setup({ pages, seeds, env: { GROWTH_OUTREACH_SENDING_ENABLED: 'false' } });
  await t.sys.init(); await t.sys.tick();
  const [b] = await t.sys.listBatches(); await t.sys.approveBatch(b.id, OWNER, 'SEND THIS BATCH');
  assert.equal((await t.sys.dispatch()).reason, 'sending_not_enabled'); assert.equal(t.sent.length, 0);
  // missing postal address disables sending
  assert.equal(resolveOutreachConfig({ GROWTH_OUTREACH_SENDING_ENABLED: 'true' }).config.sendingEnabled, false);
  // enabled with a daily cap of 2 and a pause
  t = setup({ pages, seeds, env: { GROWTH_OUTREACH_DAILY_CAP: '2', GROWTH_OUTREACH_VERIFY_PER_RUN: '10' } });
  await t.sys.init(); await t.sys.tick();
  const [b2] = await t.sys.listBatches(); await t.sys.approveBatch(b2.id, OWNER, 'SEND THIS BATCH');
  await t.sys.setPaused(true, OWNER);
  assert.equal((await t.sys.dispatch()).reason, 'outreach_paused');
  await t.sys.setPaused(false, OWNER);
  assert.equal((await t.sys.dispatch()).sent, 2);
  assert.equal((await t.sys.dispatch()).reason, 'daily_cap_reached');
  assert.equal(t.sent.length, 2);
});

test('emergency stop from the existing Growth Engine blocks sending', async () => {
  const db = memDb();
  const suppression = createSuppression(db.collection('s'), { secret: 'y'.repeat(40), testMode: true });
  const { config } = resolveOutreachConfig({ GROWTH_OUTREACH_POSTAL_ADDRESS: ADDRESS, GROWTH_OUTREACH_SENDING_ENABLED: 'true' });
  const sys = createOutreachSystem({ db, suppression, config, owners: [OWNER], seeds: [], search: null, emergencyStopped: async () => true, mailer: { send: async () => { throw Error('must not send'); } } });
  await sys.init();
  assert.equal((await sys.dispatch()).reason, 'emergency_stop');
});

test('auto-approval per engine requires explicit owner confirmation', async () => {
  const seeds = [{ engine: 14, name: 'Agency', domain: 'agency.com' }];
  const t = setup({ pages: site('agency.com', 'partnerships@agency.com'), seeds });
  await t.sys.init();
  assert.equal((await t.sys.setAutoApprove('sponsorship-agencies', true, OWNER, 'ok')).ok, false);
  assert.equal((await t.sys.setAutoApprove('sponsorship-agencies', true, OWNER, 'AUTO-SEND SPONSORSHIP-AGENCIES')).ok, true);
  const run = await t.sys.tick();
  assert.equal(run.engines['sponsorship-agencies'].batch.status, 'approved');
  assert.equal(run.delivery.sent, 1);
});

test('uncertain provider outcome is never retried; retryable errors back off; one follow-up after silence, none after reply', async () => {
  let mode = 'uncertain';
  const sent = [];
  const mailer = { send: async (d) => { if (mode === 'uncertain') return { ok: false, uncertain: true, reason: 'timeout' }; sent.push(d); return { ok: true, receipt: { id: sent.length } }; } };
  const seeds = [{ engine: 13, name: 'A', domain: 'a.com' }, { engine: 13, name: 'B', domain: 'b.com' }];
  let now = new Date('2026-12-04T15:00:00Z');
  const t = setup({ pages: { ...site('a.com', 'sponsorship@a.com'), ...site('b.com', 'sponsorship@b.com') }, seeds, mailer, clock: () => now, env: { GROWTH_OUTREACH_PER_RUN: '1' } });
  await t.sys.init(); await t.sys.tick();
  const [b] = await t.sys.listBatches(); await t.sys.approveBatch(b.id, OWNER, 'SEND THIS BATCH');
  assert.equal((await t.sys.dispatch()).needsCheck, 1);
  mode = 'ok';
  await t.sys.dispatch(); await t.sys.dispatch();
  assert.equal(sent.length, 1, 'the uncertain one is not retried');
  const q = t.db.collection('outreach_queue').docs;
  assert.equal(q.filter((x) => x.status === 'needs_check').length, 1);
  // reply from nobody for 6 days -> one follow-up
  now = new Date('2026-12-10T16:00:00Z');
  assert.equal((await t.sys.scheduleFollowups()).created, 1);
  assert.equal((await t.sys.scheduleFollowups()).created, 0, 'only one follow-up');
  const follow = q.find((x) => x.touch === 2);
  assert.match(follow.subject, /^Re: /);
  // a reply arrives before the follow-up is sent -> follow-up cancelled
  await t.sys.recordResponse({ address: follow.address, type: 'reply', note: 'interested, call me' }, OWNER);
  await t.sys.dispatch();
  assert.equal(sent.length, 1);
  assert.equal(q.find((x) => x.touch === 2).status, 'cancelled');
  assert.equal(t.db.collection('outreach_prospects').docs.find((p) => p.contact?.address === follow.address).status, 'responded');
});

test('mail relay claim only succeeds for the exact in-flight outreach send', async () => {
  let claimSeen = null; let sysRef;
  const mailer = { send: async (d, { deliveryClaim }) => { claimSeen = deliveryClaim; const c1 = await sysRef.claimMailAttempt(d.id, deliveryClaim); const c2 = await sysRef.claimMailAttempt(d.id, deliveryClaim); return c1.ok && !c2.ok ? { ok: true } : { ok: false, reason: 'claim' }; } };
  const t = setup({ pages: site('a.com', 'sponsorship@a.com'), seeds: [{ engine: 13, name: 'A', domain: 'a.com' }], mailer });
  sysRef = t.sys; await t.sys.init(); await t.sys.tick();
  const [b] = await t.sys.listBatches(); await t.sys.approveBatch(b.id, OWNER, 'SEND THIS BATCH');
  assert.equal((await t.sys.dispatch()).sent, 1);
  assert.match(claimSeen, /^[a-f0-9-]{36}$/);
  assert.equal((await t.sys.claimMailAttempt('distribution-key', claimSeen)).ok, false);
});

test('a failing engine does not stop the other engines', async () => {
  const seeds = [{ engine: 13, name: 'A', domain: 'a.com' }];
  const t = setup({ pages: site('a.com', 'sponsorship@a.com'), seeds, search: { search: async (q) => { if (/gym/i.test(q)) throw Error('search down'); return []; } } });
  await t.sys.init();
  const run = await t.sys.tick();
  assert(run.engines.gyms.discovery.errors.some((e) => /search down/.test(e)));
  assert.equal(run.engines['corporate-sponsors'].batch.created, true);
  assert(run.engines.gyms.batch, 'failing engine still builds its batch step');
});

test('batch size is limited to 100', async () => {
  const seeds = Array.from({ length: 130 }, (_, i) => ({ engine: 13, name: `B${i}`, domain: `b${i}.com` }));
  const pages = Object.assign({}, ...seeds.map((s) => site(s.domain, `sponsorship@${s.domain}`)));
  const t = setup({ pages, seeds, env: { GROWTH_OUTREACH_VERIFY_PER_RUN: '25' } });
  await t.sys.init();
  for (let i = 0; i < 6; i++) await t.sys.discoverEngine('corporate-sponsors');
  const r = await t.sys.buildBatch('corporate-sponsors');
  assert.equal(r.size, 100);
  const again = await t.sys.buildBatch('corporate-sponsors');
  assert.equal(again.reason, 'open_batch_exists');
});
