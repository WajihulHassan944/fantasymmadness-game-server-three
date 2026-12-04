'use strict';
// FANTASY MMADNESS — 14 global outreach engines (definitions only; no network, no sends).
// Each engine runs independently: its own discovery queries, contact preferences,
// email template, batch size and schedule lock. Engines 13 and 14 have priority.

const SITE = 'https://www.fantasymmadness.com';
const FOUNDER_PAGE = 'https://www.fantasymmadness.com/founder';

// Corporate sponsorship packages (Engine 13). Prices are USD; no audience or reach figures
// are promised anywhere in outreach copy.
const SPONSORSHIP_PACKAGES = Object.freeze([
  Object.freeze({ id: 'website-30', price: '$500', name: '30 days of website exposure' }),
  Object.freeze({ id: 'featured-fight-30', price: '$1,000', name: 'Featured fight sponsorship plus 30 days of website exposure' }),
  Object.freeze({ id: 'cross-sport-30', price: '$2,500', name: '30-day cross-sport campaign' }),
  Object.freeze({ id: 'custom-30', price: '$5,000', name: 'Customized 30-day corporate partnership' }),
  Object.freeze({ id: 'premium', price: '$10,000+', name: 'Premium customized campaigns' }),
  Object.freeze({ id: 'term', price: 'Custom', name: 'Quarterly and annual corporate partnerships' }),
]);

// Engine 13 searches every commercial industry. The named industries come first.
const SPONSOR_INDUSTRIES = Object.freeze([
  'footwear', 'luxury fashion', 'watches', 'automotive', 'aviation', 'banking', 'insurance',
  'technology', 'telecommunications', 'beverages', 'hospitality', 'retail',
  'sports nutrition', 'fitness', 'consumer electronics', 'gaming hardware', 'apparel', 'energy drinks',
  'spirits and beer', 'fintech and payments', 'real estate', 'logistics', 'travel', 'quick service restaurants',
  'personal care and grooming', 'health and wellness', 'motorcycles', 'tires and auto parts', 'sports recovery products',
  'law firms', 'construction', 'energy', 'cryptocurrency exchanges', 'streaming and media', 'education',
]);

// Countries rotated through discovery queries so every engine searches worldwide.
const REGIONS = Object.freeze(['United States', 'United Kingdom', 'Canada', 'Mexico', 'Brazil', 'Australia', 'Ireland', 'Germany', 'France', 'Spain', 'Italy', 'Netherlands', 'Japan', 'Philippines', 'Thailand', 'South Africa', 'Nigeria', 'United Arab Emirates', 'Saudi Arabia', 'New Zealand', 'Puerto Rico', 'Argentina', 'Poland', 'Sweden']);
const SPORTS = Object.freeze(['MMA', 'boxing', 'kickboxing', 'bare knuckle', 'pro wrestling']);

// Preferred mailbox local parts, best first, per engine. A published address on the
// organization's own domain is required (see growth-outreach-contacts.js).
const ROLE = {
  sponsor: ['sponsorship', 'sponsorships', 'sponsors', 'partnerships', 'partners', 'partner', 'brandpartnerships', 'marketing', 'brand', 'media', 'press', 'pr', 'business', 'bd', 'info', 'hello', 'contact'],
  business: ['partnerships', 'partners', 'business', 'bd', 'marketing', 'info', 'hello', 'contact', 'office', 'admin'],
  media: ['tips', 'news', 'editor', 'editorial', 'press', 'media', 'contact', 'info', 'hello'],
  invest: ['pitch', 'pitches', 'submissions', 'deals', 'invest', 'info', 'hello', 'contact'],
};

const ENGINES = Object.freeze([
  { id: 1, slug: 'gyms', name: 'Combat sports gyms', priority: 3, roles: ROLE.business, allowFreemail: true,
    queries: ['MMA gym', 'boxing gym', 'muay thai gym', 'kickboxing gym', 'Brazilian jiu-jitsu and MMA academy', 'wrestling training school'] },
  { id: 2, slug: 'promoters', name: 'Fight promoters', priority: 2, roles: ROLE.business, allowFreemail: true,
    queries: ['boxing promotions company', 'MMA promotion', 'kickboxing promotion', 'bare knuckle fighting promotion', 'independent pro wrestling promotion'] },
  { id: 3, slug: 'media', name: 'Media and publishers', priority: 3, roles: ROLE.media,
    queries: ['MMA news website', 'boxing news publication', 'combat sports magazine', 'pro wrestling news site', 'fight sports blog'] },
  { id: 4, slug: 'venues', name: 'Sports bars and venues', priority: 3, roles: ROLE.business, allowFreemail: true,
    queries: ['sports bar that shows UFC fights', 'bar showing boxing pay-per-view', 'fight night watch party venue', 'sports bar and grill franchise', 'event venue for fight nights'] },
  { id: 5, slug: 'fighters', name: 'Fighters, trainers and managers', priority: 3, roles: ROLE.business, allowFreemail: true,
    queries: ['MMA fighter management company', 'boxing manager agency', 'combat sports athlete management', 'professional boxing trainer official site', 'pro wrestler booking contact'] },
  { id: 6, slug: 'equipment', name: 'Equipment and apparel', priority: 2, roles: ROLE.sponsor,
    queries: ['boxing gloves brand', 'MMA apparel brand', 'fight shorts brand', 'combat sports equipment manufacturer', 'fight gear store'] },
  { id: 7, slug: 'sports-tech', name: 'Sports technology', priority: 3, roles: ROLE.business,
    queries: ['sports data company', 'sports analytics startup', 'fan engagement platform', 'athlete performance wearable', 'sports streaming technology company'] },
  { id: 8, slug: 'broadcasters', name: 'Broadcasters and streaming services', priority: 3, roles: ROLE.business,
    queries: ['combat sports streaming service', 'boxing broadcaster', 'MMA streaming platform', 'pay-per-view fight streaming', 'sports TV network fight programming'] },
  { id: 9, slug: 'podcasts', name: 'Combat sports podcasts', priority: 3, roles: ROLE.media, allowFreemail: true, podcastTerms: ['MMA podcast', 'boxing podcast', 'UFC podcast', 'kickboxing podcast', 'bare knuckle podcast', 'pro wrestling podcast', 'combat sports podcast', 'fight podcast'],
    queries: ['MMA podcast', 'boxing podcast', 'pro wrestling podcast'] },
  { id: 10, slug: 'fantasy-gaming', name: 'Fantasy sports and gaming companies', priority: 3, roles: ROLE.business,
    queries: ['fantasy sports company', 'daily fantasy sports platform', 'sports gaming app', 'sports video game publisher', 'skill gaming platform'] },
  { id: 11, slug: 'federations', name: 'Federations and sanctioning bodies', priority: 3, roles: ROLE.business,
    queries: ['boxing sanctioning body', 'amateur MMA federation', 'kickboxing federation', 'muay thai association', 'athletic commission combat sports'] },
  { id: 12, slug: 'investors', name: 'Investors and venture capital', priority: 2, roles: ROLE.invest,
    queries: ['sports technology venture capital', 'sports and entertainment investment fund', 'fan engagement startup investor', 'gaming venture capital fund', 'seed fund consumer sports apps'] },
  { id: 13, slug: 'corporate-sponsors', name: 'Corporate sponsorships and NIL partnerships', priority: 1, roles: ROLE.sponsor, industries: SPONSOR_INDUSTRIES,
    queries: SPONSOR_INDUSTRIES.map((i) => `${i} company sponsorship partnerships`) },
  { id: 14, slug: 'sponsorship-agencies', name: 'Commission-based sponsorship sales agencies', priority: 1, roles: ROLE.business,
    queries: ['sports sponsorship sales agency', 'commission based sponsorship sales', 'sponsorship broker sports', 'sports marketing agency sponsorship sales', 'independent sponsorship sales representative', 'NIL marketing agency', 'event sponsorship agency'] },
].map((e) => Object.freeze({ ...e, roles: Object.freeze([...e.roles]), queries: Object.freeze([...e.queries]) })));

const BY_SLUG = new Map(ENGINES.map((e) => [e.slug, e]));
const BY_ID = new Map(ENGINES.map((e) => [e.id, e]));
function engine(ref) { const e = typeof ref === 'number' ? BY_ID.get(ref) : BY_SLUG.get(String(ref)); if (!e) throw Error('unknown_engine'); return e; }
// Engines in priority order (13 and 14 first).
const ordered = () => [...ENGINES].sort((a, b) => a.priority - b.priority || b.id - a.id);

// Rotating discovery query for a given engine and run counter: query x region (x sport for generic ones).
function discoveryQuery(e, counter) {
  const n = Math.max(0, Number(counter) || 0);
  const q = e.queries[n % e.queries.length];
  const region = REGIONS[Math.floor(n / e.queries.length) % REGIONS.length];
  return `${q} ${region}`;
}

module.exports = { ENGINES, SPONSORSHIP_PACKAGES, SPONSOR_INDUSTRIES, REGIONS, SPORTS, SITE, FOUNDER_PAGE, engine, ordered, discoveryQuery };
