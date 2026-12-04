'use strict';
// Production owner console: Global Outreach page renders, its owner controls are enabled in
// production mode, and Approve & send posts the exact confirmation phrase.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), { chromium } = require('playwright');

test('Global Outreach page: engines, pending batch review and approval', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.GROWTH_TEST_CHROMIUM || undefined, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }), origin = 'https://engine.example.test', site = 'https://www.fantasymmadness.com';
  const posts = [];
  const engines = [[14, 'sponsorship-agencies', 'Commission-based sponsorship sales agencies', 1], [13, 'corporate-sponsors', 'Corporate sponsorships and NIL partnerships', 1], [6, 'equipment', 'Equipment and apparel', 2]].map(([id, slug, name, priority]) => ({ id, slug, name, priority, autoApprove: false, prospects: { verified: 3, queued: 2, no_contact: 4 }, emails: { pending_approval: id === 13 ? 2 : 0, sent: 1 }, replies: 0 }));
  await page.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin === site) return route.fulfill({ contentType: 'text/html', body: '<iframe src="' + origin + '/api/growth/console?embed=1" width="1250" height="860"></iframe>' });
    if (u.pathname.startsWith('/api/growth/console')) { const file = u.pathname.endsWith('app.js') ? 'app.js' : u.pathname.endsWith('app.css') ? 'app.css' : 'index.html'; return route.fulfill({ contentType: file === 'index.html' ? 'text/html' : file === 'app.js' ? 'application/javascript' : 'text/css', body: fs.readFileSync('growth-production-console/' + file, 'utf8') }); }
    let body = { ok: true };
    if (req.method() === 'POST') { posts.push({ path: u.pathname, body: req.postDataJSON() }); body = { ok: true, approved: 2, run: { delivery: { sent: 0, reason: 'sending_not_enabled' } } }; }
    else if (u.pathname.endsWith('/health')) body = { ok: true, console: { embedOrigins: [site] }, scheduler: { enabled: true } };
    else if (u.pathname.endsWith('/session')) body = { ok: true, expiresAt: Date.now() + 3600000 };
    else if (u.pathname.endsWith('/admin/outreach')) body = { ok: true, policy: { sendingEnabled: true, paused: false, emergencyStopped: false, canSend: true }, config: { batchSize: 100, dailyCap: 100, postalAddressConfigured: true, searchConfigured: false }, sentToday: 3, engines };
    else if (u.pathname.endsWith('/admin/outreach/batches')) body = { ok: true, batches: [{ id: 'corporate-sponsors-2026-12-04-abc', engine: 'corporate-sponsors', size: 2, status: 'pending_approval', createdAt: '2026-12-04T16:00:00Z' }] };
    else if (u.pathname.includes('/admin/outreach/batches/')) body = { ok: true, batch: {}, emails: [{ orgName: 'Acme Watches', address: 'sponsorship' + '@' + 'acmewatches.com', subject: 'Acme Watches x FANTASY MMADNESS — sponsorship opportunity', text: 'Hello Acme Watches team,\n\n$500 — 30 days of website exposure', contactBasis: 'Published by Acme Watches on its own website' }] };
    else if (u.pathname.endsWith('/admin/outreach/responses')) body = { ok: true, responses: [] };
    else if (u.pathname.endsWith('/overview')) body = { ok: true, overview: { drafts: {}, jobs: {}, social: {} } };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  try {
    page.setDefaultTimeout(8000);
    await page.goto(site);
    const frame = page.frameLocator('iframe');
    await frame.getByText('Waiting for your existing administrator session.').waitFor();
    await page.evaluate((o) => document.querySelector('iframe').contentWindow.postMessage({ type: 'fmm-growth-session', token: 'fixture-session' }, o), origin);
    await frame.locator('body').evaluate(() => { location.hash = '#/outreach'; });
    await frame.getByText('Global outreach — 14 engines').waitFor();
    assert.match(await frame.getByTestId('outreach-state').innerText(), /Sending is on/);
    assert.equal(await frame.getByTestId('outreach-engines').locator('tbody tr').count(), 3);
    for (const id of ['btn-outreach-approve', 'btn-outreach-review', 'btn-outreach-pause', 'btn-outreach-run', 'btn-outreach-cancel']) assert.equal(await frame.getByTestId(id).first().isDisabled(), false, id + ' enabled in production');
    await frame.getByTestId('btn-outreach-review').click();
    await frame.getByText('Acme Watches — sponsorship').waitFor();
    await frame.getByTestId('btn-outreach-approve').click();
    await frame.getByTestId('modal-confirm').click();
    await frame.getByText('Batch approved.').waitFor();
    assert.deepEqual(posts.filter((p) => p.path.includes('/outreach/'))[0], { path: '/api/growth/admin/outreach/batches/corporate-sponsors-2026-12-04-abc/approve', body: { confirmation: 'SEND THIS BATCH' } });
    await page.screenshot({ path: process.env.OUTREACH_SCREENSHOT || '/tmp/outreach-console.png', fullPage: true });
  } finally { await browser.close(); }
});
