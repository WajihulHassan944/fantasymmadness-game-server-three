# Global outreach — 14 engines: activation guide

Code: `growth-outreach-*.js` (production Growth service). Console page: **Global Outreach**.
Nothing is sent until every step in section B is done **and** a batch is approved (or an engine's automatic sending is switched on by the owner).

## A. What it does
| Step | Detail |
|---|---|
| Discover | All 14 engines run at the same time every 15 minutes, each with its own lock, so one engine's failure never stops the others. Sources: the starting list in `growth-outreach-seeds.js` (231 organizations: 128 corporate sponsors, 15 agencies, the rest across Engines 1–12), Apple Podcasts (Engine 9), and web search worldwide when `GROWTH_SEARCH_API_KEY` is set. |
| Verify | A contact is used only if the organization **publishes it on its own website** (homepage, contact, partnerships, sponsorship, press, media or about page), it is on the organization's own domain, it is not a no-reply/legal/careers mailbox, the domain has mail servers (MX), and it is not on the opt-out list. robots.txt is respected. No addresses are guessed. |
| De-duplicate | One first email per address, ever. One organization domain is contacted at most once per 30 days across all engines. Contacts shared by two engines go to the higher-priority engine (13 and 14 first). |
| Queue | Batches of up to 100 per engine, waiting for owner approval. |
| Send | Approved emails go out through the existing business mailbox (CONTACT@fantasymmadnesscom.com), highest priority first, within the daily limit (default 100/day, 25 per 15-minute run). |
| Opt-out | Every email has a one-click unsubscribe link and the business postal address. Opt-outs use the existing shared do-not-contact list and are checked again right before each send. |
| Follow-up | One follow-up after 5 days of silence. Never after a reply, bounce or opt-out. |
| Responses | Replies, bounces and opt-outs: recorded from the console, from the unsubscribe link (automatic), or by a mailbox forwarder posting to `/api/growth/outreach/responses`. |
| Safety | Existing Emergency stop halts sending. Outreach has its own Pause. Interrupted sends are never retried automatically. All history is kept. |

## B. Settings on the production Growth project (Vercel → Settings → Environment Variables → Production)
| Variable | Value | Required |
|---|---|---|
| `GROWTH_OUTREACH_POSTAL_ADDRESS` | Business mailing address (street or PO box, city, state, ZIP, country) | **Yes** — required by US anti-spam law; sending stays off without it |
| `GROWTH_OUTREACH_SENDING_ENABLED` | `true` | **Yes**, to send |
| `GROWTH_SEARCH_API_KEY` | Brave Search API key (api.search.brave.com) | Recommended — without it engines only use the starting list and podcasts |
| `GROWTH_OUTREACH_INGEST_SECRET` | 40+ random characters | Optional — for automatic reply/bounce forwarding |
| `GROWTH_OUTREACH_DAILY_CAP` | default `100` (max 400) | Optional |
| `GROWTH_OUTREACH_BATCH_SIZE` | default `100` | Optional |
| `GROWTH_OUTREACH_RESTRICTED_TLDS` | default `de,at` (countries that require prior consent for business email) | Optional |

Then:
1. Redeploy the production Growth project from this branch (or after merging it).
2. Re-apply the production route on the Growth host so the new paths are forwarded: `growth-production-routing.js` (`productionRoute`) now includes `/api/growth/internal/outreach`, `/api/growth/outreach/responses` and `/api/growth/admin/outreach/*`.
3. The worker's `vercel.json` adds the cron `/api/growth/internal/outreach` every 15 minutes.
4. Open **Growth Engine → Global Outreach**, check the first batch with **Review emails**, then **Approve & send this batch**.

## C. Rollback
- Stop sending now: **Pause outreach** in the console, or **Emergency stop Growth**, or set `GROWTH_OUTREACH_SENDING_ENABLED=false`.
- Remove: redeploy the previous commit. Outreach uses its own collections (`outreach_*`) and the existing do-not-contact list; nothing else is changed.
