'use strict';
// Plain-text outreach emails for the 14 engines.
// Rules: honest subject lines; no audience, reach, earnings or ROI figures; the business
// identity, website, founder page, postal address and a working one-click unsubscribe link
// appear in every message (CAN-SPAM / PECR / CASL style requirements).
const { SPONSORSHIP_PACKAGES, SITE, FOUNDER_PAGE } = require('./growth-outreach-engines');

const clean = (s, n = 120) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const PACKAGES = SPONSORSHIP_PACKAGES.map((p) => `  • ${p.price} — ${p.name}`).join('\n');
const ABOUT = 'FANTASY MMADNESS is a fantasy platform for combat sports — MMA, boxing, kickboxing, bare knuckle and pro wrestling — where fans make fight picks and compete in leagues.';

const COPY = {
  1: (o) => ({ subject: `Fantasy fight leagues for ${o} members`, body: [`I'm reaching out to ${o} because gyms are where fight fans live. ${ABOUT}`, 'We would like to set up a free gym league for your members and offer your gym a tracked affiliate link so you can share fight nights with your community. Terms are shared in writing before anything starts.', 'Would you be open to a short call this week?'] }),
  2: (o) => ({ subject: `Fantasy contests for ${o} fight cards`, body: [`${ABOUT}`, `We would like to build fantasy contests around ${o} events, with links back to your ticket and stream pages, so fans have another reason to follow your cards from the first bout to the main event.`, 'Could we send you a one-page outline for your next event?'] }),
  3: (o) => ({ subject: 'Story idea: fantasy leagues for combat sports', body: [`${ABOUT}`, `If it fits ${o}'s coverage, we can share background on how fans are using fantasy picks across five combat sports, plus founder availability for comment.`, 'Happy to send details or answer questions by email.'] }),
  4: (o) => ({ subject: `Fight-night fantasy leagues at ${o}`, body: [`${ABOUT}`, `We would like to offer ${o} a free venue league for fight nights: guests make picks during the card, and the venue gets a tracked link and QR code to promote the event. Terms are shared in writing before anything starts.`, 'Would a short call this week work?'] }),
  5: (o) => ({ subject: 'Affiliate partnership with FANTASY MMADNESS', body: [`${ABOUT}`, `We run a fighter and trainer affiliate program: a personal league, a tracked link and QR code, and promotional posters for your fights. We'd like to invite ${o} to take a look. Terms are shared in writing; no earnings are promised.`, 'Can we send over the details?'] }),
  6: (o) => ({ subject: `${o} x FANTASY MMADNESS — fight-night sponsorship`, body: [`${ABOUT}`, `Combat sports fans are exactly who buys fight gear. We'd like to offer ${o} a sponsorship on our fight pages, with packages from $500 for 30 days of website exposure up to custom campaigns:`, PACKAGES, 'Would you like a short proposal?'] }),
  7: (o) => ({ subject: 'Partnership: combat sports fantasy platform', body: [`${ABOUT}`, `We are exploring data, integration and co-marketing partnerships and think ${o} could be a fit.`, 'Would you be open to a 20-minute introduction?'] }),
  8: (o) => ({ subject: `Second-screen fantasy contests for ${o} fight broadcasts`, body: [`${ABOUT}`, `We'd like to discuss second-screen fantasy contests built around fights that ${o} carries — picks before and during the card, with links back to your stream.`, 'Could we set up a short call?'] }),
  9: (o) => ({ subject: `Guest or partnership idea for ${o}`, body: [`I came across ${o} while researching combat sports shows. ${ABOUT}`, 'We would be glad to join as a guest, sponsor a segment, or set up a free listener league with a tracked link for your audience. Terms are shared in writing before anything starts.', 'Would any of that interest you?'] }),
  10: (o) => ({ subject: `Combat sports fantasy — partnership with ${o}`, body: [`${ABOUT}`, `We'd like to explore a content, integration or cross-promotion partnership with ${o} focused on combat sports.`, 'Would you be open to an introductory call?'] }),
  11: (o) => ({ subject: `Fan engagement partnership with ${o}`, body: [`${ABOUT}`, `We would like to support ${o} sanctioned events with fan fantasy contests that link back to official results and rankings.`, 'Could we send you a brief outline?'] }),
  12: (o) => ({ subject: 'FANTASY MMADNESS — investment introduction', body: [`${ABOUT}`, `The platform is live across five combat sports with an affiliate program for fighters and gyms. We're speaking with investors who focus on sports, gaming and fan engagement, and ${o} came up as a strong fit.`, `The founder's background and the product are at ${FOUNDER_PAGE}. Would you be open to an introductory call?`] }),
  13: (o) => ({ subject: `${o} x FANTASY MMADNESS — sponsorship opportunity`, body: [`${ABOUT}`, `We're offering corporate sponsorships across five combat sports, and we think ${o} would be a strong fit with fight fans. Packages:`, PACKAGES, 'Sponsorships run on rolling 30-day terms, so you can start any time. I can send a one-page proposal tailored to your brand — would that be useful?'] }),
  14: (o) => ({ subject: 'Nonexclusive commission partnership — combat sports sponsorships', body: [`${ABOUT}`, `We're looking for sponsorship sales partners and would like to invite ${o} on a nonexclusive, commission-only basis — no upfront fees. You'd sell our corporate packages to your brand clients and earn a commission on sponsorships you close. Commission terms are agreed in writing before any work starts.`, 'Current packages:', PACKAGES, 'Would you be open to a short call to discuss?'] }),
};

// -> { subject, text }
function renderOutreachEmail({ engineId, orgName, unsubscribeUrl, postalAddress, followup = false }) {
  const copy = COPY[engineId];
  if (!copy) throw Error('unknown_engine');
  if (!/^https:\/\/\S+$/.test(String(unsubscribeUrl || ''))) throw Error('unsubscribe_link_required');
  if (clean(postalAddress, 300).length < 10) throw Error('postal_address_required');
  const org = clean(orgName, 80) || 'your team';
  const { subject, body } = copy(org);
  const lines = followup
    ? [`Hello ${org} team,`, `Following up on my note about ${subject.replace(/^Re:\s*/i, '')}. Is there someone else I should speak with?`, 'If this is not relevant, reply "no thanks" or use the link below and we won\'t contact you again.']
    : [`Hello ${org} team,`, ...body];
  const text = [
    ...lines, '',
    'Kelly Davis', 'Founder, FANTASY MMADNESS', SITE, `Founder: ${FOUNDER_PAGE}`, '',
    `FANTASY MMADNESS, ${clean(postalAddress, 300)}`,
    `You received this one-time business inquiry because this address is published on ${org}'s website. Unsubscribe: ${unsubscribeUrl}`,
  ].join('\n\n').replace(/\n\n\n+/g, '\n\n');
  return { subject: clean(followup ? `Re: ${subject}` : subject, 140), text };
}

module.exports = { renderOutreachEmail, COPY };
