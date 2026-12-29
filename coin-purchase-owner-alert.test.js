'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildCoinPurchaseAlert, dispatchCoinPurchaseAlert, scheduleCoinPurchaseAlert } = require('./coin-purchase-owner-alert');

const credited = {
  alreadyCredited: false,
  order: { status: 'CREDITED', orderNumber: 'FMM-COIN-TEST-123', firstName: 'Example & <Player>', lastName: 'Test', subtotalCents: 99, currency: 'USD', creditedCoins: 1000, bonusCoins: 0, creditedAt: new Date('2026-12-29T21:35:33Z'), billing: { address: 'NEVER LEAK' }, providerReference: 'NEVER LEAK' },
};
function mock() {
  const calls = [], warnings = [], pending = [];
  return { calls, warnings, pending, deps: {
    ownerEmail: 'owner@example.invalid',
    sendEmail: async (message) => { calls.push(['email', message]); },
    sendPush: async (message) => { calls.push(['push', message]); return {sent: 1, failed: 0}; },
    saveNotification: async (message) => { calls.push(['backOffice', message]); },
    warn: (message) => warnings.push(message),
    waitUntil: (work) => pending.push(work),
  }};
}
(async () => {
  const alert = buildCoinPurchaseAlert(credited);
  assert.equal(alert.subject, 'New FM COINS purchase — $0.99');
  assert.match(alert.html, /Example &amp; &lt;Player&gt; Test/);
  assert.match(alert.html, /1,000/);
  assert.match(alert.text, /Dec 29, 2026, 4:35 PM ET/);
  assert.match(alert.text, /FMM-COIN-TEST-123/);
  assert.ok(!JSON.stringify(alert).includes('NEVER LEAK'));
  assert.ok(!JSON.stringify(alert.push).includes('Example'));
  assert.equal(alert.push.url, '/administration');
  assert.equal(buildCoinPurchaseAlert({...credited,alreadyCredited:true}), null);
  assert.equal(buildCoinPurchaseAlert({...credited,order:{...credited.order,status:'PROCESSING'}}), null);
  assert.equal(buildCoinPurchaseAlert({...credited,order:{...credited.order,subtotalCents:0}}), null);
  const bonus = buildCoinPurchaseAlert({...credited,order:{...credited.order,creditedCoins:2000,bonusCoins:1000}});
  assert.match(bonus.text, /Bonus included: 1,000 FM COINS/);
  assert.match(bonus.text, /FM COINS credited: 2,000/);

  const first = mock();
  await scheduleCoinPurchaseAlert(credited, first.deps);
  assert.equal(first.pending.length, 1);
  await Promise.all(first.pending);
  assert.equal(first.calls.length, 3);
  assert.deepEqual(first.calls.map(([channel]) => channel).sort(), ['backOffice','email','push'].sort());
  assert.equal(first.calls.find(([channel]) => channel === 'email')[1].to, 'owner@example.invalid');
  // Idempotent settlement's replay result must not send or create anything.
  await scheduleCoinPurchaseAlert({...credited, alreadyCredited: true}, first.deps);
  await scheduleCoinPurchaseAlert({...credited, order:{...credited.order,status:'FAILED'}}, first.deps);
  assert.equal(first.pending.length, 1);
  assert.equal(first.calls.length, 3);
  assert.equal(first.warnings.length, 0);

  const isolated = mock();
  isolated.deps.sendEmail = () => { throw new Error('simulated mail failure'); };
  const results = await dispatchCoinPurchaseAlert(credited, isolated.deps);
  assert.equal(results.email, 'rejected');
  assert.equal(results.backOffice, 'fulfilled');
  assert.equal(results.push, 'fulfilled');
  assert.equal(isolated.calls.length, 2);
  assert.equal(isolated.warnings.length, 1);

  const unavailable = mock();
  unavailable.deps.sendPush = async () => ({ sent:0, skipped:true });
  unavailable.deps.waitUntil = () => { throw new Error('no execution context'); };
  await scheduleCoinPurchaseAlert(credited, unavailable.deps);
  assert.equal(unavailable.calls.length, 2);
  assert.equal(unavailable.warnings.length, 1);

  // Verify the only call is downstream of the awaited database transaction,
  // in the shared coin settlement handler (not the FM+ or pre-payment paths).
  const server = fs.readFileSync(require.resolve('./server.js'), 'utf8');
  const settle = server.slice(server.indexOf('async function settlePaidCoinOrder('), server.indexOf('async function settlePaidFmPlusOrder('));
  assert.equal((server.match(/scheduleCoinPurchaseAlert\(settled,/g) || []).length, 1);
  assert.ok(settle.indexOf('scheduleCoinPurchaseAlert(settled,') > settle.indexOf('return { order, user, alreadyCredited: false };'));
  assert.ok(settle.indexOf('scheduleCoinPurchaseAlert(settled,') < settle.indexOf('return settled;'));
  assert.ok(settle.includes("if (order.status === 'CREDITED') return { order, alreadyCredited: true };"));
  assert.ok(settle.includes('ownerEmail: OWNER_NOTIFICATION_EMAIL'));
  console.log('Coin owner alert checks passed (three channels, committed-only, replay protection, failures, no private payment data, formatting and integration).');
})().catch((error) => { console.error(error); process.exitCode = 1; });
