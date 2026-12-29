'use strict';

// Owner alerts are downstream of a committed, newly credited coin order.
// They never modify the order, wallet, ledger, or payment provider.
const LOGO = 'https://res.cloudinary.com/daflot6fo/image/upload/v1736068036/bywcrrcqmcyczdyhjmdv.png';
const ADMIN_URL = 'https://www.fantasymmadness.com/administration';
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const clean = (value, max = 120) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const formatCoins = (value) => Number(value).toLocaleString('en-US');

function buildCoinPurchaseAlert(settled) {
  const order = settled?.order;
  if (settled?.alreadyCredited !== false || order?.status !== 'CREDITED') return null;
  const cents = Number(order.subtotalCents);
  const coins = Number(order.creditedCoins);
  const bonus = Number(order.bonusCoins || 0);
  const reference = clean(order.orderNumber, 100);
  if (!reference || !Number.isSafeInteger(cents) || cents <= 0 || !Number.isSafeInteger(coins) || coins <= 0) return null;
  const currency = clean(order.currency || 'USD', 3).toUpperCase();
  const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
  const buyer = [clean(order.firstName || settled.user?.firstName), clean(order.lastName || settled.user?.lastName)].filter(Boolean).join(' ') || clean(settled.user?.playerName) || 'Player';
  const creditedAt = new Date(order.creditedAt);
  const date = Number.isFinite(creditedAt.getTime())
    ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }).format(creditedAt) + ' ET'
    : 'Not recorded';
  const rows = [
    ['Customer', buyer], ['FM COINS credited', formatCoins(coins)],
    ...(Number.isSafeInteger(bonus) && bonus > 0 ? [['Bonus included', formatCoins(bonus) + ' FM COINS']] : []),
    ['Date', date], ['Order number', reference], ['Status', 'Payment confirmed / coins credited'],
  ];
  const subject = 'New FM COINS purchase — ' + amount;
  const text = ['Hi Kelly,', 'A new FM COINS purchase has been confirmed.', 'Purchase amount: ' + amount, ...rows.map(([key, value]) => key + ': ' + value), 'Open the back office: ' + ADMIN_URL].join('\n');
  const htmlRows = rows.map(([key, value]) => '<tr><td style="padding:11px 12px;border-bottom:1px solid #323640;color:#bec3cd;font-size:13px;">' + escapeHtml(key) + '</td><td style="padding:11px 12px;border-bottom:1px solid #323640;color:#fff;font-size:14px;font-weight:bold;word-break:break-word;">' + escapeHtml(value) + '</td></tr>').join('');
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escapeHtml(subject) + '</title></head><body style="margin:0;padding:0;background:#eceef1;font-family:Arial,Helvetica,sans-serif;">'
    + '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#eceef1"><tr><td align="center" style="padding:24px 12px;">'
    + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#101319" style="max-width:600px;background:#101319;border:1px solid #292e38;border-radius:12px;overflow:hidden;color:#fff;">'
    + '<tr><td style="height:6px;background:#e21930;font-size:0;">&nbsp;</td></tr>'
    + '<tr><td align="center" bgcolor="#171b23" style="padding:24px 18px;border-bottom:1px solid #383138;"><img src="' + LOGO + '" width="80" alt="FANTASY MMADNESS logo" style="display:block;width:80px;height:auto;margin:0 auto 10px;"><div style="font-size:18px;font-weight:bold;letter-spacing:1px;color:#fff;">FANTASY <span style="color:#ff4857;">MMADNESS</span></div></td></tr>'
    + '<tr><td align="center" style="padding:25px 16px 15px;"><div style="font-size:13px;font-weight:bold;letter-spacing:2px;color:#f4c35a;">OWNER PURCHASE ALERT</div><div style="font-size:42px;line-height:1.25;font-weight:900;color:#f4c35a;margin:8px 0;">' + escapeHtml(amount) + '</div><div style="font-size:19px;font-weight:bold;color:#fff;">NEW FM COINS PURCHASE</div><p style="font-size:14px;line-height:1.5;color:#e7e9ed;">Hi Kelly, a purchase has been confirmed and the coins credited.</p></td></tr>'
    + '<tr><td style="padding:0 20px 24px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#171b23" style="background:#171b23;border-radius:8px;">' + htmlRows + '</table></td></tr>'
    + '<tr><td align="center" style="padding:0 22px 24px;"><table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:350px;"><tr><td align="center" bgcolor="#c81025" style="border-radius:8px;"><a href="' + ADMIN_URL + '" style="display:block;padding:17px 14px;color:#fff;font-weight:bold;text-decoration:none;">OPEN BACK OFFICE →</a></td></tr></table></td></tr>'
    + '<tr><td align="center" bgcolor="#0a0d12" style="padding:17px 20px;color:#b9bec8;font-size:12px;line-height:1.6;border-top:1px solid #30333b;">Private owner transaction notification<br>FANTASYMMADNESS.COM</td></tr></table></td></tr></table></body></html>';
  return {
    subject, html, text,
    notificationTitle: 'FM COINS purchase: ' + amount + ' — ' + formatCoins(coins) + ' FM COINS credited — ' + reference,
    // No customer name or payment instrument details on a phone lock screen.
    push: { title: 'New FM COINS purchase — ' + amount, body: formatCoins(coins) + ' FM COINS credited. Open the back office.', url: '/administration' },
  };
}

async function dispatchCoinPurchaseAlert(settled, deps) {
  const alert = buildCoinPurchaseAlert(settled);
  if (!alert) return { skipped: true };
  const work = {
    backOffice: () => deps.saveNotification({ title: alert.notificationTitle }),
    email: () => deps.sendEmail({ to: deps.ownerEmail, subject: alert.subject, html: alert.html, text: alert.text }),
    push: () => deps.sendPush(alert.push),
  };
  // Independent delivery: failure of one channel must not stop the others.
  const names = Object.keys(work);
  const results = await Promise.allSettled(names.map((name) => Promise.resolve().then(work[name])));
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result.status === 'rejected') deps.warn('[coin-owner-alert] ' + names[i] + ' delivery failed');
    else if (names[i] === 'push' && (result.value?.skipped || !result.value?.sent || result.value?.failed)) {
      deps.warn('[coin-owner-alert] push unavailable or partially delivered');
    }
  }
  return { skipped: false, email: results[1].status, backOffice: results[0].status, push: results[2].status };
}

// Register the work with Vercel before returning the success response; in a
// non-serverless host with no waitUntil context, await it safely instead.
// Do not reject the already-committed payment because of an alert failure.
async function scheduleCoinPurchaseAlert(settled, deps) {
  if (settled?.alreadyCredited !== false || settled.order?.status !== 'CREDITED') return;
  const work = Promise.resolve().then(() => dispatchCoinPurchaseAlert(settled, deps))
    .catch(() => { deps.warn('[coin-owner-alert] alert processing failed'); });
  try { deps.waitUntil(work); } catch (_) { await work; }
}

module.exports = { buildCoinPurchaseAlert, dispatchCoinPurchaseAlert, scheduleCoinPurchaseAlert };
