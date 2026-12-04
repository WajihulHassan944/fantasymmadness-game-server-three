'use strict';
// FANTASY MMADNESS global outreach system: 14 independent engines.
//
// Per engine, every scheduled run (each engine holds its own lease, so one engine's
// failure or slowness never blocks another):
//   1. discover organizations (seed list + optional web search + podcast directory)
//   2. verify a published business contact on the organization's own website
//   3. queue verified, non-duplicate, non-suppressed contacts into batches (default 100)
// Then one shared dispatcher sends approved emails in priority order (Engines 13, 14 first)
// within the daily cap, through the existing business mailbox provider.
//
// Safety rules kept from the existing Growth Engine:
//   - nothing is sent unless OUTREACH sending is enabled AND the batch is approved
//     (by the owner, or by an owner-enabled per-engine auto-approval setting);
//   - the existing emergency stop (autonomy:policy paused) stops sending immediately;
//   - every address is checked against the shared suppression (opt-out) list right before sending;
//   - one first-touch email per address, ever; at most one follow-up; one organization domain
//     contacted at most once per 30 days across all engines;
//   - interrupted sends are never retried automatically (needs_check);
//   - historical records are never deleted (statuses only move forward; audit log kept).
const crypto = require('node:crypto');
const { ENGINES, engine: getEngine, ordered, discoveryQuery } = require('./growth-outreach-engines');
const { SEEDS } = require('./growth-outreach-seeds');
const { createContactFinder, domainOf, baseDomain } = require('./growth-outreach-contacts');
const { renderOutreachEmail } = require('./growth-outreach-templates');

const SKIP_RESULT_DOMAINS = /(^|\.)(facebook|instagram|linkedin|twitter|x|tiktok|youtube|youtu|wikipedia|reddit|yelp|tripadvisor|google|apple|amazon|ebay|pinterest|quora|medium|substack|crunchbase|bloomberg|forbes|glassdoor|indeed|mapquest|foursquare|yellowpages|bbb|threads|spotify|podcasts\.apple|github|wix|squarespace)\.[a-z.]+$/i;
const RESPONSE_TYPES = ['reply', 'interested', 'not_interested', 'bounce', 'opt_out', 'auto_reply'];
const STOP_TYPES = new Set(['reply', 'interested', 'not_interested', 'bounce', 'opt_out']);
const SUPPRESS_TYPES = new Set(['bounce', 'opt_out', 'not_interested']);
const sha = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
const norm = (s) => String(s || '').trim().toLowerCase();

function dayKey(date, timeZone = 'America/New_York') {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function resolveOutreachConfig(env = process.env) {
  const n = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : d));
  const errors = [];
  const postalAddress = String(env.GROWTH_OUTREACH_POSTAL_ADDRESS || '').trim();
  const unsubscribeBaseUrl = String(env.GROWTH_OUTREACH_UNSUBSCRIBE_URL || 'https://fantasymmadness-growth-isolated-tes.vercel.app/api/growth/production-unsubscribe');
  const sendingEnabled = env.GROWTH_OUTREACH_SENDING_ENABLED === 'true';
  if (sendingEnabled && postalAddress.length < 10) errors.push('GROWTH_OUTREACH_POSTAL_ADDRESS (business postal address) is required before sending');
  if (!/^https:\/\//.test(unsubscribeBaseUrl)) errors.push('GROWTH_OUTREACH_UNSUBSCRIBE_URL must be https');
  return {
    ok: errors.length === 0, errors,
    config: {
      discoveryEnabled: env.GROWTH_OUTREACH_DISCOVERY_ENABLED !== 'false',
      sendingEnabled: sendingEnabled && errors.length === 0,
      postalAddress, unsubscribeBaseUrl,
      batchSize: n(env.GROWTH_OUTREACH_BATCH_SIZE, 100, 1, 100),
      dailyCap: n(env.GROWTH_OUTREACH_DAILY_CAP, 100, 1, 400),
      perRunSend: n(env.GROWTH_OUTREACH_PER_RUN, 25, 1, 50),
      verifyPerRun: n(env.GROWTH_OUTREACH_VERIFY_PER_RUN, 6, 0, 25),
      followupDays: n(env.GROWTH_OUTREACH_FOLLOWUP_DAYS, 5, 2, 30),
      domainCooldownDays: n(env.GROWTH_OUTREACH_DOMAIN_COOLDOWN_DAYS, 30, 1, 365),
      timeZone: String(env.GROWTH_OUTREACH_TIMEZONE || 'America/New_York'),
      restrictedTlds: String(env.GROWTH_OUTREACH_RESTRICTED_TLDS ?? 'de,at').split(',').map((x) => x.trim().toLowerCase().replace(/^\./, '')).filter(Boolean),
      searchConfigured: Boolean(env.GROWTH_SEARCH_API_KEY),
    },
    secrets: { searchApiKey: String(env.GROWTH_SEARCH_API_KEY || ''), ingestSecret: String(env.GROWTH_OUTREACH_INGEST_SECRET || '') },
  };
}

// Optional web search (Brave Search API). Without a key, engines use seeds (+ podcasts).
function createSearchAdapter({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  if (!apiKey) return null;
  return {
    async search(query, { count = 20 } = {}) {
      const r = await fetchImpl(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}&safesearch=strict`, { headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey }, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw Error(`search_http_${r.status}`);
      const j = await r.json();
      return (j?.web?.results || []).map((x) => ({ title: String(x.title || '').replace(/<[^>]*>/g, '').slice(0, 120), url: String(x.url || '') }));
    },
  };
}

// Podcast directory (Apple Podcasts search) -> show contact published in the show's own feed.
function createPodcastSource({ fetchImpl = globalThis.fetch, research } = {}) {
  return {
    async search(term) {
      const r = await fetchImpl(`https://itunes.apple.com/search?media=podcast&limit=25&term=${encodeURIComponent(term)}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw Error(`podcast_search_http_${r.status}`);
      const j = await r.json();
      return (j.results || []).filter((x) => x.collectionViewUrl && x.collectionName).map((x) => ({ name: String(x.collectionName).slice(0, 120), sourceUrl: String(x.collectionViewUrl), id: String(x.collectionId || '') }));
    },
    async contact(p, { isSuppressed }) {
      if (!research) return { ok: false, error: 'podcast_research_unavailable' };
      const out = await research.research({ sourceUrl: p.sourceUrl, name: p.name, genre: 'mma-ufc' });
      if (!out.ok) return { ok: false, error: out.error || 'podcast_research_failed' };
      if (!out.contact) return { ok: true, contact: null, error: (out.contactProblems || [])[0] || 'no_published_business_contact' };
      if (await isSuppressed(out.contact.email)) return { ok: true, contact: null, error: 'opted_out' };
      return { ok: true, contact: { address: norm(out.contact.email), domain: out.contact.email.split('@')[1], page: out.source.feed, mxVerified: out.contact.mailDomainChecked === true, verifiedAt: out.contact.verifiedAt, basis: out.contact.basis }, website: out.show?.website || null };
    },
  };
}

function createOutreachSystem({ db, suppression, mailer = null, config, secrets = {}, owners = [], fetchImpl = globalThis.fetch, clock = () => new Date(), contactFinder, search, podcasts, emergencyStopped = async () => false, seeds = SEEDS } = {}) {
  if (!db || typeof db.collection !== 'function') throw Error('outreach_database_required');
  if (!suppression || typeof suppression.isSuppressed !== 'function' || typeof suppression.link !== 'function') throw Error('shared_suppression_list_required');
  const col = {
    prospects: db.collection('outreach_prospects'), queue: db.collection('outreach_queue'), batches: db.collection('outreach_batches'),
    events: db.collection('outreach_events'), settings: db.collection('outreach_settings'), audit: db.collection('outreach_audit'),
  };
  const finder = contactFinder || createContactFinder({ fetchImpl });
  const searcher = search === undefined ? createSearchAdapter({ apiKey: secrets.searchApiKey, fetchImpl }) : search;
  const podcastSource = podcasts || null;
  const now = () => clock();
  const iso = () => now().toISOString();
  const isOwner = (o) => Boolean(o) && owners.map(norm).includes(norm(o));
  const isSuppressed = (a) => suppression.isSuppressed(a);
  const audit = (action, data = {}) => col.audit.insertOne({ action, ...data, at: iso() });

  async function init() {
    await col.prospects.createIndex({ key: 1 }, { unique: true });
    await col.prospects.createIndex({ engine: 1, status: 1, nextCheckAt: 1 });
    await col.prospects.createIndex({ 'contact.address': 1 });
    await col.queue.createIndex({ key: 1 }, { unique: true });
    await col.queue.createIndex({ status: 1, priority: 1, createdAt: 1 });
    await col.queue.createIndex({ address: 1 });
    await col.queue.createIndex({ orgDomain: 1, sentAt: 1 });
    await col.queue.createIndex({ sentDay: 1 });
    await col.batches.createIndex({ id: 1 }, { unique: true });
    await col.batches.createIndex({ engine: 1, status: 1 });
    await col.events.createIndex({ key: 1 }, { unique: true });
  }

  // ---- policy ------------------------------------------------------------------------
  async function policy() {
    const p = await col.settings.findOne({ _id: 'outreach-policy' });
    const stopped = await emergencyStopped();
    return { sendingEnabled: config.sendingEnabled, paused: p?.paused === true, emergencyStopped: stopped, autoApprove: p?.autoApprove || {}, canSend: config.sendingEnabled && p?.paused !== true && !stopped };
  }
  async function setPaused(paused, owner) {
    if (!isOwner(owner) || typeof paused !== 'boolean') return { ok: false, reason: 'verified_owner_required' };
    await col.settings.updateOne({ _id: 'outreach-policy' }, { $set: { paused, pausedBy: owner, pausedAt: iso() } }, { upsert: true });
    await audit(paused ? 'outreach_paused' : 'outreach_resumed', { owner });
    return { ok: true, ...(await policy()) };
  }
  async function setAutoApprove(slug, enabled, owner, confirmation) {
    let e; try { e = getEngine(slug); } catch { return { ok: false, reason: 'unknown_engine' }; }
    if (!isOwner(owner)) return { ok: false, reason: 'verified_owner_required' };
    if (enabled === true && confirmation !== `AUTO-SEND ${e.slug.toUpperCase()}`) return { ok: false, reason: 'explicit_confirmation_required', expected: `AUTO-SEND ${e.slug.toUpperCase()}` };
    await col.settings.updateOne({ _id: 'outreach-policy' }, { $set: { [`autoApprove.${e.slug}`]: enabled === true, [`autoApproveBy.${e.slug}`]: owner, [`autoApproveAt.${e.slug}`]: iso() } }, { upsert: true });
    await audit('outreach_auto_approve_changed', { owner, engine: e.slug, enabled: enabled === true });
    return { ok: true, engine: e.slug, autoApprove: enabled === true };
  }

  // ---- per-engine lease (independent, simultaneous engines) ----------------------------
  async function withLease(slug, fn) {
    const id = `outreach-lease:${slug}`, token = crypto.randomUUID(), until = new Date(+now() + 10 * 60000).toISOString();
    try { await col.settings.updateOne({ _id: id, $or: [{ until: { $lt: iso() } }, { until: null }] }, { $set: { until, token, startedAt: iso() } }, { upsert: true }); }
    catch (e) { if (e && e.code === 11000) return { skipped: 'engine_run_in_progress' }; throw e; }
    const held = await col.settings.findOne({ _id: id });
    if (held?.token !== token) return { skipped: 'engine_run_in_progress' };
    try { return await fn(); } finally { await col.settings.updateOne({ _id: id, token }, { $set: { until: null, finishedAt: iso() } }); }
  }

  // ---- discovery -------------------------------------------------------------------------
  async function upsertProspect(e, org, source) {
    const domain = domainOf(org.domain || org.website || '');
    const key = org.key || (domain ? `${e.slug}:${baseDomain(domain)}` : null);
    if (!key) return false;
    const r = await col.prospects.updateOne({ key }, { $setOnInsert: { key, engine: e.slug, engineId: e.id, name: String(org.name || domain).slice(0, 120), domain: domain || null, orgDomain: domain ? baseDomain(domain) : null, industry: org.industry || null, country: org.country || null, sourceUrl: org.sourceUrl || null, source, status: 'new', createdAt: iso(), nextCheckAt: iso() } }, { upsert: true });
    return Boolean(r.upsertedCount);
  }

  async function discoverEngine(e) {
    const out = { engine: e.slug, added: 0, verified: 0, noContact: 0, unreachable: 0, errors: [] };
    // 1) seeds (idempotent)
    for (const s of seeds.filter((x) => x.engine === e.id)) if (await upsertProspect(e, s, 'seed')) out.added++;
    // 2) web search (rotating query x region), if configured
    const counterDoc = await col.settings.findOneAndUpdate({ _id: `outreach-counter:${e.slug}` }, { $inc: { n: 1 } }, { upsert: true, returnDocument: 'after' });
    const counter = (counterDoc?.value ?? counterDoc)?.n || 1;
    if (searcher) {
      const query = discoveryQuery(e, counter - 1);
      try {
        for (const r of await searcher.search(query)) {
          const d = domainOf(r.url);
          if (!d || SKIP_RESULT_DOMAINS.test(d) || /\.(gov|mil)$/.test(d)) continue;
          if (await upsertProspect(e, { name: r.title || d, domain: d, sourceUrl: r.url, industry: e.industries ? e.industries[(counter - 1) % e.industries.length] : null }, `search:${query}`)) out.added++;
        }
      } catch (err) { out.errors.push(`search: ${String(err.message).slice(0, 120)}`); }
    }
    // 3) podcasts directory for Engine 9
    if (e.podcastTerms && podcastSource) {
      try {
        for (const p of await podcastSource.search(e.podcastTerms[(counter - 1) % e.podcastTerms.length])) {
          if (await upsertProspect(e, { key: `${e.slug}:apple:${p.id || sha(p.sourceUrl).slice(0, 16)}`, name: p.name, sourceUrl: p.sourceUrl }, 'apple-podcasts')) out.added++;
        }
      } catch (err) { out.errors.push(`podcasts: ${String(err.message).slice(0, 120)}`); }
    }
    // 4) verify published contacts for a few prospects per run
    const due = await col.prospects.find({ engine: e.slug, status: { $in: ['new', 'unreachable', 'no_contact'] }, nextCheckAt: { $lte: iso() } }).sort({ nextCheckAt: 1 }).limit(config.verifyPerRun).toArray();
    for (const p of due) {
      let r;
      try {
        r = p.source === 'apple-podcasts' ? (podcastSource ? await podcastSource.contact(p, { isSuppressed }) : { ok: false, error: 'podcast_source_unavailable' })
          : await finder.find(p, { roles: e.roles, allowFreemail: e.allowFreemail === true, isSuppressed, now: now() });
      } catch (err) { r = { ok: false, error: String(err.message).slice(0, 120) }; }
      const attempts = (p.checkAttempts || 0) + 1;
      if (r.contact) {
        // Shared contacts stay verified in every engine; the priority-ordered batch step
        // decides which engine sends (one first-touch email per address, ever).
        await col.prospects.updateOne({ key: p.key }, { $set: { status: 'verified', contact: r.contact, ...(r.website ? { website: r.website } : {}), checkedAt: iso(), checkAttempts: attempts, lastError: null } });
        out.verified++;
      } else if (r.ok) {
        await col.prospects.updateOne({ key: p.key }, { $set: { status: 'no_contact', reason: r.error || 'no_published_business_contact', checkedAt: iso(), checkAttempts: attempts, nextCheckAt: new Date(+now() + 60 * 86400000).toISOString() } });
        out.noContact++;
      } else {
        const giveUp = attempts >= 3;
        await col.prospects.updateOne({ key: p.key }, { $set: { status: giveUp ? 'unreachable_final' : 'unreachable', lastError: r.error || 'unreachable', checkedAt: iso(), checkAttempts: attempts, nextCheckAt: new Date(+now() + 7 * 86400000).toISOString() } });
        out.unreachable++;
      }
    }
    return out;
  }

  // ---- queue / batches -----------------------------------------------------------------
  function restricted(address) { const tld = address.split('.').pop(); return config.restrictedTlds.includes(tld); }

  async function buildBatch(e) {
    const open = await col.batches.findOne({ engine: e.slug, status: { $in: ['pending_approval', 'approved'] }, remaining: { $gt: 0 } });
    if (open) return { engine: e.slug, batch: open.id, created: false, reason: 'open_batch_exists' };
    const candidates = await col.prospects.find({ engine: e.slug, status: 'verified' }).sort({ checkedAt: 1 }).limit(config.batchSize * 3).toArray();
    const pol = await policy();
    const auto = pol.autoApprove?.[e.slug] === true;
    const batchId = `${e.slug}-${dayKey(now(), config.timeZone)}-${crypto.randomUUID().slice(0, 8)}`;
    const cooldown = new Date(+now() - config.domainCooldownDays * 86400000).toISOString();
    const entries = [], skipped = {};
    const skip = async (p, why) => { skipped[why] = (skipped[why] || 0) + 1; await col.prospects.updateOne({ key: p.key, status: 'verified' }, { $set: { status: 'skipped', reason: why, skippedAt: iso() } }); };
    for (const p of candidates) {
      if (entries.length >= config.batchSize) break;
      const address = norm(p.contact?.address);
      if (!address) { await skip(p, 'no_contact'); continue; }
      if (await isSuppressed(address)) { await skip(p, 'opted_out'); continue; }
      if (restricted(address)) { await skip(p, 'restricted_country_requires_consent'); continue; }
      if (await col.queue.findOne({ address })) { await skip(p, 'already_contacted'); continue; }
      if (p.orgDomain && (await col.queue.findOne({ orgDomain: p.orgDomain, $or: [{ sentAt: { $gte: cooldown } }, { status: { $in: ['pending_approval', 'approved', 'sending'] } }] }))) { await skip(p, 'organization_recently_contacted'); continue; }
      if (entries.some((x) => x.address === address || (p.orgDomain && x.orgDomain === p.orgDomain))) { await skip(p, 'duplicate_in_batch'); continue; }
      const unsubscribeUrl = suppression.link(config.unsubscribeBaseUrl, address);
      let email; try { email = renderOutreachEmail({ engineId: e.id, orgName: p.name, unsubscribeUrl, postalAddress: config.postalAddress || 'Business postal address pending' }); }
      catch (err) { await skip(p, `render_${err.message}`); continue; }
      entries.push({ key: `outreach-${sha(address + ':t1').slice(0, 32)}`, touch: 1, batchId, engine: e.slug, engineId: e.id, priority: e.priority, prospectKey: p.key, orgName: p.name, orgDomain: p.orgDomain, address, subject: email.subject, text: email.text, listUnsubscribe: unsubscribeUrl, contactBasis: p.contact.basis, status: auto ? 'approved' : 'pending_approval', attempts: 0, createdAt: iso() });
    }
    if (!entries.length) return { engine: e.slug, created: false, reason: 'no_verified_contacts_ready', skipped };
    let inserted = 0;
    for (const q of entries) { try { await col.queue.insertOne(q); inserted++; await col.prospects.updateOne({ key: q.prospectKey }, { $set: { status: 'queued', queueKey: q.key, batchId } }); } catch (err) { if (err?.code !== 11000) throw err; } }
    const batch = { id: batchId, engine: e.slug, engineId: e.id, status: auto ? 'approved' : 'pending_approval', size: inserted, remaining: inserted, approvedBy: auto ? 'owner_auto_approval_setting' : null, approvedAt: auto ? iso() : null, createdAt: iso() };
    await col.batches.insertOne(batch);
    await audit('outreach_batch_created', { batchId, engine: e.slug, size: inserted, autoApproved: auto });
    return { engine: e.slug, batch: batchId, created: true, size: inserted, status: batch.status, skipped };
  }

  async function approveBatch(id, owner, confirmation) {
    if (!isOwner(owner)) return { ok: false, reason: 'verified_owner_required' };
    if (confirmation !== 'SEND THIS BATCH') return { ok: false, reason: 'explicit_confirmation_required', expected: 'SEND THIS BATCH' };
    const b = await col.batches.findOne({ id });
    if (!b) return { ok: false, reason: 'batch_not_found' };
    if (b.status !== 'pending_approval') return { ok: false, reason: `batch_${b.status}` };
    const r = await col.queue.updateMany({ batchId: id, status: 'pending_approval' }, { $set: { status: 'approved', approvedBy: owner, approvedAt: iso() } });
    await col.batches.updateOne({ id }, { $set: { status: 'approved', approvedBy: owner, approvedAt: iso() } });
    await audit('outreach_batch_approved', { batchId: id, owner, emails: r.modifiedCount });
    return { ok: true, batchId: id, approved: r.modifiedCount };
  }
  async function cancelBatch(id, owner) {
    if (!isOwner(owner)) return { ok: false, reason: 'verified_owner_required' };
    const r = await col.queue.updateMany({ batchId: id, status: { $in: ['pending_approval', 'approved'] } }, { $set: { status: 'cancelled', cancelledBy: owner, cancelledAt: iso() } });
    await col.batches.updateOne({ id }, { $set: { status: 'cancelled', remaining: 0, cancelledBy: owner, cancelledAt: iso() } });
    await col.prospects.updateMany({ batchId: id, status: 'queued' }, { $set: { status: 'verified' } });
    await audit('outreach_batch_cancelled', { batchId: id, owner, emails: r.modifiedCount });
    return { ok: true, cancelled: r.modifiedCount };
  }

  // ---- follow-ups (one, inherits the original batch approval) --------------------------
  async function scheduleFollowups() {
    const before = new Date(+now() - config.followupDays * 86400000).toISOString();
    const due = await col.queue.find({ touch: 1, status: 'sent', sentAt: { $lte: before }, responded: { $ne: true }, followupKey: null }).limit(100).toArray();
    let created = 0;
    for (const q of due) {
      if (await isSuppressed(q.address)) { await col.queue.updateOne({ key: q.key }, { $set: { followupKey: 'suppressed' } }); continue; }
      const e = getEngine(q.engine);
      const email = renderOutreachEmail({ engineId: e.id, orgName: q.orgName, unsubscribeUrl: q.listUnsubscribe, postalAddress: config.postalAddress || 'Business postal address pending', followup: true });
      const key = `outreach-${sha(q.address + ':t2').slice(0, 32)}`;
      const { _id, ...base } = q;
      try { await col.queue.insertOne({ ...base, key, touch: 2, parentKey: q.key, subject: email.subject, text: email.text, status: 'approved', approvedBy: q.approvedBy || 'batch_approval', attempts: 0, createdAt: iso(), sentAt: null, sentDay: null, receipt: null, claim: null, providerAttemptClaim: null }); created++; }
      catch (err) { if (err?.code !== 11000) throw err; }
      await col.queue.updateOne({ key: q.key }, { $set: { followupKey: key } });
    }
    return { created };
  }

  // ---- sending ---------------------------------------------------------------------------
  async function sentToday() { return col.queue.countDocuments({ sentDay: dayKey(now(), config.timeZone) }); }

  async function dispatch({ trigger = 'scheduler' } = {}) {
    const pol = await policy();
    const out = { trigger, sent: 0, held: 0, failed: 0, needsCheck: 0, suppressed: 0, paused: !pol.canSend, reason: null };
    if (!pol.canSend) { out.reason = !config.sendingEnabled ? 'sending_not_enabled' : pol.emergencyStopped ? 'emergency_stop' : 'outreach_paused'; return out; }
    if (!mailer) { out.reason = 'mail_provider_not_configured'; return out; }
    const stale = new Date(+now() - 10 * 60000).toISOString();
    await col.queue.updateMany({ status: 'sending', claimedAt: { $lt: stale } }, { $set: { status: 'needs_check', lastError: 'interrupted_send_never_auto_retried' } });
    const remaining = Math.min(config.perRunSend, config.dailyCap - (await sentToday()));
    if (remaining <= 0) { out.reason = 'daily_cap_reached'; return out; }
    const ready = await mailer.readiness?.().catch(() => ({ ready: false })) ?? { ready: true };
    if (ready && ready.ready === false) { out.reason = 'mail_provider_not_ready'; out.blockers = ready.blockers || []; return out; }
    const jobs = await col.queue.find({ status: 'approved', $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: iso() } }] }).sort({ priority: 1, touch: 1, createdAt: 1 }).limit(remaining).toArray();
    for (const job of jobs) {
      if (!(await policy()).canSend) { out.reason = 'stopped_during_run'; break; }
      if (await isSuppressed(job.address)) { await col.queue.updateOne({ key: job.key, status: 'approved' }, { $set: { status: 'suppressed', checkedAt: iso() } }); out.suppressed++; continue; }
      if (!config.postalAddress || !job.text.includes(config.postalAddress)) {
        const e = getEngine(job.engine);
        const fresh = renderOutreachEmail({ engineId: e.id, orgName: job.orgName, unsubscribeUrl: job.listUnsubscribe, postalAddress: config.postalAddress, followup: job.touch === 2 });
        await col.queue.updateOne({ key: job.key, status: 'approved' }, { $set: { subject: fresh.subject, text: fresh.text } });
        Object.assign(job, fresh);
      }
      if (job.touch === 2) { const parent = await col.queue.findOne({ key: job.parentKey }); if (!parent || parent.responded) { await col.queue.updateOne({ key: job.key }, { $set: { status: 'cancelled', reason: 'response_received' } }); continue; } }
      const claim = crypto.randomUUID();
      const claimed = await col.queue.findOneAndUpdate({ key: job.key, status: 'approved' }, { $set: { status: 'sending', claim, claimedAt: iso() }, $inc: { attempts: 1 } }, { returnDocument: 'after' });
      const c = claimed?.value ?? claimed;
      if (!c || c.claim !== claim) continue;
      await audit('outreach_send_attempt', { key: job.key, engine: job.engine, batchId: job.batchId });
      const canSend = async () => (await policy()).canSend && !(await isSuppressed(job.address));
      let result;
      try { result = await mailer.send({ id: job.key, status: 'approved', ownerApproved: true, sendPermitted: true, recipient: job.address, subject: job.subject, text: job.text, listUnsubscribe: job.listUnsubscribe }, { canSend, deliveryClaim: claim }); }
      catch { result = { ok: false, uncertain: true, reason: 'provider_outcome_unknown' }; }
      if (result?.ok) {
        await col.queue.updateOne({ key: job.key, claim }, { $set: { status: 'sent', sentAt: iso(), sentDay: dayKey(now(), config.timeZone), receipt: result.receipt || null, lastError: null } });
        await col.prospects.updateOne({ key: job.prospectKey }, { $set: { status: job.touch === 1 ? 'contacted' : 'followed_up', lastContactAt: iso() } });
        if (job.touch === 1) await col.batches.updateOne({ id: job.batchId }, { $inc: { remaining: -1, sent: 1 } });
        out.sent++;
      } else if (result?.uncertain) {
        await col.queue.updateOne({ key: job.key, claim }, { $set: { status: 'needs_check', lastError: result.reason || 'outcome_unknown' } }); out.needsCheck++;
      } else if (result?.retryable && c.attempts < 3) {
        await col.queue.updateOne({ key: job.key, claim }, { $set: { status: 'approved', nextAttemptAt: new Date(+now() + 2 ** c.attempts * 60000).toISOString(), lastError: result.reason || null } }); out.held++;
      } else {
        await col.queue.updateOne({ key: job.key, claim }, { $set: { status: 'failed', lastError: result?.reason || 'send_failed' } });
        if (job.touch === 1) await col.batches.updateOne({ id: job.batchId }, { $inc: { remaining: -1, failed: 1 } });
        out.failed++;
      }
      await audit('outreach_send_result', { key: job.key, engine: job.engine, ok: Boolean(result?.ok), reason: result?.reason || null, receipt: result?.receipt || null });
    }
    await col.batches.updateMany({ status: 'approved', remaining: { $lte: 0 } }, { $set: { status: 'completed', completedAt: iso() } });
    return out;
  }

  // The existing mail relay confirms each send against a durable claim before sending.
  async function claimMailAttempt(id, claim) {
    if (typeof id !== 'string' || !id.startsWith('outreach-') || typeof claim !== 'string' || !/^[a-f0-9-]{36}$/.test(claim)) return { ok: false };
    const r = await col.queue.updateOne({ key: id, status: 'sending', claim, providerAttemptClaim: { $ne: claim } }, { $set: { providerAttemptClaim: claim, providerAttemptAt: iso() } });
    return { ok: r.modifiedCount === 1 };
  }

  // ---- responses (replies, bounces, opt-outs) -------------------------------------------
  async function recordResponse({ address, type, note = '', source = 'owner', externalId = null } = {}, owner = null) {
    const a = norm(address);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a) || !RESPONSE_TYPES.includes(type)) return { ok: false, reason: 'valid_address_and_type_required', types: RESPONSE_TYPES };
    const key = sha(`${a}|${type}|${externalId || dayKey(now(), config.timeZone)}`);
    try { await col.events.insertOne({ key, address: a, type, note: String(note).slice(0, 500), source, owner, externalId, at: iso() }); }
    catch (e) { if (e?.code === 11000) return { ok: true, duplicate: true }; throw e; }
    if (SUPPRESS_TYPES.has(type)) await suppression.suppress(a, { source: `outreach_${type}`, reason: String(note).slice(0, 200), now: now() });
    if (STOP_TYPES.has(type)) {
      await col.queue.updateMany({ address: a, status: 'sent' }, { $set: { responded: true, responseType: type, respondedAt: iso() } });
      await col.queue.updateMany({ address: a, status: { $in: ['pending_approval', 'approved'] } }, { $set: { status: 'cancelled', reason: `response_${type}` } });
      await col.prospects.updateMany({ 'contact.address': a }, { $set: { status: type === 'interested' || type === 'reply' ? 'responded' : type === 'bounce' ? 'bounced' : 'closed', responseType: type, respondedAt: iso() } });
    }
    await audit('outreach_response_recorded', { address: a, type, source, owner });
    return { ok: true };
  }
  async function unsubscribed(address) { return recordResponse({ address, type: 'opt_out', source: 'unsubscribe_link' }); }

  // ---- scheduler ---------------------------------------------------------------------------
  async function tick({ trigger = 'scheduler' } = {}) {
    const startedAt = iso();
    const engines = ordered();
    // Discovery: all engines at the same time, each under its own lease.
    const results = await Promise.allSettled(engines.map((e) => withLease(e.slug, async () => (config.discoveryEnabled ? discoverEngine(e) : { skipped: 'discovery_disabled' }))));
    const engineResults = Object.fromEntries(engines.map((e, i) => [e.slug, results[i].status === 'fulfilled' ? { discovery: results[i].value } : { error: String(results[i].reason?.message || results[i].reason).slice(0, 200) }]));
    // Batches: in priority order (Engines 13 and 14 first) so a contact shared by two engines
    // goes to the higher-priority engine. Each engine's failure is isolated.
    for (const e of engines) {
      try { engineResults[e.slug].batch = await buildBatch(e); }
      catch (err) { engineResults[e.slug].batchError = String(err?.message || err).slice(0, 200); }
    }
    const followups = await scheduleFollowups();
    const delivery = await dispatch({ trigger });
    const run = { trigger, startedAt, finishedAt: iso(), engines: engineResults, followups, delivery };
    await col.settings.updateOne({ _id: 'outreach-last-run' }, { $set: run }, { upsert: true });
    await audit('outreach_tick', { trigger, sent: delivery.sent, reason: delivery.reason, failedEngines: Object.entries(engineResults).filter(([, v]) => v.error || v.batchError).map(([k]) => k) });
    return run;
  }

  // ---- reporting -------------------------------------------------------------------------
  async function status() {
    const pol = await policy();
    const perEngine = [];
    for (const e of ordered()) {
      const p = {}, q = {};
      for (const s of ['new', 'verified', 'queued', 'contacted', 'followed_up', 'responded', 'bounced', 'closed', 'no_contact', 'unreachable', 'unreachable_final', 'duplicate', 'skipped']) p[s] = await col.prospects.countDocuments({ engine: e.slug, status: s });
      for (const s of ['pending_approval', 'approved', 'sending', 'sent', 'needs_check', 'failed', 'suppressed', 'cancelled']) q[s] = await col.queue.countDocuments({ engine: e.slug, status: s });
      const replies = await col.queue.countDocuments({ engine: e.slug, responded: true });
      perEngine.push({ id: e.id, slug: e.slug, name: e.name, priority: e.priority, autoApprove: pol.autoApprove?.[e.slug] === true, prospects: p, emails: q, replies });
    }
    return { ok: true, policy: pol, config: { batchSize: config.batchSize, dailyCap: config.dailyCap, perRunSend: config.perRunSend, followupDays: config.followupDays, restrictedTlds: config.restrictedTlds, searchConfigured: Boolean(searcher), postalAddressConfigured: config.postalAddress.length >= 10, timeZone: config.timeZone }, sentToday: await sentToday(), lastRun: await col.settings.findOne({ _id: 'outreach-last-run' }, { projection: { _id: 0 } }), engines: perEngine };
  }
  async function listBatches({ status: s, limit = 50 } = {}) { return col.batches.find(s ? { status: s } : {}, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(Math.min(200, Number(limit) || 50)).toArray(); }
  async function batchDetail(id) {
    const batch = await col.batches.findOne({ id }, { projection: { _id: 0 } });
    if (!batch) return { ok: false, reason: 'batch_not_found' };
    const emails = await col.queue.find({ batchId: id, touch: 1 }, { projection: { _id: 0, claim: 0, providerAttemptClaim: 0 } }).sort({ createdAt: 1 }).toArray();
    return { ok: true, batch, emails };
  }
  async function listProspects({ engine: slug, status: s, limit = 100 } = {}) { const f = {}; if (slug) f.engine = slug; if (s) f.status = s; return col.prospects.find(f, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(Math.min(500, Number(limit) || 100)).toArray(); }
  async function listResponses({ limit = 100 } = {}) { return col.events.find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(Math.min(500, Number(limit) || 100)).toArray(); }

  return { init, tick, discoverEngine: (slug) => withLease(getEngine(slug).slug, () => discoverEngine(getEngine(slug))), buildBatch: (slug) => buildBatch(getEngine(slug)), approveBatch, cancelBatch, dispatch, scheduleFollowups, claimMailAttempt, recordResponse, unsubscribed, setPaused, setAutoApprove, policy, status, listBatches, batchDetail, listProspects, listResponses, collections: col, engines: ENGINES };
}

module.exports = { createOutreachSystem, resolveOutreachConfig, createSearchAdapter, createPodcastSource, dayKey, RESPONSE_TYPES };
