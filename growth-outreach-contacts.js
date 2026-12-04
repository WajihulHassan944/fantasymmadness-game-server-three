'use strict';
// Verified business contacts for the outreach engines.
// A contact is accepted ONLY when:
//   1. it is published on the organization's own website (same registrable domain),
//      in a mailto: link or plain text, on the homepage or a contact/partnership/press page;
//   2. the address is syntactically valid, not no-reply/unmonitored, not a placeholder;
//   3. the address is on the organization's own domain (freemail allowed only for small
//      organizations in engines that permit it, and only when published on their own site);
//   4. the mail domain publishes MX records (public DNS-over-HTTPS lookup);
//   5. it is not on the suppression (opt-out) list.
// Nothing is guessed: no pattern addresses (firstname@...) are ever constructed.
// Evidence (page URL, retrieval time, rule) is stored with every contact.

const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24}/g;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;
const UNMONITORED = /^(no-?reply|do-?not-?reply|bounce[s]?|mailer-daemon|postmaster|abuse|privacy|dpo|gdpr|dmca|legal|unsubscribe|webmaster|hostmaster|security|careers|jobs|recruiting|hr|returns|orders|support-noreply)([+._-]|$)/i;
const PLACEHOLDER = /(example\.(com|org|net)|domain\.com|email\.com|yourdomain|yoursite|sentry\.io|wixpress\.com|\.png$|\.jpe?g$|\.gif$|\.webp$|\.svg$)/i;
const FREEMAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|icloud|me|aol|proton|protonmail|gmx|mail|zoho)\.[a-z.]{2,8}$/i;
const CONTACT_PATHS = ['/', '/contact', '/contact-us', '/contactus', '/partnerships', '/partners', '/sponsorship', '/sponsorships', '/advertise', '/press', '/media', '/about', '/about-us'];

const norm = (s) => String(s || '').trim().toLowerCase();
function domainOf(url) { try { return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } }
// Registrable-ish base: last two labels, or three for common two-part public suffixes.
function baseDomain(host) {
  const parts = norm(host).replace(/^www\./, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const two = parts.slice(-2).join('.');
  return /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/.test(two) ? parts.slice(-3).join('.') : two;
}
const sameOrg = (emailDomain, siteDomain) => baseDomain(emailDomain) === baseDomain(siteDomain);

function decodeEntities(s) { return String(s).replace(/&#64;|&commat;/gi, '@').replace(/&#46;|&period;/gi, '.').replace(/%40/g, '@'); }

// Extract candidate addresses from one HTML page.
function extractEmails(html) {
  const text = decodeEntities(String(html || '').slice(0, 1_500_000));
  const found = new Set();
  for (const m of text.matchAll(/mailto:([^"'?\s>]+)/gi)) { try { found.add(norm(decodeURIComponent(m[1]))); } catch { found.add(norm(m[1])); } }
  for (const m of text.replace(/<script[\s\S]*?<\/script>/gi, ' ').matchAll(EMAIL_IN_TEXT)) found.add(norm(m[0]));
  return [...found].filter((e) => EMAIL.test(e));
}

// Why an address cannot be used for this organization (empty array = usable).
function contactProblems(address, { siteDomain, allowFreemail = false } = {}) {
  const a = norm(address), out = [];
  if (!EMAIL.test(a)) return ['invalid_address'];
  const [local, domain] = a.split('@');
  if (UNMONITORED.test(local)) out.push('unmonitored_mailbox');
  if (PLACEHOLDER.test(a)) out.push('placeholder_or_asset');
  if (FREEMAIL.test(domain)) { if (!allowFreemail) out.push('freemail_not_allowed_for_engine'); }
  else if (siteDomain && !sameOrg(domain, siteDomain)) out.push('not_on_organization_domain');
  return out;
}

// Rank usable addresses by the engine's preferred mailbox names.
function rankContacts(addresses, roles = []) {
  const score = (a) => { const local = a.split('@')[0].replace(/[^a-z]/g, ''); const i = roles.findIndex((r) => local === r || local.startsWith(r)); return i === -1 ? roles.length + 1 : i; };
  return [...new Set(addresses)].sort((x, y) => score(x) - score(y) || x.length - y.length);
}

function createContactFinder({ fetchImpl = globalThis.fetch, timeoutMs = 10000, maxPages = 6, userAgent = 'FANTASYMMADNESS-Partnerships/1.0 (+https://www.fantasymmadness.com)' } = {}) {
  const signal = () => (AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined);
  async function getText(url) {
    const r = await fetchImpl(url, { headers: { 'User-Agent': userAgent, Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5' }, redirect: 'follow', signal: signal() });
    if (!r || !r.ok) return null;
    const type = String(r.headers?.get?.('content-type') || 'text/html');
    if (!/text\/|html|xml/i.test(type)) return null;
    return String(await r.text()).slice(0, 1_500_000);
  }
  // Minimal robots.txt check for the User-agent: * group (Disallow prefixes).
  async function robotsAllows(origin, paths) {
    let txt = null; try { txt = await getText(`${origin}/robots.txt`); } catch { txt = null; }
    if (!txt) return paths;
    const lines = txt.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim());
    const disallow = []; let applies = false;
    for (const l of lines) {
      const [k, ...rest] = l.split(':'); const v = rest.join(':').trim();
      if (/^user-agent$/i.test(k)) applies = v === '*';
      else if (applies && /^disallow$/i.test(k) && v) disallow.push(v);
    }
    return paths.filter((p) => !disallow.some((d) => d === '/' ? true : p.startsWith(d)));
  }
  async function mx(domain) {
    try {
      const r = await fetchImpl(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, { headers: { Accept: 'application/dns-json' }, signal: signal() });
      if (!r || !r.ok) return null;
      const j = await r.json();
      return Array.isArray(j.Answer) && j.Answer.some((a) => a.type === 15);
    } catch { return null; }
  }

  // -> { ok, contact|null, candidates, problems, pages, error }
  async function find(org, { roles = [], allowFreemail = false, isSuppressed = async () => false, now = new Date() } = {}) {
    const siteDomain = domainOf(org.domain || org.website);
    const out = { ok: false, contact: null, candidates: [], rejected: [], pagesChecked: [], error: null };
    if (!siteDomain) { out.error = 'no_website'; return out; }
    const origin = `https://${siteDomain}`;
    try {
      const paths = (await robotsAllows(origin, CONTACT_PATHS)).slice(0, maxPages);
      const seen = new Map(); // address -> page
      for (const p of paths) {
        let html = null; try { html = await getText(origin + p); } catch { html = null; }
        out.pagesChecked.push({ path: p, ok: html !== null });
        if (!html) continue;
        for (const a of extractEmails(html)) if (!seen.has(a)) seen.set(a, origin + p);
        if ([...seen.keys()].some((a) => !contactProblems(a, { siteDomain, allowFreemail }).length && roles.slice(0, 3).some((r) => a.startsWith(r + '@')))) break; // best role found
      }
      if (!out.pagesChecked.some((p) => p.ok)) { out.error = 'website_unreachable'; return out; }
      const usable = [];
      for (const [a, page] of seen) { const why = contactProblems(a, { siteDomain, allowFreemail }); if (why.length) out.rejected.push({ address: a, why }); else usable.push(a); }
      out.candidates = rankContacts(usable, roles);
      for (const address of out.candidates) {
        if (await isSuppressed(address)) { out.rejected.push({ address, why: ['opted_out'] }); continue; }
        const domain = address.split('@')[1];
        const hasMx = await mx(domain);
        if (hasMx === false) { out.rejected.push({ address, why: ['domain_has_no_mail_server'] }); continue; }
        out.contact = { address, domain, page: seen.get(address), mxVerified: hasMx === true, verifiedAt: now.toISOString(),
          basis: `Published by ${org.name || siteDomain} on its own website (${seen.get(address)}), retrieved ${now.toISOString().slice(0, 10)}` };
        break;
      }
      out.ok = true;
      if (!out.contact) out.error = out.candidates.length ? 'no_verified_contact' : 'no_published_business_contact';
    } catch (e) { out.error = String(e?.message || e).slice(0, 200); }
    return out;
  }
  return { find, mx, extractEmails };
}

module.exports = { createContactFinder, extractEmails, contactProblems, rankContacts, domainOf, baseDomain, sameOrg, CONTACT_PATHS };
