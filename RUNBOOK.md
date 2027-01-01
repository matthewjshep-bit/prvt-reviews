# Offer Generator — Go-Live Runbook

Three deployables, in dependency order: cardgen (Render/Docker), ghl-broker
(Render/Node), messaging-app (Netlify). One GHL wiring step at the end.

Current live hosts (dashboard-configured, auto-deploy on push to `main`):

- cardgen  → `https://prvt-reviews.onrender.com` (internal; broker-to-cardgen only)
- broker   → `https://offers.shepflips.com` (agent-facing) and
  `https://deals.shepflips.com` (investor-facing) — **the same Render service
  under two custom domains**; see "Two hostnames, one broker" below
- frontend → `https://app.shepflips.com` on Netlify (repo-root `netlify.toml`,
  base `messaging-app`; the Netlify UI "Base directory" must stay EMPTY for that
  toml to be read)

The original `.onrender.com` hostnames stay attached to their services
permanently. Every offer PDF link written into a GHL contact field, every note
body, and every dataroom link already texted to an investor is absolute on the
old host — leaving those domains connected is what keeps them resolving. Do not
remove them.

### Two hostnames, one broker

One Render service answers on both names; `PUBLIC_BASE_URL` and
`DATAROOM_BASE_URL` decide only which name gets *printed* into a link:

| Env var | Hostname | What it names |
|---|---|---|
| `PUBLIC_BASE_URL` | `offers.shepflips.com` | offer doc URLs, webhook targets |
| `DATAROOM_BASE_URL` | `deals.shepflips.com` | `/d/<token>`, teasers, `deals.json` deal + photo URLs |

`DATAROOM_BASE_URL` falls back to `PUBLIC_BASE_URL`, so a single-domain setup
still works with only the first one set.

---

## Step 1 — cardgen (render service)

Render → Web Service → Docker (the Dockerfile installs the fonts — required).
No env is required for the offer-document path (the broker stores the files).

Sanity: `GET /` → `ok`.

## Step 2 — ghl-broker

Render → Web Service → Node (`npm install && npm start` in `ghl-broker/`).

Env (see `ghl-broker/.env.example` for the full annotated list):

```
GHL_TOKEN=pit-...                 # Private Integration token
GHL_LOCATION_ID=...               # single-tenant guard
CARD_SERVICE_URL=https://prvt-reviews.onrender.com
PUBLIC_BASE_URL=https://offers.shepflips.com    # agent-facing links
DATAROOM_BASE_URL=https://deals.shepflips.com   # investor-facing links
DATABASE_URL=postgres://...       # Render Postgres; schema auto-applies on boot
# Object store (S3 protocol) — REQUIRED for property videos; nothing else needs
# it. A walkthrough is hundreds of MB and streams from the bucket through the
# broker's token-gated routes, so the bucket stays PRIVATE.
#
# Supabase Storage (the project this account already has):
#   1. Storage → New bucket → name it deal-videos, leave it private.
#   2. Project Settings → Storage → S3 Connection: turn it on, copy the Endpoint
#      and Region shown there, then "New access key" → copy the id and secret.
#   3. Set these on the Render service and let it redeploy:
S3_ENDPOINT=https://<project-ref>.supabase.co/storage/v1/s3
S3_REGION=<the region shown next to the endpoint, e.g. us-west-1>
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_BUCKET=deal-videos
#   4. Deploy check: the boot log prints "object store ok: deal-videos @ https://…".
#      "configured but not answering" means a typo above — the message says which.
#
# The free plan's 50 MB per-file limit does not matter: the broker stores each
# video as 8 MB objects and stitches them on playback. What the free plan does
# cap is the TOTAL — about 1 GB stored and 5 GB served per month — so roughly
# five walkthroughs, watched a couple of dozen times. Watch Storage → Usage;
# Pro lifts both by two orders of magnitude.
#
# Cloudflare R2 works the same way through R2_ACCOUNT_ID + R2_ACCESS_KEY_ID +
# R2_SECRET_ACCESS_KEY + R2_BUCKET (the endpoint is derived). R2_PUBLIC_BASE is
# separate and optional: set it and generated documents move from Postgres to
# the bucket under that hostname; leave it unset and they stay where they are.
# R2_PUBLIC_BASE is the hostname on every offer PDF an agent opens — connect a
# custom domain (docs.shepflips.com) to the bucket and keep the old one attached
# so already-issued document URLs keep resolving.
APP_ORIGIN=https://app.shepflips.com     # frontend origin (cross-origin CORS)
# CARD_SENDS_ENABLED=true         # leave unset until you want live SMS sends
# OFFER_COUNTERED_TAG / OFFER_NO_RESPONSE_TAG / OFFER_PASSED_TAG / OFFER_WE_PASSED_TAG — offer-outcome
# tags mirrored onto the agent contact; defaults are fine unless a GHL workflow
# already owns those names.
DATAROOM_FEED_LOCATIONS=          # locations allowed to publish a PUBLIC deals feed
# DATAROOM_FEED_TTL_MS=60000      # server memo for that feed; leave unset
```

`DATAROOM_BASE_URL` matters more than the rest: the public deals feed builds
absolute deal and photo URLs from it, so if it points at a hostname that no
longer resolves, the marketing site renders cards with dead links and broken
images. Check it resolves before relying on the feed.

`APP_ORIGIN` is comma-separated for CORS, but only its **first** entry is
written into the `offer_app_link` deep link on each contact. Put the canonical
console origin first; list any others (an old Netlify URL kept alive during a
cutover, the standalone Agent Outreach site) after it.

Token scopes: `contacts.readonly`, `contacts.write`,
`locations/customFields.readonly`, `locations/customFields.write`,
`conversations.write`, `conversations/message.write`, plus
`conversations.readonly` — required for Reports → Activity's calls and texts
and for the bot to read a thread before replying
— and `workflows.readonly`, which only fills the "add to a GHL workflow"
picker on Automation → Bot replies (the action itself needs just
`contacts.write`; without the scope you can paste a workflow id).

Sanity: `GET /` → `offer broker ok @ <commit> db=pg schema=ok` (`db=file` or
`schema=failed` is the thing to fix first; see "The tick" under Conversation
AI), then
`POST /api/offers/calculate` with `{"location_id":"...","inputs":{"askingPrice":200000}}`.

### Publishing the deals board to a public website

`GET /d/deals.json?location_id=<id>` serves the location's board as JSON, so an
external marketing site (shepflips.com) can render the cards in its own brand
instead of iframing the dataroom — which is impossible anyway, since every
dataroom response sends `X-Frame-Options: DENY`.

It is **off for every location by default**. Two gates must both pass or it
answers 404, deliberately indistinguishable from an unknown location:

1. The location id appears in `DATAROOM_FEED_LOCATIONS` (comma-separated). This
   gate exists because the broker is multi-tenant and the feed is keyed on a
   location id rather than a 256-bit token — without it, any tenant's board
   would be readable by anyone who learned their id.
2. The location's portfolio dataroom is `status: active`. That is the publish
   switch: revoking the portfolio room takes the board off the website, and the
   site degrades to its link-out on its own.

Verify after deploy — the third command must print `0`, and the `url` from the
first must be on `deals.shepflips.com`, never the offers host:

```bash
DEALS=https://deals.shepflips.com
curl -s  "$DEALS/d/deals.json?location_id=$LOC" | jq '.count, .deals[0].url, .deals[0].photo.url'
curl -sI "$DEALS/d/deals.json?location_id=$LOC" | grep -i 'access-control\|cache-control'
curl -s  "$DEALS/d/deals.json?location_id=$LOC" | grep -ci 'notes\|comps\|assignmentFee'
```

**Closed deals** come from the same endpoint with `&status=closed`, for a
"deals we've done" section. Same two gates, same cache and CORS. A deal is on
it when its room is listed and its deal stage is `closed` (fell-through deals
never are), newest close first. Each card carries only `id, address, beds,
baths, sqft, yearBuilt, kind, photo, closedAt, status` — **no price, ARV,
rehab, spread or headline, and no link**, because on a sold house those publish
what we made. The photo is served from `/d/sold/<roomId>/photo/<id>/thumb`
(the teaser photo path dies with the deal) and only while the room's public
photos are on. Unlisting the room takes a closed deal off the site. Only deals
that had a buyer package built can appear; any other `status` is a 400.

```bash
curl -s "$DEALS/d/deals.json?location_id=$LOC&status=closed" | jq '.count, .deals[0]'
```

The feed's cards link to each deal's **public teaser** (`/d/deal/<roomId>`), a
tokenless page showing only the room's `publicSections` (toggled in the deal's
Dataroom modal; documents and the fee breakdown are locked off server-side).
The full package still travels only by share/personal link — the feed carries
no tokens at all.

Three things to know once it's live:

- **The feed and the teaser write nothing.** No view counts, no access-log
  rows — both URLs are public, so every homepage visitor and every crawler
  would bury the log the operator reads. Real interest shows up when a visitor
  asks for their personal link (the teaser's closing card tells them how).
- **`GET /api/datarooms/portfolio` `views` goes flat.** It counts opens of the
  portfolio HTML page, and the website no longer sends anyone through it. Use
  the site's own analytics for "did anyone look at the board".
- **The share link stays out of the feed on purpose.** If it ever shows up in
  `deals.json`, that's a regression — the test suite pins this.
- **The price follows the deal; nothing else does.** A room's snapshot is
  frozen at build time, but contract price / assignment fee / assignment
  contract are re-pushed whenever the Deals tab saves new terms, and levelled
  again when the operator opens the room. Comps, scope, photos and notes still
  wait for **Refresh from the offer** — so a room can honestly show last
  week's comps at this morning's price, and never the reverse.

## Saving an offer: it saves as you type (2026-10-23)

The editor has no save buttons. Matt found five of them confusing (Save
draft, Update draft, Create offer, Save changes, Save as new offer), and one
address kept collecting rows. Now whatever you type saves itself, Send is
the way out, and the Status menu is for triage. Timing and decisions live in
`messaging-app/src/offer-autosave.js`; the editor is `NewOffer.jsx`.

**One row per house.** `shared/current-offer.js` `rowOnHouse` finds the row
a house already has for that agent (its current offer, else its newest
draft; house number + street, give or take the suffix, so the shorthand
"4410 N Mullen" is "4410 N Mullen St"). A New offer on that house opens the
row instead of starting a second. It does this straight away when the form
holds only a contact and an address, and with an "Open it" button once you've
typed numbers of your own. `POST /api/offers/draft` checks the same thing
server-side and answers `{ offer, reused: true }` without writing. A
half-typed draft the form made for a near-miss address is deleted when the
address lands on the real house.

**What a save is:**

- **A blank form** becomes a draft once it names a house and holds a figure,
  comps or a scope. A contact and an address alone are a look, not work. Until
  then the line under the title says what it still needs, never "Saved"
  (2026-12-16).
- **A draft** saves onto itself (`POST /draft` with its id). A row the bot
  moved past draft before anyone priced it (countered, passed, we passed) has
  no paper, so it is a draft here too, and it opens from its draft workspace
  (`restoredSnap`). It used to open blank, and the first edit saved the blank
  over its address and comps. The broker also refuses to blank an address a
  row already has: a `POST /draft` with no address answers the row unchanged
  (`kept: "address"`), and what you typed saves once the address is back
  (2026-12-16).
- **An offer with paper** saves live (`PUT /api/offers/:id` with
  `live: true`): the letter, the agent's link and the bot's number follow
  what you type, as Save changes used to. Matt chose this over holding them
  until Send. Typing must not spam the CRM, so:
  - a sitting (15 minutes) is one `revisions[]` entry, from where you
    started to where you stopped;
  - the `agent_deal_history` line is written once per sitting;
  - leaving the editor sends `final: true`, which writes the last number if
    the ledger is behind (`historyBehind` in the response).
- **Comps and rehab work that doesn't change the letter** is
  `PATCH /:id/workspace`, as before.

Nothing saves until you touch the form. These are not edits:

- settings arriving and the letter terms reseeding,
- a prefilled address,
- the panes echoing their restored state.

The first thing you change is an edit, even when the terms were reseeded just
before it (`createLetterWatch`). Until 2026-12-16 that first change was taken
for the reseed: the form said "Saved", nothing was, and Send went out at the
old number.

So opening an offer to look at it never re-renders its letter. The one
exception: comps captured off Zillow save untouched, because they exist
nowhere else.

**Send** on a draft calls `POST /api/offers/:id/publish { form }` first. It
turns the draft into the offer **on the same row**, a create in every way
the CRM sees:

- paper rendered,
- `last_offer_*` fields, note, tag, "we offered",
- status "not sent".

Then the send window opens. If the letter can't be made, the bar above Send
says "Not sent" and why. On a held auto-underwrite, **Let the bot send
it** does the same with `handToBot: true` and runs the `onOfferCreated`
handoff, which floats the number or sends on a clean run. Plain Send never
hands it to the bot, which would float the number you're about to send. A
second publish of the same row answers 409.

Close the send window without sending and the offer is priced and nothing went
out, so the float timer texts our number by itself `floatAfterHours` after it
was priced (`timerMoves`; the same on main). That text goes by itself only when
sending is on and our number is on the list that sends itself (the
`mechanismStatuses` float, the same read as Scheduled & sent). Otherwise the
Offers row keeps its button (Review and send, or Send) and says "Not sent. The
bot writes our number in a text today, and that text waits for you to send it."
(`markFloatWaits` in `offers-list.js` marks the row; who sends it is not
changed), and Automation's "Texts a price that has sat unsent" says Waits for
you, as "Texts our number before the written offer" does (2026-12-16 walk).

**Repairs are one number you type (2026-12-16).** The rehab checklist, its
photo scan and the Auto-underwrite button came off the form. The form shows
the range for a house that size under the field. The first Send on a comps
offer waits for a repair number, and 0 counts; an offer priced by a number you
typed yourself doesn't. An offer that already carries an itemized list keeps
it, and every save sends it back unchanged, so the scope-of-work PDF, the
agent page and the deal page still have it. The form shows it read-only as
"Itemized repairs on file", says so when your number is more than 10% away
from it, and can remove it. The words are in `offer-form-lines.js`. The
bot's own pricing still builds a scope (`shared/rehab-scope.js`). An old
offer's light / medium / heavy level (`snapshot.rehab.bucket`) goes back with
a save while the repairs are still its amount; once you retype them a save
drops it, so buyer texts don't describe work by a level that no longer fits
(`savedRehab`).

**What the form prices (2026-12-16 walk).** With automatic pricing off it
shows no cash offer until you type an ARV or your own number: the agent's
asking price no longer stands in for a blank ARV. Load comps and the Bricked.ai
lookup say "Paid lookup" beside the button. Under the offer's stack the form
says the percentage the text to the agent will give ("about 70% of ARV, less
the work": our offer plus repairs, never our fee, `mathSentence`), since the
stack's own percentage is before the fee. An offer the app only found and a
person priced says "priced by hand" in the pane and the offer window, never
"priced automatically" (`pricedBy` in `OfferDetailModal.jsx`).

**The send window is one screen (2026-12-16, `SendModal.jsx`).** It opens on
the message and the letter as they'll go. It runs the server's dry run on
opening and again after each change, and Send unlocks only when that check
matches what's on screen. With `CARD_SENDS_ENABLED` off it says "Sending is
turned off" before you press anything. After a send it says so and closes; a
channel that failed stays up to be read. Escape asks before it drops a message
you typed, and only closes the top window (`Dialog.jsx`).

`PUT /:id` still revises an offer in place, with the same id and document
keys and the `?v=` stamp on every URL. What a save deliberately does **not**
touch:

- the status and its history,
- the send ledger,
- the deal,
- any PSA, purchase contract or assignment already generated.

The response lists paperwork that now quotes the old price, so it can be
regenerated on purpose. GHL notes are append-only, so a revision never adds
one.

**Every window shows the same offer** (`messaging-app/src/offer-sync.js`).
Each write in `api.js` announces `{ id, contactId, updatedAt }`, both to its
own window and over `BroadcastChannel("shepflips-offers")`. These listen:

- the pane's offer side (`useOfferSide`),
- the pane's list of the contact's offers,
- the Offers table,
- the editor.

An editor on the same row reopens on what the other window saved when
nothing here is waiting to save; otherwise it shows "Load it". The console
is served from two hosts, and a channel can't cross origins, so views also
re-read on window focus and every 20s while visible.

Two windows reloaded each other in a loop on the first build: each mount's
pane echo saved. That's why pane reports save only when their content moved.

**New offer from a contact opens on the whole address.** The GHL
shorthand field holds the street only ("4410 N Mullen"). `GET
/api/offers/contacts/:id` returns `address`, finished by
`auto-underwrite.js` `fullAddressFor`:

1. a full address we already hold on that street (prior offers, listings,
   events, outreach),
2. else the contact's city, or their outreach county,
3. confirmed by the geocoder at street-address precision, whose match
   carries the ZIP.

The geocoder gets 4 seconds. The editor falls back to the custom field.

Old duplicates aren't merged automatically. `node
scripts/report-house-duplicates.mjs` (Render Shell) lists houses with more
than one row per agent and changes nothing.

### A sent offer's price moves only when you say so (2026-11-09)

The engine sent 254k. Opening it to fix a term re-priced the letter to 300k
on the first keystroke (audit UWM-03). The editor rebuilt the form from the
saved workspace, which holds our comps' ARV and the bare scope with no
override, and priced it at today's settings (75%, the 30k fee) instead of
what the engine used (70%, the 15k fee, the override at its open). Three
things changed:

- **The editor reopens a row with paper at what priced its letter.**
  `offer-autosave.js` `restoredInputs` takes the figures from `calc.inputs`,
  the override included, over the workspace's. `pricedSettings` takes the
  price settings from `calc.settings`: the mode, the percentages, the carry,
  the repair multipliers and the fee. What the letter prints besides the
  price (its rows, letterhead and expiry) is today's. `editorSettings` stacks
  today's settings, then those, then
  what you set on the offer. A draft or a blank form opens as before, and so
  does an income or land row, which is priced from its deal.
- **A save that raises a sent offer waits for you.** `PUT /api/offers/:id`
  runs the numbers before it renders anything. When the result is above the
  ceiling it answers 409 `{ needsConfirm: "raise", from, to }` and writes
  nothing, unless the body carries `confirmRaise`. The ceiling is the highest
  of what the agent was last sent, the engine's walk-away on a live engine
  offer, and the number the letter is at now (`shared/offer-raise.js`): a
  raise you confirmed is the letter until it goes out, so fixing a term on it
  before you send doesn't ask again. "Last sent" is the amount in effect at the
  newest send that went, read off `revisions[]`. A send ends a typing
  sitting on that ledger, so the number that went out mid-sitting stays on
  it. With no send on the ledger
  (marked sent by hand, floated) it is today's number. An offer that never
  went out has no ceiling. The editor keeps what you typed, stops retrying,
  and shows "This raises a sent offer from X to Y: confirm?" with **Confirm
  the raise**. The next edit tries again, so bringing the number back down
  saves without a confirm. While a raise waits, **Send** waits too: the
  save never happened, so the letter is still the old one. It says "Not
  sent: this raises a sent offer from X to Y" until you confirm or come back
  down (`sendWaitsLine`). The placeholders on the price settings show what
  the offer went out at, not today's.
- **A deal's letter is the contract price.** A save on an offer with a
  `deal` pins `priceOverride` to `deal.contractPrice`, so the letter and the
  agent's link never move off it. The figures you typed are kept beside it.
  When the screen comes out at another number, the editor says "Under
  contract: the letter stays at the contract price".
- **A held engine draft opens on the engine's numbers.** When the engine run
  puts `draft.engine` (`{ grade, arv, rehab, rehabWhy, open, walkAway,
  triage, reasons }`) on a held draft's form copy, the editor opens it on the
  engine's ARV and rehab (the age floor, not the bare scope) and shows
  "Earlier automatic estimate: $238,000" above the offer tabs, with "Grade B ·
  open 238k · walk-away 249k · repairs 62k (…)" under Details. When the engine marked it `over_theirs` (its walk-away far
  over the seller's number, so its ARV is likely high), the draft opens on
  the lower of the engine's ARV and our own comps ARV. The price stays
  yours to set. **Use it** beside the number (2026-12-10) puts
  the engine's number in the offer amount: grade B's lower open when B is
  live, else the engine's open. It fills the field only; it saves like
  anything you type and sends nothing. Your first save writes
  `engineApplied` on the form copy, so reopening keeps what you typed.
  Without `draft.engine` nothing changes.

Offer saves as you type still holds. Terms, the expiry and a lower number
save on the pause, as before.

DB note: the schema (`ghl-broker/schema.pg.sql`) is applied idempotently on
boot. Tables from the pre-overhaul card-studio era are left untouched; the file
ends with a commented `drop` block to run manually when that history is no
longer needed.

## Luxury lots — a teardown priced for a builder (2026-11-23)

The fourth way to price an offer, beside comps, income and land
(`shared/underwrite-model.js`). In a high-end pocket builders buy old houses on
big lots, tear them down and build $3M+ homes. Lots are scarce, so a builder
pays close to full value off-market. The seller would pay about 8% to list. We
offer the lot value less that, so they net the same with no showings, and a
builder takes the contract at about the lot value. The spread is the seller's
avoided selling costs.

- **Pick it:** the editor's Property type row has a **Luxury lot** toggle on
  Single family (the Deals modal has the same checkbox). It sets
  `asset.lane = "luxury"` on the offer and prices by the `lot` model
  (`shared/lot-underwrite.js`). Still a single-family house to every feed, so
  the lane is on the asset, not a type of its own. Since 2026-12-08 (Matt: "a
  way to tag or indicate an offer as luxury … dont see this the companion or
  app") a **+ Luxury lot** pill beside the offer's address does the same in one
  click, in the companion's Offer tab (and Today's pane) and in the Offers
  page's offer window (`LuxuryLotToggle.jsx`, `PATCH /api/offers/:id/asset`).
  On, it reads **Luxury lot ✓** and the offer moves to Luxury → Offers; click
  it again to take it out. Shown only on a house or an offer with no kind yet.
  Nothing sends and the number isn't touched. Taking it out does not stick on a
  contact tagged `lot-owner`/`lot-pocket-*`: the next editor save stamps the
  lane back (below).
- **The math:** lot value = the median sold price of the teardowns you enter
  (same pocket, lot in the band, built before the cutoff). Offer = lot value ×
  (1 − selling costs). A builder's agent fee, when there is one, comes out of
  the spread, not the offer. A spread under the minimum ($75k default) doesn't
  price; lower the minimum or pass.
- **Warnings, not blocks:** a house big or new enough that a remodel might
  compete, a lot outside the comps' band, a main road or corner, already
  listed with price cuts.
- **The letter** shows lot value and the selling costs the seller keeps, never
  the spread or the assign price. The float, SendModal and agent page show no
  math on it (`offerMath` is null), as for land.
- **Buyers:** a luxury lot goes to the buyers who build, like land
  (`goesToBuilders` in `shared/asset-type.js`): a buy box that says land, or
  the new-construction tag. The blast text reads "teardown lot" with the lot
  and the year built, no ARV or rehab. The pre-contract check warns when the
  price is above the lot value.
- **Hand-priced**, so the counter band, the requote and the auto-underwrite
  leave it alone (`pricedByHand`). Nothing sends on its own. Washington: REET
  is the seller's either way and creates no spread; the 8% is commission plus
  non-REET closing.

Built the same day: the lot finder below (pockets, parcels, skip trace, owner
texts behind `OWNER_SMS_ENABLED`, and the builders who buy there).

**Every luxury offer runs through the Luxury page** (Matt, 2026-11-23). A house
belongs to the lane when its contact is a homeowner the lot finder texted
(tag `lot-owner` / `lot-pocket-*`), or when it sits inside an enabled pocket,
big and old enough (`pocketFor` in `shared/lot-finder.js`; `luxuryLaneFor` in
`ghl-broker/auto-underwrite.js`). Then:
- the auto-underwrite holds it before comps or a photo scan are bought, with a
  `luxury lot — …` reason (`lotHold`) and the lane stamped on the draft, so no
  flip math ever runs on it, not even a fill run;
- the nightly held sweep leaves it as yours (`triageHeldUnderwrite` → `yours`):
  never passed, never a read asked of the agent. Only the house being over
  for us closes it (they unsubscribed, the bot is off, a closed GHL
  opportunity, they or we passed, they said it's sold). Silence never does:
  until 2026-12-10 (audit LX-5) the 14-day "held and nothing since" check ran
  first and passed a warm owner's lot draft;
- any save of an offer on such a house (the editor, a re-quote) stamps
  `asset.lane = "luxury"` whoever made it, so Luxury → Sellers lists it (under
  **All luxury offers**), its deal sits on Deals under the Luxury switch, and the
  lot analyzer opens it. The editor reads the
  lane off the row whoever stamped it (a held draft is stamped by
  `underwrite`), so a held lot opens in the lot analyzer, not on comps; comps
  only once the lane is turned off on it (2026-11-24). A held lot's draft also
  saves `model: "lot"`, the luxury pick and a lot deal with the lot's size,
  year built and house size (`lotDealFromSubject`); comps and the number stay
  Matt's.
- **Prefill, for Matt only** (2026-11-24): the lot analyzer opens with the
  lot's own facts, and offers the sold teardowns the pocket's weekly scan read
  (kept on the `lotFinderPulls` cursor as `teardowns[pocketId]`, served by
  `GET /api/lot-finder/teardowns?lat&lng` for the pocket around the house) as
  **suggestions with Add**: none is counted until he adds it, and none of it
  reaches the bot or a text.

## The lot finder — parcels → skip trace → owner texts, and the builders who buy there (2026-11-23)

Luxury → **Lot finder** (titled Lots before 2026-12-16). The luxury teardown lane's front end, on the Gatekeepers
pattern: its own tables, its own tags, a daily job gated like the conversation
audit, drafts that wait for Matt, and a reply the bot never answers. Matt:
"automate this entire thing from finding properties to skiptrace to sending
text", on the acquisition side and the disposition side. Rules in
`shared/lot-finder.js`; the day in `ghl-broker/lot-finder.js`; API
`/api/lot-finder` (`routes/lot-finder.js`); settings in `settings.lotFinder`
(saved through PATCH `/api/offers/settings`).

**The page** (2026-12-16) opens with one status card (builder search, owner
texts, Test run, Run now, and a line only for what is off), then one line per
neighborhood (the code says pocket) with Edit, then closed Advanced and Owners
found. Save sends only what changed on the page (`lotFinderChanges`), never
`focus`.

**A pocket** is a circle around an address: lots at least `lotSqftMin` (10,000 sqft to
start; Suggest sets the real band off the builders' lots), built before `yearBuiltMax` (1980), owned `yearsOwnedMin` years (5),
and the price band the first text names (`bandLo`–`bandHi`). **Suggest from
Zillow** fills it from two sold searches through the Apify scraper
(`scanPocketZillow`): the new builds that sold nearby (built in the last 3
years, over $1M: the builders' exits, with their lots) and the older houses
that sold in the same box; the lot band is the new builds' lots, the cutoff
the newest teardown that sold inside it rounded up to the decade, the price
band the middle half of what those teardowns went for (`suggestPocket`). Check
the numbers before switching a pocket on.

**Each weekday at 10am** (`maybeRunLotFinder`, cursor `lotFinder`, stale retry,
4 tries), for every pocket that's on:

1. **Parcels** (weekly per pocket, cursor `lotFinderPulls`), from
   `lotFinder.parcelSource`:
   - **`county` (default; Matt, 2026-11-30: RealEstateAPI "is too expensive,
     $1,500 a month")** — King County's free data, `ghl-broker/county-parcels.js`
     + `shared/county-parcels.js`. The parcel map
     (`KingCo_PropertyInfo/MapServer/2`: address, `LOTSQFT`, `APPRLNDVAL`,
     present use) inside the circle, then the assessor's weekly files at
     `aqua.kingcounty.gov/extranet/assessor/`: Residential Building (year
     built), Real Property Sales (every deed, buyer and seller by name) and
     Real Property Account (`EXTR_RPAcct_NoName`: the mailing address). Every
     due pocket shares one read of each file; the files are unzipped as they
     download (Node's https, not fetch) and only the pocket's parcel lines are
     parsed (the deeds file is 650 MB of text: nothing is held whole). **The
     read runs in its own process** (`county-parcels-worker.mjs`, heap capped
     at 192 MB, lowest CPU priority, stopped after 25 min): on 2026-11-30 the
     first dry run inside the broker was followed by 90 seconds of 502s. **At
     most `countyPocketsPerRun` pockets a run (2)**, never-read first, then the
     oldest; the rest show "waiting its turn". The circle is read by parcel ID
     (its IDs, then 500 parcels a request), never by the map's paging, which
     returned short and empty pages that day; an empty or short answer is
     asked again (4 tries) and one that stays short is an error on the pocket. **Owner** = the buyer on the newest
     deed; **owned since** = the newest real purchase (a quit claim, executor's,
     personal rep's or fiduciary deed doesn't restart the clock); **traced
     name** = the owner, or for a trust/LLC the person who deeded it in (or who
     bought it just before). City, county, school, club, church and association
     owners are dropped. Two pocket cuts apply only here: `landValueMin` (the
     assessor's land value; 0 = none) and `towns` (keep only these towns,
     blank = all; "Woodway town only", "Mercer Island, not Renton"). **An owner
     already in `lot_owners` — any pocket, either source — is matched by
     street and left alone**, so overlapping circles and the earlier
     RealEstateAPI pulls are never traced or texted twice. A pocket whose
     center isn't in King County is skipped ("outside King County: no free
     parcel source there yet"): Snohomish's parcel layer has owner and mailing
     address but no year built, so Woodway waits. A dry run reads the county
     (free) and reports `would`; it writes nothing. Checked 2026-11-30 against
     RealEstateAPI's Medina pull: 317 of its 321 owners found, 101 more, owner
     agreeing on 296 of 317 (half the rest were the API's typos).
   - **`realestateapi`** — the paid PropertySearch (the comps key,
     `compsApiKey`) with `property_type SFR, year_built_max, lot_size_min,
     years_owned_min` inside the circle.

   Either way → `lot_owners` rows (owner of record, mailing address, year
   built, lot, last sale). A re-pull never undoes a trace or an import.
2. **Builders** (weekly, same pass, needs the Apify token): the new builds
   that sold → `lot_builders` rows: the exit price and date, the lot, the lot
   buy before it off the page's sale history (`salesFromDetail`: the sale a
   year or more earlier and well under the exit), the builder the description
   names (`builderName`) and the listing agent on the page (`zillowAgentFrom`).
   **The builder's own contact, never the agent's** (`ghl-broker/builder-contacts.js`;
   Matt, 2026-11-23: "we want the builder who bought it, not the agent who
   helped them… make sure this doesn't happen again"): the method's P1 and
   P3. A named builder is looked up in the WA contractor registry (L&I,
   `data.wa.gov/resource/m8qx-ubtq`, free: phone + principal). An unnamed
   build's entity comes off the county's last-3-years sales layer
   (`KingCo_PropertyInfo/MapServer/3`: seller of the new build, buyer of the
   lot), then the registry. A one-off LLC the registry doesn't know goes to
   **the house's building permit** (`permitContractor`, free; 2026-12-03):
   the parcel (`MapServer/2`, PIN + town), the town's permits on
   MyBuildingPermit (`permitsearch.mybuildingpermit.com/PermitDetails/PermitsForParcelData/<town>/<pin>`;
   towns in `PERMIT_TOWNS`: Bellevue 1, Kirkland 5, Mercer Island 6, King
   County 20, …), the newest permit that builds a house (`newHousePermit`:
   "build new single family", "DEMO/REBUILD … SFR"; never the electrical,
   sewer, ADU or demolition permits), its general contractor among the
   permit's people (`PeopleData/<permit>/<town>`, `generalContractor`: a
   contractor that isn't a trade), then that contractor's phone in the
   registry by license number, else by name (initials spaced: "R K K
   CONSTRUCTION"). Seattle, Medina, Clyde Hill, Hunts Point and Yarrow Point
   run their own portals; Kirkland is listed but answered no permits on
   2026-12-03. Only then the skip trace on the LLC's mailing address (5
   credits, counted against `traceDailyCap`). `doc.builderContact = { entity, phone, principal, source }`
   (`source`: `lni`, `county`, `permit`, `trace`);
   `doc.builderExit` is the county's record of the builder's own sale when a
   later resale would otherwise read as the exit. Up to 300 lookups a run,
   new rows first. **A row looked up before the permit step that still has
   no number gets one second look** (`doc.permitCheckedAt` marks it), with
   no skip trace; a second look that finds nothing keeps the first one's
   company. The
   listing agent stays on the row as a reference (`doc.agent`) and is never
   imported or texted as a buyer. The agents imported on the first pass are
   retired on the next run: builder tags off, `lot-listing-agent` on.
   **Builders from county deeds** (`lotFinder.countyBuilders`, off by
   default; Lot finder → Advanced checkbox; 2026-12-03): the same weekly pass also reads
   every sale in the pocket's circle off the county's sales layer, joined to
   the parcels (`ghl-broker/county-builders.js` `scanPocketCounty`, free),
   and keeps the builders (`shared/county-builders.js` `countyBuilderRows`).
   A **lot buy** (`doc.kind = "lot_buy"`) is a company buying at about the
   land's value (house gone since, or a builder's name and a price near the
   land) or a parcel that sold again for 1.5×. A **new build**
   (`doc.kind = "new_build"`) is a company selling well over the land's
   value after buying it cheaper or under a builder's name. Trusts, banks,
   relocation, title and public owners are never builders. One row per
   parcel, `builderKey = kc:<pin>`, `doc.via = "county"`, the entity as
   `doc.builder`, so the contact chain above starts with it. A house a
   Zillow row already has is skipped (`countyStreet`). A dry run counts
   (`countyBuilders.would`) and writes nothing. Discovery only: the rows
   import like any builder row, by their own number, and only when imports
   are on; an imported one also carries `dispo-source-county-deeds`. The
   first read (2026-12-03): Clyde Hill 87 builder rows (43 lot buys),
   Laurelhurst 47; across the ten King County pockets the deeds named 255
   builder groups the Zillow rows never had. On the Buyers tab a lot buy
   shows "building now" and counts as "lots bought, not sold yet".
3. **Skip trace** (`traceDailyCap` a day, default 25, never on a dry run;
   the builder lookups' traces count toward the same cap, on the cursor's
   `traces` count, so a second run the same day can't start it again;
   2026-12-05):
   Tracerfy's instant lookup (`TRACERFY_API_KEY`, or `tracerfyApiKey` in
   Settings; about 5 credits = 10¢ a hit, a miss free), a person by name, an
   entity by the address. Kept: cells only, not on a do-not-call list, from
   someone who isn't a litigator (`reachable`). Everything else is
   `no_phone` with the reason. **Cells on the do-not-call list**
   (`lotFinder.textDncCells`, off by default; Luxury → Lot finder → Advanced checkbox; Matt,
   2026-12-09: "we're soliciting to buy the property"): on, an owner whose own
   top cell is on the list is textable too, in the batch scrub and the instant
   lookup alike, and the phone row carries `dnc: true`. Owners already
   `no_phone` for the list alone come back as `traced` on the next run with
   the number already found, no new trace (`dncRequalify`; a dry run counts
   `wouldRequalify`). A litigator and a landline on top stay out either way.
   On 2026-12-09, 1,054 of the 1,470 `no_phone` owners had been dropped for
   the list.
4. **Into GHL** (`dailyNew` owners a day): tags `lot-owner`,
   `lot-pocket-<id>`; the builders (their own number only) tagged `investor`,
   `builder`, `dispo-type-new-construction`, `dispo-source-builder-exits`,
   `dispo-source-<lni|county|trace>`, `lot-pocket-<id>` and `dispo-city-<city>`,
   contact = the principal, company = the entity. Someone already
   in GHL as an agent or a buyer is left as they are. A builder's number
   that GHL already has as an agent (the routing's agent tags,
   `lot-listing-agent`, a brokerage email: `agentNotBuyer`) is never tagged a
   builder: the row is `skipped`, "already in GHL as an agent (…)"
   (2026-12-05). A buyer already in the book still gets the builder tags.
   Dry unless `OUTREACH_IMPORTS_ENABLED`, like every import.
5. **Texts**: the first text names the street and the neighborhood, never a
   number (Matt, 2026-11-23: no price band in the first text; eight variants,
   `OPEN_TEXTS`: who we are, the builders we work with, the address, one soft ask);
   one follow-up `followUpDays` after the first actually went
   (`lot_owner_sent`, never the draft); then nothing (`nextOwnerStep`). House
   rules hold: no dollar sign, one question, no "following up"; a text that
   trips `voiceFlags` waits with the reason. Never "investor" and never
   "local investor" (the first 49, 2026-11-23: every text with that phrase
   was carrier-blocked, 15 of 16; every text without it delivered, 31 of 31);
   `carrierFlags` holds any lot text with a we-buy-houses word. **A first text
   the carrier blocked goes once more** in another clean variant
   (`delivery-watch.js queueLotOwnerRetry`, claimed once per owner, never the
   variant that bounced), scheduled the way the lane sends; the follow-up
   clock runs from the retry's send, not the bounced one. A draft **schedules itself only
   when** `autoSend` is on, `CARD_SENDS_ENABLED` is set **and**
   `OWNER_SMS_ENABLED` is set; otherwise it waits in the outbox with the
   reason on the row.
   **Zillow's number in the follow-up** (`lotFinder.quoteZestimate`, off by
   default; Luxury → Lot finder → Advanced checkbox; Matt, 2026-12-10): on, before the texts the
   run asks Zillow (the Apify detail actor, `fetchZestimates`, runs of 40, four
   at once, 20 minutes at most) for the Zestimate of each owner whose
   follow-up is due and who has a county land value, and keeps it on the row
   (`zestimate`, `zestimateAt`; asked again after 30 days). The follow-up
   quotes it (`FOLLOW_QUOTE_TEXTS`: "Zillow has it around 1.5M, and we can
   likely pay close to that") **only when the Zestimate is at or under 90% of
   the county's assessed land value** (`zestimateQuote`, rounded to 10k, no
   dollar sign); otherwise, with no land value (the RealEstateAPI rows), or
   when the number would push the text past 160 characters, the plain
   follow-up goes. The first text never carries a number. The run result's
   `zestimates` says how many were asked, found and quoted.

**Replies — the bot knows the lane** (Matt, 2026-11-23: "act/work accordingly").
A contact tagged `lot-owner` / `lot-pocket-*` talks to the agent-side bot
wearing the **owner playbook** (party `agent`, `partySource lot_owner`, lane
`owner`; `OWNER_PLAYBOOK` in `shared/lot-finder.js`, Matt's own words added
from Luxury → Lot finder): a homeowner, not an agent; we work with builders and
say so; only the lot and what they need, never the roof or the kitchen; the
price is Matt's (never a number, a range or a band; Matt prices every lot), the
eight percent a listing would cost them, the Zestimate line, a number from
them is a counter not a no; privacy, certainty, a couple of months after closing; no
"cash", no assign/fee words, no "other fixers". The listing-agent blocks that
don't fit are left out of the system prompt (`buildSystemPrompt({ lane })`),
the range-only float and the "a person prices it" line are off for them, and
the agent instructions (buy box, focus rule) are replaced. **The reply waits
for Matt** (`decideAutoSend` code `owner_lane`) unless `lotFinder.bot` is
`send`; `off` hands the thread off with no draft. The conversation audit never
sends it as a holding reply, at 7pm or by day (`releaseForAudit`,
`releasableHeld`; 2026-12-05). Every inbound from one writes
`lot_owner_replied` (with the street our first text was about, never their
words), which ends the finder's texts. Since the Desk is retired, Matt hears
it in **Slack `#needs-matt`** (`owner_answered`, an @-mention: first name, the
street, "answered — call"; one ping a person a Pacific day however many texts
they send; a `gatekeeper_replied` is the same post, `gatekeeper_answered`), and
Luxury → Sellers lists them (the leads by stage, the rest under **Answered,
not a lead**) until Matt has made
them a lot offer (`hasLotOffer`: a number of his, an offer he sent, or a pass
he made himself; 2026-12-05). The bot filing their own number as "countered",
or their "no" as "passed", leaves them on the list. The strip this was first
drawn as is gone (2026-12-16): the list is Sellers itself, and the **Luxury
chip** in the header counts the sellers who need something from us today.
The broker keeps the list a few minutes per location (`cachedAnsweredOwners`,
3 min): opening the app takes that copy for the pill, coming into Luxury
reads it fresh (`?fresh=1`), and it reads six owners at a time. Each owner says what
they said when the record already holds it (`ownerSaid`, off the offers the
list reads anyway): **said no** (the bot's pass), **named $2.4M** (the bot's
counter), or **called**; nothing when it doesn't know, so read the thread.
A "no" filed before their newest answer doesn't count: an owner who said no
weeks ago and wrote back since shows no gist. A number they named still
stands, so a counter filed before their newest answer reads **named $2.4M
earlier** ("called; named $2.4M earlier" when that newest answer was a call).
Their words are never stored for it. The gist only appears when the
conversation has filed something on a luxury-lot offer for them, or they
called: most owners who answer have no offer on file, so most chips show no
gist for now (2026-12-10: 47 of 48 showed none, the one that did a call).
Reading the thread is still the normal case. The list still stops at the newest 50 from 60 days; past that the
count reads **50+** and the strip says "up to N more answered earlier"
(`GET /api/lot-finder/answered` → `{ owners, more }`; `more` isn't checked
for a lot offer, hence "up to"). "Worth way more than
that" is a reply, not a dead lead. **The bot never names or promises a
number to an owner** (2026-11-24): owners count as priced by hand for the
reply gate (`numberByHand` in `loadAgentContext` → `claimFacts`), so a draft
like "I'll have a number for you today" is flagged `NUMBER_TIME_FLAG` and
held; the agent-worded `MATT_PRICES_LINE` stays out of the owner prompt.

**Interested sellers** (Matt, 2026-12-14: "a better way to keep track of these
people who replied affirmatively in our luxury tab"). Each answer is read as it
arrives into a gist on its `lot_owner_replied` row (`data.read`, by plain
rules in `shared/seller-leads.js`, no model, never the words): **asked about
price**, **open to talking** or **not yet** makes the owner a lead; a no, a
wrong person, an auto-reply or anything unclear does not. Matt's stage, number,
follow-up day and note are `lot_owner_stage` events, so the history is kept;
there is no table. His stage stands until they answer again: a later no takes
them off, and a closed owner who writes back with interest returns. An owner
who opted out drops off; a lot offer of his shows as Offer out. Leads are read
over a year; the Luxury pill counts the ones still waiting on a number. Where
it shows: Luxury → Sellers, below (the board and strip it first had were
folded into that one list 2026-12-15).

A **builder** in front of a luxury-lot deal talks to the investor-side bot with
the **builder playbook** (lane `builder`, set when a deal in their context is a
lot: `buildInvestorContext`): the deal line reads "a teardown lot: N sqft,
zoned X, house built YYYY, coming down" instead of ARV and rehab; the pitch is
the envelope of what they just built; vacant-lot, backs-to and street questions
are answered from the record or handed to a person; assignment, agent fee,
earnest and dates are a person's. The investor auto-send rules apply as usual.

**Disposition.** A builder imported here is a buyer who builds in that city,
so a luxury-lot deal promoted in the pocket reaches them through the normal
blast (`goesToBuilders`, `buyerTypeFit`, `pickDealBuyers`). Every builder
the scan finds, imported or not, is listed on Luxury → Builders (below). The method's
opener for a hand text is `builderOpener`: "saw you sold X for Y, looks like
the lot ran Z, off-market lot of similar size a few blocks away at W, want the
package?"

**Builders first — reverse wholesale (Matt, 2026-12-01).** The lane's bet is
to learn what the builders who buy in a pocket want (lot size, pocket, price
band, view, zoning) and then go find the owners who match, so owner outreach
is paused: `lotFinder.focus` is `builders` by default, and only `both` brings
the owners back (Luxury → Lot finder → Owner texts → Turn on…, which asks
first with "Keep paused" as the default; `normalizeLotFinder` drops anything
else to `builders`). Resuming is refused from anywhere else (2026-12-16): the
PATCH answers 409 to `focus: "both"` over a pause unless the body also says
`ownersOn: true`, which only that button sends, and the Settings PUT keeps the
pause. An old tab that loaded before the pause can't undo it. While builders-only:
- the daily run reads the new builds, finds the builders (`builderContact`)
  and imports them as before; every pocket's parcel line reads `owners
  paused: builders first`, no parcel is pulled (county or paid), nobody is
  traced, no owner goes into GHL and no owner text is drafted;
- an owner text already **scheduled** goes back to a draft wearing
  `OWNERS_PAUSED_FLAG` (`shared/lot-finder.js ownerHolds` → `heldDraft` with
  its own words, not the lane breaker's) — on the run (`texts.paused` counts
  them; a dry run only counts) and at send time between runs (`broker.js
  heldKindsFor` merges `ownerHoldsFor` with the breaker's holds). Such a
  draft carries a flag, so when owner texts are turned back on it does **not**
  schedule itself again: Matt sends it by hand or lets it age out;
- the carrier retry of a blocked first text is skipped
  (`queueLotOwnerRetry` → `owner texts are paused: builders first`);
- an owner who already answered is untouched: the reply still drafts for Matt
  under `lotFinder.bot`, the Slack ping and the Sellers list still work.
The builder list itself (what each builder wants, where the list comes from)
is the next piece of work; the method is the next section. Where it shows:
Luxury → Builders, below.

### Luxury → Sellers and Builders: one list each (2026-12-15)

Matt, 2026-12-14: "open up Luxury and default to sellers… a separate page for
builders." Then 2026-12-15, after a UI audit: "efficient, effective, and
minimal… a way to associate offers, like our offer, to a seller." This
replaces the Interested sellers board, the Owners who answered strip and the
"Everyone else" list of 12-14, which were three views of the same people with
two sets of stage names.

- **The Luxury tabs are the heading** (Sellers, Builders; the Lot finder is a
  quiet link beside them, and luxury deals are on Deals with the rest since
  2026-12-16; `Workspace` in `Desk.jsx`): no title repeating the lit tab.
  `/luxury` opens on Sellers; the view keys stay `history` and `buyers`.
- **Sellers** (`LuxuryDirectory.jsx`, rules `shared/seller-leads.js`) is one
  table, grouped by stage, the column names said once: seller and what they
  said, **Stage**, **Our offer**, **Follow up**, **Note**. Stages: Talk to
  them · Needs our offer · Offer out · Under contract · Follow up later · Not
  a lead (`new` and `offered` keep their keys, so marks saved before still
  read). Saves are the same `lot_owner_stage` events through
  `POST /api/lot-finder/sellers/:contactId`; nothing is texted.
- **Add seller** (Matt, 2026-12-15: "a way to manually add sellers in the
  luxury lane to keep track of"; `AddSeller.jsx`, broker `addSeller`) puts
  anyone on the list: a contact picked from GHL, or a new person by name,
  phone or just the address, with a stage and a note. The list is keyed by GHL
  contact, so a new person is matched by phone or created there, and tagged
  `lot-owner` so a text from them is read as a homeowner's (an agent, buyer or
  gatekeeper keeps their own tags). Someone already listed, or opted out, is
  refused with the reason. With no phone there is nothing to match, so the
  same person added twice makes two contacts. Nothing is texted.
- **Our offer is tied to the seller** on the row: the number (typing one on
  someone waiting moves them to Offer out), the day it went (`priceAt`: the
  save that first carried that number, or the written offer's date), and the
  written offer for the same contact (`linkedOffer`): **Open offer · Sent**,
  **Finish draft offer**, or **Write offer**, which opens a new luxury offer
  for that contact. A contact who only has a written, priced offer out is
  listed as Offer out (Under contract once accepted) by `sellerBook`; the
  first save on them keeps that stage.
- **Answered, not a lead** is folded at the bottom: everyone else who answered
  (a no, a wrong person, nothing clear), with what they said and **Track** to
  bring one up as Needs our offer. **All luxury offers** under it opens the
  full offers table.
- **Lots** is sourcing only: the seller board and strip no longer repeat there.
- **Builders** (`BuilderDirectory.jsx`) keeps its neighborhoods, map and
  project records, with a **disposition stage** per builder: Not contacted ·
  Reach out · Talking · Wants lots · Sent a lot · Working a deal · Bought from
  us · Not a fit, and a note. The ones being worked list first
  (`orderBuilders`). A stage chip shows only when a builder is in that stage,
  and none show while everyone is Not contacted; **Working with us** is
  Talking through Bought. The stage and note are quiet until used. Stored in
  `luxury_tracker` through `GET/POST /api/luxury/tracker` (`routes/luxury.js`,
  builders only now; sellers have their timeline). **Full buyer book** opens
  the Dispositions book.

Every stage here is Matt's bookkeeping: nothing reads one to send, schedule or
price anything. The one thing a place on the Sellers list does is stop: the lot
finder drafts no first text or follow-up to anyone who has been put there by
hand, at any stage, even if it imports them later (`nextOwnerStep`).

### Luxury → Builders — who we can sell a lot to (2026-12-01, called Buyers until 2026-12-14)

Matt, 2026-12-01: "prioritize the buyers first, like the buyers and builders.
I want to be able to go into luxury and see basically all of our buyers and
their buy box for dispositions." So Luxury has this list as its own tab,
**Builders** since 2026-12-14 (`LUXURY_TABS` in `messaging-app/src/app-nav.js`;
`?view=buyers` anywhere opens it). It is the buyer list (`Dispositions.jsx`, `lane="luxury"`) with
no second copy of anything: the same rows off `GET /api/dispo/investors`, the
same tier tabs, filters, search, inline buy-box editor, In their words,
Sync and export. No Tag & blast bar: the lane is called, one buyer at a time
(2026-12-05; "The luxury lane is called, never mass-texted" under the buyer
check-in).

**Who is on it.** `luxuryBuyerFit` in `shared/luxury-buyers.js` (pure, tested)
lists the evidence a buyer builds or buys land, each shown as a chip on the
row:
- *sold a new build in a pocket* — a builder the lot finder imported
  (`dispo-source-builder-exits`);
- *builds* — the `builder` tag, a builder found off permits
  (`dispo-source-permits`), or `dispo-type-new-construction`
  (`markets.types`, as the ranker reads them);
- *buy box says land* — `buybox_property_types` includes land (the record's
  facts, or their words);
- *said new construction* / *said land* / *told us they're a builder* — the
  read's strategy or role (`investor_reads` fields).
Evidence is additive (a flipper who also builds stays); someone who said
mobile homes only is marked *won't take a lot* and left off, as
`buyerTypeFit` already leaves them off a lot deal. **Agents are left off
whatever the evidence** (Matt, 2026-12-01: "exclude the agents. We want only
people who actually buy properties: developers, builders"): `agentNotBuyer`
reads the lot finder's listing-agent reference (`lot-listing-agent`), the
`dispo-role-realtor` tag, the agent outreach batch tags, a bare agent /
realtor tag, a read whose role is agent-investor, or a brokerage name in the
company or email domain (Windermere, Compass, John L. Scott, Keller Williams,
Redfin, RE/MAX, Sotheby's, Coldwell Banker, eXp, Century 21, Berkshire
Hathaway, "realty", "real estate", "brokerage"). A builder at their own
construction company's domain is untouched. On the whole-book scope the row
is marked *an agent, not a buyer* with the reason. On 2026-12-01 this took
about ten of 348 off the list. **Builders & lot buyers**
is the default scope; **Whole book** shows everyone. Nothing here changes
who a lot deal is *sent* to: that stays `pickDealBuyers` with `land` (buys
land or new construction, `buyerTypeFit`), and Rank for a deal on this page
lists only luxury lots.

**The columns a lot buyer needs.** *Where they build*: the pockets off their
`lot-pocket-*` tags, then the cities and regions as on the book. *Buy box*:
the chips, then the box as a lot buyer reads it (`luxuryBuyBox`): the lot
they need (`buybox_lot_min`, or the read's lot minimum), the price band
(short: "$1.5M–$2.5M"), the kinds, what rules a lot out; the record's facts
first, their words where the record is silent; "no buy box yet: what lot,
where, what band" is the ask. *Built here*: what the finder has them selling
in a pocket (`builderExits` over `GET /api/lot-finder/builders`, joined on
the imported row's `contact_id`): "2 sold · last $3.4M (2026-05) · lots
9k–12k sqft · paid $1.2M–$1.5M for the lot". With no column picked the
builders with a sale here come first, newest sale first, then whoever we
heard from last (`luxuryOrder`).

**Under the table: builders found, not in the book yet** (`LuxuryBuyers.jsx`,
moved off the Lot finder, which is now the pockets and the owner texts): every
`lot_builders` row that isn't `imported`, newest sale first, with the build,
the exit, the lot, what the builder paid for it, the company and principal
where the lookup found them, and where it stands ("Found the company, no
number yet", "Listing agent retired; builder's own number still to find",
"Looking up the builder", "Skipped"). An imported builder is in the table
above with what they built. Nothing on the page imports, texts or tags on
its own.

**The same list on Buyers, by area, on a map (2026-12-03).** Matt: "go
into the dispositions list and filter for luxury buyers and be able to
filter by area… a map view… so that I can easily click and see where their
focus is." The buyer list (More → **Buyers**, `?view=book`; a
`?scope=luxury` link opens it filtered) has an **All buyers / Luxury buyers**
toggle (`scope`, kept in the URL); Luxury buyers is the same list as
Luxury → Builders, read the same way (`luxuryBuyerFit`, what each built, the builders
not in the book yet). In that view:
- **Any pocket** filters to the buyers tagged `lot-pocket-<id>`, beside
  region and city.
- **Table / Map of focus.** The map (`LuxuryBuyerMap.jsx`, rules in
  `shared/luxury-buyers.js` `buyerPlaces`) draws a circle per place a
  buyer focuses on: each lot-finder pocket they're tagged for (violet, at
  the pocket's center) and each city in their markets (blue, at the city's
  centroid in `wa-city-coords.js`), sized by how many of the buyers the
  other filters leave focus there. A buyer shows at every place; one with
  no pocket or mapped city is counted under the list, not drawn. Clicking a
  place lists its buyers (built there first, then tier, then score, with an
  "opted out of texts" mark) and narrows the table to it; clicking a name
  opens that buyer in the table, on the Opted out tab when they are.

### Building the builder list — where it comes from (research, 2026-12-01)

Ranked by cost and signal. Everything in the top three is free and already
reachable from the broker.

1. **King County's sales layer, joined to Parcels** (`KingCo_PropertyInfo/MapServer/3`:
   `PIN, SaleDate, SalePrice, buyername, Sellername, Principal_Use`; layer 2:
   `CTYNAME, LOTSQFT, KCA_ZONING, APPRLNDVAL, APPR_IMPR`; no key, 2,000 rows a
   page, `groupByFieldsForStatistics=buyername` works; refreshed about weekly).
   A **repeat buyer** = an entity that bought several big-lot houses in three
   years; a **teardown buy** = `APPR_IMPR / APPRLNDVAL < 0.35`; a **spec sale**
   = seller matching `LLC|HOMES|CONSTRUCTION|BUILD` on a house built in the
   last two years. This is a stronger source than the Zillow new-build scan
   the finder uses today (`scanPocketZillow`, Apify): it costs nothing and
   catches the buy, not only the exit. A first pass (lots ≥ 9,000 sqft, sales
   ≥ $1.5M, Eastside enclaves + west Bellevue + Kirkland + Seattle 98105/
   98112/98115/98199) named the repeat buyers Murray Franklyn Homes, MN Custom
   Homes, Everton Homes, DGR Development, Enfort Homes, JayMarc (Diamond/
   Sapphire/Ruby/Emerald LLCs), Mirikeen Homes, Helix Design Build, TPG Infill;
   repeat sellers of finished homes add Merit Homes, Design Built Homes, John
   Buchan Homes, William E Buchan, Straight Arrow Homes, RKK Construction,
   Seascape Homes, Seattle Residential Properties, SD Smith Custom Homes.
   Inside the five enclaves alone most $3M+ teardowns are bought by
   individuals or one-off LLCs, so entity resolution (3) is not optional.
2. **The assessor's weekly files** the county source already downloads
   (`Real Property Sales.zip`, `Residential Building.zip`,
   `info.kingcounty.gov/assessor/DataDownload`): the ten-year repeat-buyer view
   the three-year layer can't give, and year built for new-build sellers.
3. **WA L&I contractor registry + Secretary of State** to turn a project LLC
   into a company and a phone: `data.wa.gov` `m8qx-ubtq` (business, license,
   UBI, principal, phone, address) and `4xk5-x9j6` (principals by UBI, with
   start/end dates); CCFS (`ccfs.sos.wa.gov`) for governors and the registered
   agent, web only (the bulk extract was retired in 2024).
4. **NWMLS sold new construction** through an agent: the Builder field and
   New Construction flag catch builders who sell under one-off LLCs.
5. **Permits** confirm a pipeline but name few contractors: Seattle SDCI
   `76t5-zqzr` (`contractorcompanyname` blank on most $1.5M+ new builds);
   MyBuildingPermit.com covers Bellevue, Kirkland, Mercer Island (manual
   search by contractor license, no API; Bellevue's jurisdiction covers the
   enclaves for fire/utility only); Medina and Clyde Hill run their own
   portals. Skip Dodge, ConstructConnect and BuildZoom (commercial, paid).

**Directories:** MBAKS has no public searchable member list (Built Green's
participating-builder list at `builtgreen.net` is the usable part); Houzz is
the richest named directory (JayMarc, MN Custom, BDR Fine Homes, Steven D.
Smith, American Classic Homes, Isola; Thomas James Homes markets Bellevue/
Kirkland infill). Skip pure custom builders who build on the client's lot;
the buyer is the spec/production builder.

**Qualifying a builder (the buy-box call):** pockets and zips; lot size and
width; what they pay for a lot and the finished price they aim at (brokers'
rule of thumb: lot ≤ 35–40% of finished value); how fast they close; what
they bought and what they passed on lately and why; and the local killers —
Seattle's tree code (Ord. 126821, Tier 2 trees ≥ 24" DSH), Bellevue's 2024
tree code and critical-areas overlay, Mercer Island's 30% large-tree
retention, Medina's construction-activity permits. **A lot package** a
builder expects: title, survey, zoning / buildable envelope, critical areas
and tree status, utilities, geotech.

**Reaching them, and the law:** RCW 19.190.060 bars a commercial text to any
number assigned to a Washington resident, $500 a message, with no
business-line carve-out in the text, and the TCPA's autodialer rules apply to
any cell. So **no cold texts to builders through GHL**: call the L&I business
line or email the company (their sites and LinkedIn name acquisitions
people), and text only once they have replied. Cold-email benchmarks are
vendor claims (1–6% reply, several touches over three weeks); naming the
pocket and a real parcel is what gets an answer.

**Unverified on 2026-12-01:** Seattle's permit-contacts dataset id; who issues
building permits in Hunts Point and Yarrow Point; whether Medina's tree code
change was adopted; any magazine best-builder list.

**Switches, all off:** `lotFinder.enabled`, `lotFinder.dryRun` (true), `lotFinder.autoSend`,
`OWNER_SMS_ENABLED`; and `lotFinder.focus` is `builders` (owners paused) until Matt picks `both`. **Washington:** RCW 19.190.060 limits unsolicited
commercial texts to WA cell phones ($500 a message). Whether a "would you
sell?" text is commercial hasn't had an attorney's answer; `OWNER_SMS_ENABLED`
is where that decision lives, and it is Matt's. **Money:** each parcel pull
and each trace costs; a dry run spends nothing.

**Logs and results** carry counts and keys (`rapi:<id>`, `nb:<slug>`), never a
name, a phone or an address.

**Its own page in GHL** (Matt, 2026-11-23: "keep track of Luxury separately"):
add a Custom Menu Link to `https://<site>/luxury?location_id={{location.id}}`.
It opens on **Sellers**, with Builders and the Lot finder beside it, and its
New offer starts on the lot analyzer. The Lot finder and Builders live only
there (`?view=lots` and `?view=buyers` open them from any path). In GHL itself the tags segment the lane — `lot-owner`,
`lot-pocket-*`, `builder`, `dispo-source-builder-exits` — for smart lists; a
separate GHL pipeline waits until Matt creates one there, as with gatekeepers.

## Step 3 — messaging-app (frontend)

### One header: Offers · Deals, the rest under More (2026-11-23, simplified 2026-12-16, Luxury pill removed 2026-12-31)

The console is one shell (`OfferApp.jsx`), and `messaging-app/src/app-nav.js`
is its one list of pages: the menu, each page's heading and the browser tab
all read a page's name from it.

| Where | Page | `?view=` |
|---|---|---|
| Offers | every offer, by status and by type; a luxury lot too | `history` |
| Deals | every deal, both kinds (`/deals`) | `deals` |
| More → Buyers | the buyer list, and Import buyers | `book` |
| More → Sellers | lot owners who answered, each with our offer (`/luxury`) | `sellers` |
| More → Builders | who builds or buys lots (`/luxury`) | `buyers` |
| More → Lot finder | where the app looks for lots (`/luxury`) | `lots` |
| More → Automation | On & off · Scheduled & sent · Agent texts · Buyer texts · Bot replies | `advanced` · `followup` · `agents` · `investors` · `bot` |
| More → Reports | Activity · Results | `flow` · `line` |
| More → Settings | | `settings` |
| More → Side window for GoHighLevel | the companion window, below | `/contact` |

**The Luxury pill is gone (2026-12-31).** Matt, 12-30: "going to phase out the
luxury tab and just use the filters in offers". Luxury offers are on Offers
under its Luxury type filter. Sellers, Builders and the Lot finder are the same
pages as before, each its own item under More with a plain heading. An old
Luxury link (`/luxury` with no page named, or `/luxury?view=history`) opens
Offers with the Luxury filter on (`links.js movedTo` → `/?view=history&type=luxury`);
one that names Builders, the Lot finder, a new offer or `?offer_id=` opens what
it named. Sellers has a new key, `sellers`. New offer starts a lot offer when
pressed on one of the three lot pages, or on Offers filtered to Luxury;
anywhere else it starts an agent offer.

**New offer** is the header's button (`?view=new`). Attorneys, title & escrow
(`gatekeepers`) has no menu item: Agent texts links to it at the bottom.

- **A view key never changes, only its name**, and every old one still lands:
  `overview` and `outreach` open Agent texts, `controls` On & off,
  `conversation` Bot replies, `activity` Activity, `lessons` Results,
  `import`, `dispo` and `investors&scope=` Buyers. So do the old GHL menu
  links (`links.js movedTo`): `/autopilot`, `/reports`, `/agents`, `/dispo`,
  `/dashboard`. Each has a landing test in `app-nav.test.jsx`.
- **What a link opens** (`startOf`): `?contact=` or `?contact_id=` on its own
  (the app link saved on a GHL contact) opens that person's record;
  `?offer_id=` (the note on a GHL contact) opens that offer in the editor;
  `?offer=` opens it in the editor over the Offers list. The editor keeps `?offer_id=` in its
  address, so a reload or Back returns to the same offer. A page's own
  parameters stay behind when you leave it (`historyUrl`).
- **One notice** at the top of Offers, Deals and the three lot pages (`Notice.jsx`), there
  only when something is wrong: red for anything that costs business on any
  page (a rejected key, a stopped revenue job), and one amber line when that
  page's own automatic texts stopped themselves, with a link to Automation,
  where **Let it send again** is. While homeowners' texts are paused Luxury
  says nothing about a stopped owner text, and Automation shows no button for it.
- **Scheduled texts** (`MessagePreview.jsx`) is one button on Automation →
  Scheduled & sent since 2026-12-31 (it was beside the Offers and Luxury
  headings): the next automatic messages, every lane together, with the drafts
  the app is holding as a tab inside it. It says why none go out in
  Automation's words: **Paused** when automatic texts are paused, **Sending
  off** when sending is switched off on the server (`CARD_SENDS_ENABLED`).
  Automation → On & off's "N replies waiting for you" links there.
- Older sections here say **Today** or **the Desk** for a row that needs a
  person: that screen went on 2026-10-20. They also say **Offers → Needs you**,
  which went on 2026-12-31. Such a row is on Offers in its own tab with the
  reason on it, on its deal, or in GHL's Manual Actions ("No Today: who owns what").
- They also say Conversation AI, Dispositions, Autopilot → Agents, Investors,
  Advanced and Lots, and Reports → Flow, Line and Follow-up. Those are
  Automation → Bot replies, Buyers, Automation → Agent texts,
  Buyer texts and On & off, More → Lot finder, Reports → Activity and
  Results, and Automation → Scheduled & sent.
- Controls that went on 2026-12-16, which an older section may still name:
  the Offers table with its bulk bar and Full table, the Underwrites strip and
  its Retry, the editor's Auto-underwrite and Rehab pane (checklist, photo
  scan, Light / Medium / Heavy), the Single family only toggle on Deals, and
  the Line page's cards. Where a section names one, it says what it did then.
- **Bot replies** asks before a page change drops edits nobody saved.
- Sellers has no chip in the header since 2026-12-31 (it was the Luxury
  chip). The page still sorts the sellers who need something from us today
  first (`sellersWaiting`, `shared/seller-leads.js`), and owners whose answer
  nobody could place are in the fold under Sellers, first, as "N worth a read".
- Needs Matt on the rows: the Offers and Deals pages read
  `GET /api/dashboard/needs-matt` once on load (a cursor read, no GHL call)
  and put the reason on the row it is about. Offers has no tab for it since
  2026-12-31 ("The Offers page", below): the row says it in words.
- **One count in the header: Deals (2026-12-10, audit UX10-F1; Offers' chip
  removed 2026-12-31).** Offers has no chip: Matt, 12-30, "the red needs you
  is also annoying and duplicative". `shellNeedCounts` still works out an
  Offers number from the lists; nothing draws it. **Deals ·
  N** counts live deals waiting on you, each deal once: one a Needs Matt item
  marks (`needs[].dealIds`), one a buyer's reply is held on
  (`heldBuyerDeals`), one whose next step is yours (`dealsWaiting`). The rule
  is `shellNeedCounts` in `needs-view.js`. Luxury
  lots count on Deals, which shows both lanes, never on Offers, and a closed
  or fallen-through deal is never marked. The route says where each item lands (`where: { offers, deals }`,
  `shared/needs-where.js`), reads each listed agent's own rows (one indexed
  read apiece, never the whole book) and the deals once, and keeps the answer a minute a location (the shell polls it every
  three minutes a tab). Display only. Check:
  `GET /api/dashboard/needs-matt?fresh=1` → `needs[].where`, `heldReplies`,
  `heldBuyerDeals`, `dealsWaiting`.
- The companion window keeps its `/contact` address: the shell never
  rewrites it (the extension finds the companion tab by that path).
- It re-reads itself every three minutes while the tab shows (and on coming
  back to the tab): only the light `GET /api/offers?lean=1`, never the
  whole read, then What's next for at most five agents whose rows moved,
  one at a time (`offers-refresh.js`, `light-poll.js`).
- Under their counter in the offer pane: **Hold ours** puts the hold words
  (`GET /api/offers/:id/hold`, never above what we sent) in the reply box;
  **Meet…** opens our number's re-quote pre-filled halfway, never above
  their counter or the house's walk-away, and nothing changes until Re-quote;
  **Walk** marks we passed with a reason. None of them sends anything. Once a
  price is agreed they're gone: the pane shows Agreed instead.

Netlify auto-builds from `main` via the root `netlify.toml`. The API base
defaults to the live broker; override with `VITE_API_BASE` in Netlify env if
the broker URL ever changes.

Sanity: open `https://<site>/?location_id=<LOCATION>` — the New Offer screen
should load and contact search should return results.

## Step 4 — GHL wiring

1. Agency → Custom Menu Link → URL:
   `https://<netlify-site>/?location_id={{location.id}}` (iframe mode).
2. The first offer created auto-creates the contact custom fields
   (`last_offer_amount`, `last_offer_date`, `last_offer_doc_url`) and applies
   the `offer-created` tag — no manual field setup needed.

## Auto-underwrite (inbound text → offer)

### Visual comps: Grok Bot looks at the map (2026-12-28)

An agent names a house → the underwrite run (`auto-underwrite.js`, just before 1a, so it also fires while automatic pricing
is off) starts a visual job beside itself → the broker POSTs `{ job_id, address }` to a Grok Bot routine's webhook → the Bot
calls back through the connector (`/api/visual-underwrite/mcp`: `get_job`, `submit_comp`, `finish_job`) → our code checks
every comp → passed comps come out of `/comps/claim` as ticked violet pins. Nothing here texts, sends or approves a price, and
the Bot is never told who the agent is or what they said.

**Its ARV and rehab feed the offer.** `finish_job` takes `arv`, `rehab` and `rehab_notes`, runs them through the saved offer
formula (`calculateOffers`) and answers the Bot with the offer. `feedOffer` puts them on the house's draft as `draft.grok`: the
offer form opens on them, and the pane says "$X from Grok's numbers, not checked". A draft with an old price the app made takes them too, and the offer goes on
Grok's; never one a person has priced or started, a luxury lot, or a sent offer. The draft's `cashAmount` stays empty until a person saves the form or `grokOffers` sends it, so the
bot and the follow-ups still see a house with no price, whether or not automatic pricing is on.

- **Off by default.** Render env, all four needed: `VISUAL_UNDERWRITE_ENABLED=true`, `GROK_WEBHOOK_URL`, `GROK_WEBHOOK_KEY`,
  `GROK_CONNECTOR_KEY` (24+ characters, `openssl rand -hex 32`). `VISUAL_UNDERWRITE_DAILY_CAP` defaults to 5 a rolling day, 200 at most (a word or a blank is 0).
- **Every house, not just the ones the run reaches** (`startMissingVisuals`, every tick): each draft of the last 60 days, newest
  first, 3 open at a time; when one ends the next starts. Drafts a person priced or started and luxury lots get the run too, but nothing is written on them:
  the form shows Grok's numbers beside theirs. A house that comes up again on a new draft gets a fresh look (not twice in a
  day). A run that died is tried again after 6 hours, 3 tries a month. Skips income and land models. The daily cap and the
  pause after a block still hold.
- **A street with no town** (`complete-house.js`): "819 S Rose St" is finished on the draft from this agent's other addresses,
  else from the Census list of every such house in the state: the only one, or the only one in a town the agent works in.
  Anything less certain is left as typed, and waits for you to add the town.
- **Rules** (`shared/visual-underwrite.js`): 1 mile, sold within 360 days, same beds and baths, ±300 sqft, ±10 years, lot ±50%,
  same side of freeways, highways (any numbered route), rail and rivers. Different siding is noted, and an ordinary street in
  between doesn't count (Matt, 2026-12-29); `get_job` tells the Bot the same. Our own comps still count every main road. We place each address ourselves. A missing fact sends the comp to
  "to look at"; a missing lot or material is only noted. Remodeled sales are kept apart and never become pins.
- **Job statuses:** running → checking → `done` or `review`; or `blocked`, `failed`, `timed_out` (3 hours). One live job a house,
  not again by itself within a day. A CAPTCHA or login wall is `blocked`: the Bot stops, and nothing starts by itself for an hour.
  Then one house tries, the same way; blocked again, one more three hours later; blocked a third time, a day's wait. A run
  started after the block that comes back with comps ends it, and the sweep goes back to three at a time.
- **No screenshots yet.** The Bot's facts are its own reading; the pane says "No screenshot proof". Open the listing before
  you lean on a comp.
- The Bot's instructions and the setup steps: `docs/grok-visual-underwrite.md`.
- **One more look at houses already priced** (`grokOffers.redoBefore`, a time, set with `PATCH /api/offers/settings`): a run finished before it no longer
  counts, so the sweep sends each unsent house again, once. For when Grok's instructions change. Not luxury lots or mobile homes. The sweep takes
  open drafts first, then closed houses, then luxury lots.
- **Raising Grok's repairs** (`grokOffers.rehabPlus`, 0 to 100, Settings → Advanced → Automatic pricing): Grok counts only what the photos show, so its
  number goes up by that percent, and never under $60,000 (`liftRehab`). The job keeps what Grok said; the draft carries the raised number and `said`.
  Changing it reprices unsent drafts on the next tick. An offer that went out doesn't change.
- **An ARV with no repair number** (2026-12-29) gets the top of the medium rehab band for the size Grok read, never under $60,000
  (`withSizeRehab`), marked `rehabFrom: "size"`, with a note that nobody has seen the condition. No size: no number, as before.

### Every house an agent names gets a row (2026-12-28)

While pricing is by hand, a house with a street number that an agent names is a draft on Offers, whatever the text was about and
whatever the bot did with it. Three layers:

- **The reply agent** (`housesToLog`, `reply-agent.js`): after its own rules, any house left over. That covers a list inside a question,
  a lower-case street, "612, 628 and 1019 S Alder St", a listing link, a flyer, and a house the bot passed on or is still asking
  about. The house our own first text named counts once they call it a lead or type its
  address, and not when it is turnkey. Not a house they say sold, not after an opt-out.
- **The run** no longer ends with nothing when the thread passed on the house (`stopForThread`): it leaves the row.
- **The net** (`house-net.js`, every tick, cursor `houseNet`): agents' texts and emails older than 20 minutes, read from GHL; a house
  with no row gets one. Catches a text the bot never got. Once a house, so a row you delete stays deleted. By hand:
  `POST /api/offers/automations/houses/log { contactId, address }`.

Rows made this way carry `autoUnderwrite.logOnly` (`isLogOnly`, `shared/offer-status.js`) and **nobody is texted about them**: the bot's
book, the promise driver, the check-in clock, the nightly ask and the "we're out" note all skip them, and the bot asks and passes as if
the row weren't there. If the conversation takes the house up, the mark comes off and it is an ordinary Price it row. With automatic
pricing on, none of this runs.

### Automatic pricing: off, and you price every house (2026-12-16)

`settings.autoPricing: { enabled }`, Settings → Advanced → Automatic pricing, top row. **No key saved means off.** It is the one
switch over every price the machine makes; the mode, the engine, Bricked and the grade switches below matter only
while it is on. Read it through `autoPricingOn(saved)` / `machineMayPrice(saved, houseCameInAt)` / `underwriteMode(saved)`
(`"manual"` while off) in `shared/offer-calc.js`, never `autoUnderwriteMode` by itself.

**While it is off:**

- Every way into `startUnderwrite` (a text, the GHL webhook, the queue, a run a deploy killed, Tier 1, the retry route
  `/automations/underwrite/retry`, which no screen calls since 2026-12-16) ends as one "Price it" row: the agent, the address, their words, their asking price, and what they said it's
  worth and needs (`autoUnderwrite.theirArv`, `theirRepairs`, `theirAsk`, never in the form's own fields). No comps, photo scan,
  Bricked or model call, no cap spent, no key needed. A house already on the list keeps its one row ("already on your
  list to price"). With no address in the text or on the contact it is still asked for. Only the offer form's own lookup and
  the backtest (`fill`, `quiet`) still buy anything.
- **A number nobody checked doesn't leave.** `waitsForPerson(offer, saved)` (`shared/offer-status.js`): the machine made it, no
  person published, approved, pinned or revised it, and the agent hasn't been given it. A revision counts only when it moved the
  price, the ARV or the repairs (`revisionMovedNumber`): a save in the form that only fixed a letter term or removed the itemized
  list neither counts nor stamps `approved` on such a row (with automatic pricing on, no row waits, so a save approves as
  before). Asked by the letter and the float at
  the end of a run, the send retry, the four-hour timer, kept promises, the letter after a float, every unattended
  `sendOfferDocs`, `startProactive`, the outbox scheduler as a text leaves, and the bot's own book. The reason reads "waiting for
  you to approve the number". Approve it, or press Float or Send, and it goes. A number the agent already has carries on, and so
  does an agent's yes that is queued. Every one of those doors asks `numberWaits` (`ghl-broker/reply-agent.js`), which reads the
  thread and the timeline too: given means a letter, a float, a text, an email or a call (`numberGiven`, `shared/current-offer.js`),
  written any way you write it: "1.195M", "the 1.01 we were at", "an offer at $275", "the 360s".
  A text of ours from before the 60 messages the bot reads counts too: what the bot sent, what you edited and sent, and what
  you answered by hand over a draft you dismissed (`answeredWith`), never a draft that didn't leave (`oursOnFile`). While a number
  still looks unsaid, the thread is read further back too (up to 400 messages), so a text you typed straight into GHL counts.
- **The bot reads and says what it did before, less one thing:** a number the app made, that nobody approved and the agent was
  never given, on a house still open (`unsaidNumber`, `ghl-broker/conversation-context.js`). That house reads "NO NUMBER YET (priced by
  hand)", without our sums; the asking price, terms, counters, warmth, notes and "WE TEXTED" stay. A lower number you typed, a
  quote, a call or a letter stays in the book and the claims check. A house we passed on, lost or closed reads word for word as before,
  and such a number on it is just not one a reply may say. When the app re-priced a house after a letter went, the letter is the
  number. A draft you filled in from scratch is yours and reads as before; one the app started counts as the app's until you publish it.
- A re-quote on the agent's own numbers is offered on the row with what it comes to; you press it. The offer stays open
  meanwhile, even on a no. One you press is your number (`requotes[].by: "you"`), whether or not its text could go at once.
  The counter band, the walk-away and every ceiling are as they were on a number the agent has or you approved.
- **An agent names their number before they ever had ours.** The walk-away doesn't take it or step up to it, and the counter hold
  doesn't hold at ours: both would put the app's unchecked number to them. The counter waits for you as "their 335k vs our
  unsent 300k: float ours or pass" (`numberWaits` in `evaluateBandFor` and the counter hold, `ghl-broker/reply-agent.js`).
- **Their yes on a house whose number they never had.** "In the realm" and "the seller accepted" no longer mark the offer agreed or
  send the letter there: the marks made the number read as theirs, and the letter left with it. The yes waits for you with both
  actions on the row (`paperHold`, `ghl-broker/reply-agent.js`). A yes to a number they have goes on as before.
- Under the reply agent, the marks themselves check too: run by the machine, a re-issue at their counter or a walk-away step
  (`reviseOfferToCounter`), "in the realm" (`setOfferRealm`) and "the seller accepted" (`markOfferAgreed`) refuse such a number
  and say "waiting for you to approve the number". Pressed by you, they go (`ghl-broker/routes/offers.js` `machineMayMark`).
- A text that was already counting down when the deploy landed is checked as it leaves: a float or take check (as above), and a
  reply that names such a number. Nothing on a row says whether you pressed it, so one you pressed waits too; its row reads
  "waiting for you to approve the number, so it waits for your Send". Press Send and it goes.
- Drafts the review-only recovery made (`autoUnderwrite.reviewOnly`) stay off the pass clock, as they always were; with pricing off
  no new ones are made.
- A row the old machine priced before engine mode keeps its own line, "not sent: being re-priced": its number was already kept
  from the bot, so manual pricing changes nothing on it (`heldBackAlready`, `ghl-broker/conversation-context.js`).
- The pass note is a plain pass: no number of the engine's, no "couldn't get it to a number".
- The pricing scorecard, the thread reads and the Tier 1 re-underwrite stop, and the late-job alarm knows they are off. Price watch,
  the key check and the second look still run.

**On or off,** a draft somebody has started pricing (`startedByPerson`: a price, or an ARV, repairs or comps saved from the form) is
never written over, deleted, or passed by the three-day clock.

**Turning it on** prices houses that come in from then on. The broker stamps `autoPricing.since` itself (a date sent by a page is
ignored); anything older, the queue and restarts included, still waits for you. A Settings page opened before the switch, the mode or
Bricked changed can't put the old value back when it saves.

Tests: `ghl-broker/automatic-pricing.test.mjs`, on the live account's settings; `ghl-broker/manual-pricing-book.test.mjs`, the bot's book before and after.

### The offer engine v2 — price once, grade it, walk away at a number (2026-11-04)

Plan: `~/.claude/plans/pasted-content-id-7fe7-okay-i-lexical-wreath.md`. Matt's decisions (2026-11-04):
- On grade-A houses only, the machine may come up in at most two steps to a walk-away.
- The minimum fee is $15k.
- Rehab is priced by age from his own numbers.
- The engine runs in shadow for two weeks before anything goes live.

`shared/price-engine.js` `priceHouse(reads, settings, { ratios })` is pure. Nothing in the broker calls
it until the shadow runner lands.
- **ARV.** Bricked's ARV, our own comps' ARV, or both. Reads more than `arvSplitPct` (10) apart drop
  the grade. Bricked alone is sure at ≥ 85% with ≥ 3 renovated comps; our comps alone at 4 remodeled
  comps.
- **Rehab.** The best evidence (a photo scope at ≥ 8 photos, Bricked's lines for described work, their
  own figure when higher), never under `rehabFloor` (shared/rehab-floor.js):
  - by age: $91/sqft before 1950, $72 for 1950–79, $72 for 1980–99, $46 for 2000 on, $72 with no year
    built (Matt, 2026-11-10, decision 11: his 2026-11-04 medians of 70/55/55/35 × 1.3, because against
    what buyers paid our rehab ran 34% low and the age floor sat 43% under them on 5 of 5 deals);
  - heavy at $100/sqft for fire, water or mold words, a Bricked grade of C4 or worse, or a county
    condition of 2 or below;
  - gut at $150/sqft;
  - never under $60k.
- **Investor price.** `maoPct` (70) × ARV − rehab. King County's ZIP flip ratio
  (shared/kc-flip-ratios.js) drops the grade when the price runs past the ZIP's top quarter, and only
  binds with ≥ 15 flips there.
- **The two numbers.** Walk-away = investor price − `minFee` (15k). Open = investor price −
  `targetFee` (30k). Both capped at 90% of list.
- **Grade.** A: the ARV is sure, the rehab has evidence, and the house is in the box. B: one miss.
  C: two misses, or any killer fact (`killersOf`: manufactured or park, land, rural, teardown, short
  sale or bank-owned, someone else bidding, wholesaler paper, moved) or turnkey.
- **Triage.** `triageOf`: the walk-away against their number, else the list price. Hot at ≥ 95%,
  workable at ≥ 85%, long shot at ≥ 70%, no fit below that.

**Settings.** `settings.pricingV2`, normalised in `effectiveSettings` by `normalizePricingV2`
(shared/pricing-v2-settings.js). Every switch is off: `shadow`, `liveA`, `walkaway`, `reads`,
`autoCalibrate`. `autoCalibrate` is not built yet: nothing reads it, so it does nothing, and Settings
has no box for it. The key is kept so a saved value isn't dropped.

**Shadow, outcomes, scorecard (Phase 2, 2026-11-04).** Settings → Advanced → Automatic pricing → "The offer engine
(v2)". Both switches are off.
- **"Price every named house in the shadow"** (`pricingV2.shadow`):
  - `ghl-broker/price-v2.js` `shadowPrice` runs at the end of the skeleton block, the draft block, and
    the full run just before its gates.
  - It reads only what the run already bought: Bricked, the listing, the comps and scope of a full
    run, and the agent's `property_details` / `agent_estimate` events on the house.
  - It writes the house's record in `house_pricing` (keyed by `houseKey`): `reads`, `v2`, the last 10
    answers in `history`, then `outcome` and `evidence`.
  - It never changes the draft, the thread or a send, and a failure only adds a warning.
- **The evening scorecard** (`ghl-broker/price-scorecard.js`, 7pm Pacific, cursor `priceScorecard`):
  - It fills each record's `outcome` from the offers on the house (`outcomeOf`): the number a person
    stood behind and its ARV and rehab, the machine's sent number, the lowest counter, a yes or a
    deal, and the sold price.
  - For houses with no offer, it looks the sold price up once a week, at most 40 a day.
  - It reads what the agents said about each house (`theirReadOf`, one location-wide read of
    `property_details` and `agent_estimate`): the seller's number (`outcome.theirNumber`) and the
    agent's own ARV and rehab (`theirArv`, `theirRehab`).
  - It posts one line to the Underwrites Slack channel, or Daily when that's off. The line adds how
    many walk-aways sat above the seller's stated number when any did.
  - It keeps the whole card on its cursor (`job_cursors` "priceScorecard", `doc.last.card`).
- **Read it any time:** `GET /api/offers/automations/pricing/scorecard` serves the evening's kept
  card (`stored: true`, `at`). `?fresh=1`, a `?days=`, or no card yet works it out now and saves
  nothing (one offer read per priced house, so Lessons only does it on "Work it out now"). Also
  `GET …/pricing/house?key=`.
- **Against their number and the agent's read (2026-11-09).** `measure()` adds `walkVsTheir` and
  `overTheir` (the walk-away against `reads.sellerNumber`, else the seller's number said since), and
  `arvVsTheir` / `rehabVsTheir` (the engine's ARV and rehab against the agent's `agent_estimate`).
  Lessons shows "Over their number" and "ARV vs the agent's" per grade. The medians are true medians
  (an even count averages the middle two): ARV gaps of 2, 4, 10 and 12% read 7%, not 4%.
- **The bars per grade** (`shared/price-scorecard.js` `BARS`, lopsided because over-pricing is the
  costly miss):
  - ≥ 20 houses with Matt's own number;
  - median ARV gap ≤ 5%;
  - rehab under his on ≤ 30% of houses;
  - none over his number by more than 10% at the same formula;
  - none over a sold price;
  - no walk-away above the seller's stated number (2026-11-09, Matt's cap: the machine never offers
    over it).
- **Matt's own figures only (audit 2026-12-10, U1).** A row approved by `publish`, `revise` or
  `send` counted as Matt's number even when it was the engine's draft published unchanged, so the
  card scored the engine against itself (ARV off yours 0%, walk-away 100%). Now `outcomeOf` reads
  the engine's read on the row (`pricing`, `draft.engine`, or `snapshot.engine` on a published
  draft) and keeps `mattOwn { arv, rehab, number }`: a figure equal to the engine's is not his.
  The ARV gap uses only his own ARV, the rehab bar only his own rehab, the walk-away only when one
  of the two is his, and grade B's open only against his own number. `withMatt` counts houses with
  a figure of his own. A house kept at all three of the engine's figures is `engineKept`, counted
  on its own: the card and the Slack line say "N kept at the engine's own figures". A number he
  only texts never reaches the row, so the card still can't see it. `machineSent` and
  `sentByGrade` count a machine number only when it went out (`wasSent`): passed and never-sent
  rows were counted (12 grade A "sends" against 2 real ones on 12-10). Expect `withMatt` to drop
  and the ARV gap to move on the first evening run: the bars got stricter, nothing was switched.
  A house at the engine's ARV and rehab where he changed only the number has no formula to measure,
  so it is counted as `numberOnly { n, vsOpen, vsWalk, overWalk }`: his number against the engine's
  open and walk-away at the median. Lessons and the Slack line say "N where you changed only the
  number (yours 113% of the engine's open …)". On 12-10 that was 2 of the 18 houses with an engine
  read, both raised by tens of thousands. A read: not in `withMatt`, not a bar.
- **Under-pricing, a read beside the bars (audit 2026-12-10, L2).** `graduated()` adds
  `underPricing { sent, agreed, agreedPct, withTheir, walkVsTheir, line }`: of the houses whose
  number went out, how many were agreed, and the walk-away against their number at the median.
  Lessons shows it per grade ("Under-pricing, grade A (a read, not a bar)") and the Slack line ends
  with it. It is not a bar: it never holds a grade back and switches nothing.
- **The backtest** (`scripts/price-engine-backtest.mjs`, read-only): a deal with no size is priced on
  the $60k rehab ballpark instead of skipped; why a deal fell through is passed as the agent's words
  only with `--hindsight`; and when `shared/fixtures/price-golden.json` is committed it prints a
  second bar (`goldenBar`): the won deals on Matt's inputs (does the walk-away reach the contract?)
  and the dead ones on the buyers' ARV and rehab (10% or more under?).
- **The price watch keeps sale prices.** `fetchZillowListings` keeps `lastSoldPrice` / `lastSoldDate`,
  and `priceWatch.sold` is recorded only for a sale on or after the offer was made (`soldOf`).
  Lessons reads it too, for every house we lost (*Houses we lost and what they went for*, below).

**Every conversation, read (Phase 2b, 2026-11-04).** "Read every agent and investor conversation that
moved, each night" (`pricingV2.reads`, off).
- `ghl-broker/thread-reads.js` (6am Pacific, cursor `threadReads`, at most 150 a night) finds every GHL
  conversation that moved since the last run.
  - Agents and investors are split by the live routing; an untagged contact is read as an agent.
  - Each moved thread is read whole, every call transcript included.
  - The model call (`READ_MODEL`, metered `thread_read`) uses the schemas in `shared/thread-read.js`.
    They are the field names of the 2026-11-04 reader brief.
  - Quotes are kept only when they are in their own words (`verifyQuotes`).
- Reads are stored on `thread_reads`. Each house's evidence (seller's lowest, the agent's value and
  rehab, condition, killers, outcome, what another buyer paid, a walk-back; an investor's price, ARV,
  rehab and verdict) goes onto that house's record, one row per contact.
- **Routes:**
  - `GET /api/offers/automations/thread-reads/status`: counts, plus the unanswered-question topics that
    feed the knowledge base.
  - `POST …/thread-reads/run {dryRun, limit, since}` (dry by default).
  - `POST …/thread-reads/import {rows, by, through, dryRun}` (dry by default).
- **The backfill:** `~/Downloads/conversation-evidence-2026-11-04.json` holds 1,288 reads of every
  thread since 7/27.
  - After deploy, import it (`rows` = its `rows`, `by: "backfill:2026-11-04"`, `through:
    "2026-11-04T23:00:00Z"`).
  - Dry-run first, then `dryRun:false`. No model calls.

**Grade A live, and the walk-away (Phases 4–5, 2026-11-04).** Matt's decisions:
- write-up on grade A without his approval;
- the engine's evidence counts on big and agent-brought houses;
- proof of funds stays his;
- showings get the desk-first reply.

Switches in Settings → Advanced → Automatic pricing → The offer engine, both off. They are meant for the day the
scorecard says grade A is ready.
- **`pricingV2.liveA`** — `sendEngine` in auto-underwrite.js. In the skeleton and draft blocks the
  engine's answer replaces Bricked's own send.
  - **Sends** when `engineSendGate` passes: grade A, triage hot, workable or long shot, and a list price
    or seller's number to measure against. The offer opens at `v2.open` (`priceOverride`) and carries
    `offer.pricing {live, grade, open, walkAway, investorPrice, arv, rehab, rehabWhy, triage, spread,
    moves}`. `onOfferCreated` then floats it and the letter follows, as with any clean underwrite.
  - **Otherwise** it stays a draft, with the engine's reason in `autoUnderwrite.brickedHeld`.
  - **On a live grade-A offer:**
    - `numberApproved` counts any amount at or under `pricing.walkAway` as approved, so their yes gets
      the NWMLS write-up ask (`asksForWriteUp`). Matt signs.
    - `numberStance` is firm, so big and agent-brought houses aren't held to a range.
    - `numberConfidence` reads the grade.
    - `autoAcceptCeiling` never goes past the walk-away (`engineCapped`).
- **`pricingV2.walkaway`** — `shared/walkaway.js`. `evaluateBandFor` answers a counter on an offer
  `walkawayOffer` accepts: engine-live, grade A, and nothing a person did to it (no revise, publish,
  send, pin or hand revision).
  - **Their number ≤ the walk-away:** take it ("N works for us").
  - **≤ 10% over:** up to `WALKAWAY_MAX_MOVES` (2). The first goes halfway, the second to the walk-away
    as "best we can do". Moves are recorded `by:"walkaway"` with `pricing.moves` counted; a move doesn't
    set `offer.agreed`.
  - **Further over, or both moves spent:** the band's own path — held, and a close one becomes a call.
  - Their own words and a lower number we texted are checked as the band checks them.
  - **A push with no number (2026-11-04).** Matt: "if they push back on us on price, can we
    proactively offer a higher counter, ratcheting up to our own walkaway?"
    - What counts: "too low", "not enough", "can you come up", "they won't take that"
      (`pushesOnPrice`).
    - It spends the same two moves: halfway to the walk-away ("We can come up to N"), then the
      walk-away itself ("Best we can do on {street} is N as-is"). The revised paper goes with each.
    - A "too low" read as a no is answered as a counter while moves are left
      (`reclassifiedFrom: "rejection"`). With both spent it stays a no, and the first-no / their-pass
      path closes it as before.
    - Never on a house that's gone or contested: sold, pending, under contract, another or
      multiple offers, best and final.
    - Never on a call transcript; a re-quote on their numbers doesn't also run.
    - The "holding at N" and call-card stamps the counter blocks wrote are cleared when we move.
- **Showings (always on, Matt's words):** "we'd like to first underwrite from our desktop, based on comps
  and pictures, float a number, and see if it's even worth continuing the conversation."
  `deskFirstReply` replaces the showing hold on a house we priced ("is the number we sent in the realm
  for the seller?") and on one we haven't ("let me get you a number…"; its draft or engine run is still
  started). A turnkey house keeps its line. "The number we sent" needs the number to have gone out
  (`numberWentOut`, 2026-11-09): priced and never sent or floated, it's the "let me get you a number"
  wording.

**Refresh the county table** by hand every month or two: `node scripts/kc-flips.mjs --refresh`, then
`node scripts/kc-flip-table.mjs`, `node scripts/sync-shared.mjs`, and commit.

**Back-test** (read-only): `node scripts/price-engine-backtest.mjs`, or `--from offers.json --deals
deals.json`. On 2026-11-04:
- the walk-away was a median 1.00× Matt's own inputs at 70% − $15k, across 144 houses;
- the closed deals landed 2% under contract;
- the deals that died on price or rehab landed 17–45% under;
- rehab by age alone was under Matt's on 46% of houses, which is why grade A needs evidence.

#### Never over the seller's number, and what the engine can't know (2026-11-09)

The audit found the engine floating $899k on a Bend house two minutes after the agent said the
sellers would take anything over $850k. It was an unfinished 2024 build with an ARV 1.9× its list,
graded A, and the agent's yes unlocked the write-up ask. 8 live grade-A numbers in 5 days had no
seller check. Matt (2026-11-09, binding): cap both the open and the walk-away at the seller's or
agent's stated number, and hold a walk-away far above it as a likely ARV error. These rules add to
the ones above; each only lowers a number or adds a hold.

- **The seller's number caps both numbers** (`priceHouse`, shared/price-engine.js).
  - `rawWalk` = investor price − `minFee`, before any cap.
  - With a seller number, the walk-away is at most their number (down to the $250) and the open is at
    most the walk-away. Offering exactly their number leaves no room; that is Matt's rule.
  - When `rawWalk` is more than `pricingV2.overSellerPct` (default 10, 0–50, 0 = any amount over)
    over their number: an `arv` miss, the reason "our walk-away is N% over their number: the ARV is
    likely high", `triage: "over_theirs"` and `overTheirs: true`. Never "hot". Matt changes the line
    in Settings → Advanced → Automatic pricing → The offer engine → "Hold for me when the walk-away is this % over the seller's
    number".
  - This lowers the counter band's ceiling (it reads the walk-away); it never raises it.
- **Where their number comes from** (`readsFrom` / `sellerNumberFor`, ghl-broker/price-v2.js): the
  newest seller-sourced figure on the house. That is a `property_details` or `house_mentioned` sellerAsk,
  an `offer_countered` amount, a counter on the offer, or the dossier's sellerAsk. Events match on the
  house key or the agent's own shorter spelling (`oneAgentsHouse`), never a namesake in another town.
  Never the list price, and never a `house_mentioned` whose note only says what they owe.
- **Over the list price** (`overList`): `rawWalk` above the list is an `arv` miss with the full run's
  `overListHold` words ("…came out above the $X list price: the comps or the scope are off, so a person
  should look before it goes anywhere", clear of VALUE_HOLD). Between 90% and 100% of the list it is
  still only the `maxPctOfList` cap.
- **A new build** is a killer (`new_build`): built in the last two years (`readsFrom` passes
  `currentYear`), or words like "new construction", "85% done/complete", "under construction", "the
  builder walked/went under", "unfinished new build". Never a bare "unfinished", and never "new
  construction windows".
- **An untyped house** (no `homeType` from Zillow) is a `kind` miss: "Zillow didn't say what kind of
  house this is".
- **Rehab evidence:**
  - their repair figure counts as evidence only above the floor;
  - a scope from under 8 photos that reads above the floor raises the rehab (`rehabWhy` says it was too
    few photos) but is not evidence;
  - `shadowPrice` keeps the house's heaviest rehab read in the last 14 days (`priorRehab`; each history
    point keeps its own `rehabRead`, so an old heavy read ages out). `rehabOwn` is what this read alone
    said.
- **Comp reach** (`reads.comps { listing, radius, acrossInArv, eraGivesWay, gutCheck }`, from
  `engineFinish`): an ARV carried only by price-guessed comps is not sure once the comps reached past
  0.5 mi, took one from across a main road, or needed the era band to give way. Price-guessed means
  fewer than 3 of the comps say remodeled in their own listings. A gut check never counts as sure.
  A miss means Bricked is asked under the day's allowance, which is unchanged.
- **Killers hear the thread** (`houseLines`): the agent's own lines about this house since it was first
  named by its street, until another street is named. Before, only the text that started the run
  counted, so "it's an assignment" said a text before the address never reached them. Those earlier
  lines only add a hold or a cost: a heavy word in them prices the heavy tier, but rehab evidence is
  judged on the text that started the run alone (`saidNow`), as before.
- **Send gate** (`engineSendGate`, auto-underwrite.js): `overList` → "the offer engine's number is over
  the list price: yours to price"; `over_theirs` → "our walk-away is far over their number, likely an
  ARV error: yours to price".
- **The write-up ask:** `sendEngine` stamps `offer.pricing.sellerNumber`. No machine approval (the
  engine's walk-away) reaches above it, so a yes there never gets the write-up ask on the machine's
  word. Matt approving that amount himself (a revision, Send, a pin, Approve on the row) still counts:
  the rule is on the machine, and his Approve has to clear the row it answers.
- **Golden set:** `shared/fixtures/price-golden.json` and `shared/price-golden.test.mjs` (17 deals, 38
  hand-priced houses, 3 live engine numbers; ZIP, size, age and numbers only, every text line
  invented). The fixes that need Matt stay `todo` with the fix named: re-seed the rehab floor and read
  the county's condition code, a second ARV (the agent's own), room under a binding cap, and a
  verified-evidence `maoPct`.
- Tests: `shared/price-engine.test.mjs`, `ghl-broker/price-v2.test.mjs`, `ghl-broker/engine-live.test.mjs`,
  `shared/offer-status.test.mjs`.

#### Every house gets a number: grade B opens lower (Matt, 2026-11-10, decision 11)

Matt asked: "is there a way we can get a price to every agent through the app, to automate it
entirely". The audit behind it: 11-04 to 11-09, 39 engine runs, 8 sent themselves at grade A and about
19 went to Matt (10 of them grade B: 7 held on ARV, 3 on rehab); 134 of 229 named houses never got a
number; the 72-hour clock passed 43 houses unpriced in 16 days, 18 of them on weekends. His decision:

1. **The rehab floor goes up 1.3×** (`shared/rehab-floor.js`, see the by-age line above). On a 1,800
   sqft house: built 1940 126k → 164k, 1965 or 1990 99k → 129.5k, 2005 63k → 83k. The walk-away and the
   open drop by the same amount. King County's condition code is not part of this.
2. **Grade B gets a number, opening lower.** The less sure the engine is, the lower it opens: grade A
   at today's number, grade B `pricingV2.gradeBOpenPct` (default 10, 0–25) under the engine's open,
   to the $250 (`gradeBOpen`, shared/price-engine.js). Too low costs a no or a counter; too high costs a
   re-trade after the yes.
3. **Every guard stays.** Never over the seller's number (the `overSellerPct` hold), never over the list
   cap (`maxPctOfList`), the killers and the data holds, the machine never raises a number, the
   walk-away stays capped and grade A's.
4. **The 72-hour clock no longer passes a house the engine priced at grade A or B**, and counts
   working days only (Needs Matt, "Unpriced houses get passed", and the morning line under "The
   stall is owed too"). A grade-C number passes like an unpriced house: grade C is a house we
   shouldn't buy as it stands (a mobile home, a short sale, a turnkey), and it must not sit on Needs
   Matt for good.

**Switch: `pricingV2.liveB`**, "off" (default) | "shadow" | "live". Settings → Advanced → Automatic pricing → The
offer engine (v2) → "Grade B: Off / Shadow / Live" and "Grade B opens this % lower". Matt's rollout:
shadow for a week after deploy, then live. Live needs `liveA` on too.
- **Off:** grade B is held for Matt exactly as before, and nothing new is written.
- **Shadow:** nothing extra is sent. `gradeBPlan` (ghl-broker/auto-underwrite.js) works out the number
  it would have sent and whether the send gates would have let it go (the run's data holds, then
  `engineSendGate` as if grade B were live). It goes:
  - on the house's record, `house_pricing` `v2.gradeB` { mode, open, engineOpen, walkAway, pct,
    wouldSend, sent, held } and `bOpen` on the newest history point (`recordGradeB`, price-v2.js);
  - on engine mode's Price-it draft, `draft.engine.gradeB`, where the editor's engine line starts
    "Engine (B): would send $X", and on the run's subject line ("grade B would send $X");
  - on the timeline, as the `underwrite_held` event's `note` ("Engine (B): would send $X (10% under its
    $Y open). In the shadow, so nothing was sent."), and in the held note on the contact.
- **Live:** `sendEngine` sends a grade-B house on grade A's own path, through the same gate
  (`engineSendGate({ liveB })` passes B only when live; every other check is grade A's), the same
  `stopForThread` and one-house checks, `createOffer` with `priceOverride` at the lower open, then
  `onOfferCreated` (float or letter, send hours, off days, the voice and claim gates, holds).
  - The offer carries `pricing { grade: "B", open: <lower>, engineOpen, lowerOpenPct, walkAway }` and
    `autoUnderwrite { grade: "B", gradeB { open, engineOpen, pct } }`; the `underwrite_done` event
    carries `grade` and a note; the house record's `v2.gradeB.sent` is true.
  - **It never comes up on a counter by itself:** `walkawayOffer` is grade A only, so a counter on a B
    goes to the counter band (capped at the walk-away) or Matt, as before.
  - **A yes on it waits for Matt:** `numberApproved` reads the walk-away on grade A only, so the
    write-up ask needs his approval.
  - **A person's raise past what went out asks first:** `raiseCeiling` (shared/offer-raise.js) counts
    the walk-away as room on grade A only.
  - A B that any guard holds goes to Matt as before, with the lower number on the draft ("Engine (B):
    opens at $X, held for you: …") and the timeline.
- Grade C and houses the engine couldn't price are exactly as before.
- **Scorecard:** `outcomeOf` adds `machineGrade` (A or B on an engine send); each grade's summary has
  `gradeB { priced, wouldSend, sent, withMatt, openVsMatt }` and `sentByGrade`. Lessons (under the
  table) and the evening Slack line add "Grade B at the lower open: N priced, N would have gone out, N
  went", and where it opened against the number Matt stood behind, once there is one.
- Tests: `ghl-broker/engine-live.test.mjs` (grade B), `ghl-broker/engine-mode.test.mjs`,
  `shared/price-engine.test.mjs`, `shared/price-scorecard.test.mjs`, `shared/offer-raise.test.mjs`.

#### Send what we can do: the send floor and the pass that says our number (Matt, 2026-12-07)

Matt: "can we make it a more standard practice to send out the actual offer on what we can do? we
haven't been sending out offers really." The month before: 180 named houses, about 11 got a number;
17 the engine priced at 35–63% of list sat as "no fit" drafts until the sweep or the 3-day clock
passed them with nothing said. His decisions the same day: grade B live (`liveB` "live", set in
production that day), low numbers out down to 50%, and a pass that says our number.

- **`pricingV2.sendFloorPct`** (default 70 = as before, 30–70; Settings → Advanced → Automatic pricing → "Still
  send a low number down to this %"). `engineSendGate` lets a grade A or B `no_fit` through when the
  number it opens at (grade B's lower open) is at least this share of the seller's number, else the
  list (`lowOfferShare`: the walk-away over its spread). Under it the hold says "…% of the list
  price, under the 50% floor". The offer carries `pricing.low` and `pricing.floorPct`. Every other
  hold (grade C, unknown, turnkey, over list or over theirs, the data holds) stands.
- **The float follows the same floor.** The listed house's float checks `listedFirst.minPctOfTheirs`
  (Automation → Bot replies → What it may send → Playbooks), set from 75 to 50 in production the same day, so a low number
  the engine sent isn't turned back into "a polite no-fit, no number".
- **`pricingV2.passSaysNumber`** (default off; Settings checkbox). A quiet pass (the sweep, the Needs
  Matt clock) on a house the engine priced A or B, with nothing of ours sent or floated, carries the
  number: grade A's open, grade B's lower open (`passNoteHouses` `numbers`, read in
  ghl-broker/pass-note.js). The house's words become "we're at 210,250 on it as it sits…", the prompt
  says that one number exactly and names no other, and `OUTBOUND_KINDS.pass_note.floats` allows only
  it. Grade C, a pass for any other reason, or the switch off: as before.
- Tests: `ghl-broker/engine-live.test.mjs`, `ghl-broker/pass-note.test.mjs`,
  `shared/pass-note.test.mjs`, `shared/price-engine.test.mjs`.

### Our own underwrite: engine mode (2026-11-04)

Matt (2026-11-04): Bricked has about 300 lookups left and is expensive. "Can we use our auto underwrite
instead, or dial it in so it's a lot more accurate?" His choices:
- our own comps and photo scope on every named house (about $0.43 a house);
- Bricked only when ours is unsure, at most 3 a day.

Settings → Advanced → Automatic pricing → "When an agent names a house" → **Price it** ("Price it ourselves" before 2026-12-16)
(`autoUnderwriteMode: "engine"`).
- **Which houses.** The conversation starts a run for every house an agent names with a full address,
  the same houses skeleton mode drafts (`everyNamedHouse` in reply-agent.js).
- **The run** is the full machine: the subject from Zillow, nearby sold comps, and the photo scope.
- **Which comps are "renovated":**
  - A comp's own listing description decides first (`remodelSignal` in shared/comp-match.js, kept by
    `factsFromDetail` → `mergeFacts`):
    - "fully remodeled", "flipped", or two or more "new X" parts → renovated;
    - "fixer", "investor special", "sold as-is", "original kitchen", "tear down" → dated;
    - a dated word wins over a remodel word.
  - When 3 or more comps say remodeled in their own listings, they carry the ARV
    (`gradeByPriceProxy`, source "listing").
  - Otherwise the $/sqft guess runs over the comps that don't call themselves dated, plus the ones that
    say remodeled.
- **The ending** (`engineFinish` in auto-underwrite.js):
  - The offer engine prices the house on our comps' ARV and the photo scope.
  - **Bricked is asked only when the engine is unsure of the ARV** (`engineUnsure`: no ARV, or fewer
    than 4 remodeled comps).
    - It is limited to `pricingV2.brickedPerDay` (default 3, 0 = never) a Pacific day, counted in the
      `brickedBudget` job cursor (`takeBrickedCredit`), and only while "Price drafts with Bricked.ai" is
      on.
    - Its read joins ours, and the engine prices again.
- **What Matt sees.** With grade A off, every house is a "Price it" draft (`ENGINE_HOLD`). Its subject
  line carries "our comps ARV $X · rehab $Y from N photos", and the engine's grade is on
  `autoUnderwrite.brickedHeld`. The house record (`house_pricing`) holds the engine's answer for the
  scorecard, whether or not shadow is on.
- **With grade A live** (`pricingV2.liveA`), `sendEngine` sends as above, plus one extra check. The
  old gates' data holds (`evaluateGates` → `data`) keep the house a draft, however sure the engine is:
  - no record of the house, or an address read unsure;
  - an unknown size;
  - a location placed only at the ZIP or city centre;
  - a scope past the heavy band;
  - a structural flag from the photos.

  Too few comps is not one of them; the grade and Bricked answer that.
- **A rent is not a list price.**
  - At the source, `saleListPrice` (rehab-scan.js) returns 0 for a for-rent listing's `price` (the
    month's rent) and for any price under $20k. `fetchZillowDetail` and `fetchZillowListings` both use
    it.
  - In the engine, `priceHouse` ignores a list under `LIST_MIN` ($20k) or under `LIST_MIN_OF_ARV`
    (15%) of the ARV. The house triages "unknown" and stays a draft.
  - Why: the 2026-11-04 backtest priced a Des Moines rental's $2,900 a month as its list price and
    capped the walk-away at $2,500.
- **Operator runs** (the retry route) and the backtest still run the full machine as before. The Offers strip's Retry and the editor's Auto-underwrite were the last buttons for one, and both went on 2026-12-16: no screen starts a run now.
- Test: `ghl-broker/engine-mode.test.mjs`.

**Backtest, 2026-11-04** (54 houses with Matt's ARV and another reference, run quietly on prod's comps
code from before the listing-description fix; scratchpad `scripts/analyze-backtest.mjs`):
- Our comps' ARV against Matt's: median 0.98×; 27 of 51 within 5%, 34 within 10%, 6 more than 10% high.
- The engine's rehab (the higher of the photo scope and the age floor) against Matt's: median 1.29×.
  Over his 131 hand prices, the age floor alone is a median 1.00×.
- The engine's walk-away against Matt's own ARV and rehab at the same formula: median 0.885×.
- 7 of 51 would send by themselves with grade A live; none more than 10% over Matt's number at the
  same formula.

#### Conflicts, reuse and failed lookups (2026-12-12)

- **Two facts that can't both be true hold the house for Matt**
  (`shared/evidence-conflicts.js`): the agent corrected the house number, the
  photos or facts are another house's, the rehab is a full gut but the photos
  look finished, or the number is far under the list price. The reason is on
  the draft. A conflict only adds a hold. It never changes a price or clears one.
- **A house the map doesn't know** is priced from Zillow's point when Zillow
  has the same house number and street, and is always held to confirm the town.
- **The same agent naming the same house again within 7 days**
  (`REUSE_PRICED_MS`) gets the number we have, with no new lookup. A new price
  in their text, or a run a person started, still runs.
- **A failed lookup's one retry** waits for a key check made after the
  failure, with some of the month's usage left. Before, a check from before
  the failure could use the retry up. It needs `keyHealth` on to run by itself.
- **Engine drafts keep the list price** (`inputs.askingPrice`), so a number
  published from one can be checked against it.
- **Where our numbers and Matt's part ways:**
  `node scripts/price-gap-report.mjs --from <saved offers, a file or folder>`
  splits each gap into worth (ARV), work (rehab) and policy (what we choose to
  pay). It is offline and prints no addresses or names. An ARV he left as it
  was is not counted as agreement.
- Tests: `engine-mode.test.mjs`, `underwrite-retry.test.mjs`, and
  `qualified-offer-end-to-end.test.mjs` (a text in, an offer out through the
  real sender, with GHL and the network mocked).

#### Engine drafts, one house one underwrite (2026-11-09)

- **What Matt sees on a Price-it draft.** `engineOnDraft` puts `draft.engine { grade, arv, rehab,
  rehabWhy, open, walkAway, triage, reasons }` on the draft for the offer editor. When the engine's
  rehab is above the photo scope, an `age_floor` allowance row carries the difference, so the draft
  opens on the engine's rehab, not the bare scope (which runs about 0.88× Matt's). The subject line adds
  "engine open $X / walk-away $Y".
- **A size borrowed from the comps** (no size on the listing, so the comps' middle size was used) is a
  data hold in engine mode: "the house's own size isn't on record: N sqft was borrowed from the comps".
  The house stays a draft however sure the engine is.
- **One house, one underwrite.** The audit found two live engine offers 30 s apart on one house, and 10
  houses with a second run within 2–151 s.
  - The start guard matches the agent's own shorter spelling (`oneAgentsHouse`), not only the exact key.
  - Once the address resolves, a run that finds an earlier, still-running run of the same agent's same
    house (`siblingRun`) stops before anything is bought or announced.
  - Right before an offer is made (the engine's `sendEngine`, Bricked's `sendBricked` and the full
    machine's own), the run asks `findOfferOut` and `findRecent` again (`siblingFinished`). A row
    another run made meanwhile finishes this run as its duplicate, with nothing made.
- **Geocodes.** `addressToWorkFrom` adopts the geocoder's label only when it keeps the house number the
  agent typed; a street-only fix or the house next door is not this house. `geocodeAddress` caches a
  house-numbered query only when the house itself was found, never a street-only or centroid answer.
- Tests: `ghl-broker/engine-mode.test.mjs`, `ghl-broker/engine-live.test.mjs`,
  `ghl-broker/auto-underwrite.test.mjs`, `ghl-broker/auto-underwrite-bricked-sends.test.mjs`,
  `ghl-broker/geocode.test.mjs`.


### Draft only: the app makes the draft, you price it (2026-10-16)

**Why.** Read against all 363 runs and their 269 threads:
- Matt reworked the comps or the number on 43% of the machine's offers.
- Of the numbers that went out untouched, about half were visibly wrong (mixed up, cut after the agent saw them, wrong asset, high ARV).
- Every agent "yes" to a machine number was to one we then walked back.
- No contract came from a machine price Matt wouldn't have reached himself.
- A run costs about $0.43: the Claude photo scan is $0.15, Apify comps about $0.28.

**What it does** (`settings.autoUnderwriteMode`: `"full"` default | `"draft"`; Settings → Advanced → Automatic pricing → "When an agent names a house"):
- A run the conversation starts stops after the listing lookup and the not-our-kind and rural holds.
- It saves a held draft: the agent, the address, the listing's facts and the list price. The reason is `DRAFT_ONLY_HOLD` ("ready for your comps…", `isDraftOnly` in shared/offer-status.js).
- `autoUnderwrite` carries `draftOnly` and a `subjectLine`.
- No comps are bought, no photo scan runs, no offer is made, and nothing floats.
- A run a person starts is still the full machine: `/automations/underwrite/retry` runs with `full: true`. No screen calls it since 2026-12-16, when the Offers strip's Retry went; Re-run and Underwrite anyway are gone too, and so is the editor's Auto-underwrite (it was a fill run).

**Today.** The draft is a **Price it** row (`price_it`, severity now, under Needs you): the listing line, what they said, then **Price it** (opens the editor) and **Pass** (we_passed).
- Saving the priced draft publishes it, which approves the number (`approved.by = "publish"`).
- The float then leads with that number as a realm check, firm even on a high-stakes house.

**The bot meanwhile:**
- The offer book says "NO NUMBER YET (priced by hand)" — no figure, no range, no time, and never that you're working on it (2026-12-10; it said "MATT IS PRICING THIS ONE HIMSELF … you are looking at it yourself" until then).
- A showing offer on an unpriced house is held for you (`showingOffered`) instead of "let me run the numbers first". The draft is still made.
- The nightly held sweep never asks the agent for numbers on a draft-only draft. It's "yours", and retires only when the house is over (they passed, or 14 days of silence).

**Also in this change:**
- **Work already done isn't a rehab budget.** "It had 56k in work done before it was listed" read as a 56k budget and called a refresh a flip (217 N French Ave). See `isPastWork` (shared/flip-read.js), used by `agentTakeFromText` and `qualifyRehab`.
- **No run on a place with no house number** ("Horizon Hill", "Finn Hill", "62nd St NW"). The `start_underwrite` action waits for the address (`hasHouseNumber`, conversation-actions.js).
- **No run on the house the thread was on when their text names another street.** `otherStreetIn` (shared/mentioned-houses.js) holds it as an address to confirm, on the street they named.

**Check:**
- `/automations/ai-spend` shows `photo_scan` near 0 a day.
- History shows no realm_check or take_check on draft-only houses.
- Today shows Price it rows.
- To roll back, set the mode to "full".

An agent texts "you still buying? 1234 NE 8th St, asking 525k" and an offer is
waiting in History a few minutes later. The broker does the whole New Offer
flow: reads the address out of the message (falling back to the thread for a
"what about that one?" follow-up), pulls comps, grades each one's renovation
condition from its sold Zillow photos, derives the ARV from **only** the
renovated/updated ones, scans the subject's listing photos into a priced scope
of work, and creates a **blended** offer with every document attached.

**Prerequisites.** Settings needs the Anthropic key and the Apify token. A
RealEstateAPI key is **not** required on the default settings. Two Render env
vars, neither of which the rest of the app uses:

```
AUTO_UNDERWRITE_SECRET=<openssl rand -base64 24 | tr -d '/+='>
AUTO_UNDERWRITE_ENABLED=true      # leave unset until you've watched a dry run
```

The secret goes in the workflow's webhook body as `"secret"`. It guards that one
route, which is the point — **do not** use `GHL_LOCATION_KEYS` for this instead.
That variable is enforced by `resolveLocation` on *every* request for the
location, so switching it on 403s every GHL custom menu link in the account
(Offers, Deals, Dashboard, Agents) until each URL is re-issued with `?key=`
appended. It is a worthwhile change on its own schedule — it also closes the
cleartext-keys hole on `GET /api/offers/settings` — but it is not a prerequisite
for this feature and should not be done in the same sitting.

### Skeleton drafts and the pass note (2026-10-19)

Matt: "When someone mentions a property can we make a draft for that (just
agent/address is fine, NO AUTOUNDERWRITE) … we can then quickly eyeball it and
mark it on the offer — the app/bot will then respond to them (if we don't
ourselves) with thanks for sending but gonna pass on X property because of Y
reason."

**Skeleton** (Settings → Advanced → Automatic pricing → "When an agent names a house" →
"Make a skeleton", `autoUnderwriteMode: "skeleton"`):
- A run the machine starts (the conversation, the promise driver, Tier 1, the
  timers, the held retries) stops right after the address is placed and the
  duplicate checks: a draft with the agent and the address, held as
  `SKELETON_HOLD` (matches `DRAFT_ONLY_RX`, so it is the same "Price it" row),
  stamped `autoUnderwrite.skeleton`. No Zillow facts, no comps, no photo scan,
  no kind or rural hold. It doesn't spend the day's cap on runs and isn't
  counted against it. A run a person starts is the full machine.
- The conversation starts one for every house the agent names with a full
  address in their own words and that isn't in the book (`skeletonHouses` in
  `runReply`): not only the house the rule would underwrite, and also on a
  "call me about these" text that otherwise only notifies you. Not a house
  the reply already answered: passed on, called turnkey, or the first-text
  house it is still asking its one question about. Houses are read only on a
  lead-type text (`HOUSE_LEAD_INTENTS`), as before.

**The sweep's closes tell the agent too (2026-10-22).** The audit found 44 of
101 houses the nightly held sweep closed with no word to the agent. Now:
- A quiet close (held 14 days and nothing since, asked a week ago with no
  answer, our ask never went, turnkey per the agent) on a house nothing went
  out on stamps `passNote: due` and `passReason {code, by: "held-sweep"}`
  (code `quiet`, or `turnkey`), and the pass note sends it in machine hours.
  `quiet` reads "we couldn't get it to a number that worked for us"; it's the
  sweep's own reason and isn't on the status menu.
- A house Matt prices (draft only or skeleton) whose last word is their
  unanswered text or our open promise is not closed by the sweep: it stays
  his (`action: "yours"`) and the agent's card sits in Needs Matt.
- The silence clock is per house: a text about another open house of theirs
  doesn't keep this one alive (a text naming no house counts only while
  nothing else of theirs is open).
- A sent pass note or kind pass records `pass_texted`, which the check-in
  counts as our last word.

**The status menu on drafts.** Offers and the work pane show the status menu**The status menu on drafts.** Offers and the work pane show the status menu
on a draft row too ("accepted" is left off a draft).

**The pass note** (Automation → Bot replies → What it may send → Playbooks → "Tell them when you pass
on a house they sent", `parties.agent.passNote.enabled`, off by default):
- A house nothing went out on (a draft, or a priced row never sent or floated)
  marked "We passed: <reason>" gets `offer.passNote = { status: "due",
  markedAt }`, and the status route starts the note (`ghl-broker/pass-note.js`
  startPassNote). The menu says "The bot tells them in 10 minutes unless you
  text them first", or why not.
- One note for every one of their houses waiting on one (`passNoteHouses`,
  shared/pass-note.js). The bot writes it (outbound kind `pass_note`): thanks,
  each house by its street with its reason's `words`, an ask for rougher ones,
  no number. It is scheduled 10 minutes after the LAST mark, inside machine
  hours (marked after 5pm, it goes at 8am). Marking another of their houses
  in those minutes redrafts it with both; correcting the reason redrafts it.
- Its switch is its place on the auto-send list (`decideAutoSend`). It is a
  machine-started kind: Stop on the contact holds it, a reply of theirs
  waiting on you holds it (the tick retries), and your own text dismisses it
  (the hand reply dismisses every open draft) — the tick then marks the
  houses `yours`. The "one house at a time" spacing and the "we walked away"
  check don't apply to it.
- At send, every house must still be the pass you marked (same status, same
  `statusAt`, `passNoteStale`); a house you priced or re-marked since stops
  it. Sent, the houses are `passNote.status: "sent"`.
- The 15-minute tick (`pass-notes`, sweepPassNotes): `due` ones are started,
  a superseded or lost draft is written again, a dismissed one is `yours`, a
  mark a day old with nothing sent is `off`.
- Automation → Scheduled & sent has a "Pass note on a house you marked" row.

**A reply about a house we passed on** (1921 Lopez Way, 2026-10-20). When the
contact's `subject_property` is a house we walked away from (`walkedAwayFrom`,
and not one reopened on their numbers), `buildAgentContext` drops that house's
STILL MISSING checklist, our underwrite lead and the "next step we had
planned" field. In their place goes one line: WE PASSED ON <house> (why), ask
nothing more about it, and if the thread hasn't told them yet, tell them in
this reply. Before this, the checklist had the bot asking what a passed house
was worth fixed up. This works with the pass note switched off.

**Pass notes only say what happened (2026-11-09 audit).** 45 notes said "we
couldn't get it to a number" on houses nobody priced, and some thanked an
agent for sending a house our own cold text had asked about.
- **The quiet words.** `passWordsFor(offer, { walkAway })`
  (shared/offer-status.js): the `quiet` reason says "we couldn't get it to a
  number that worked for us" only when an underwrite made a number (the
  offer's `cashAmount`, its engine `pricing.walkAway`, or the house's
  `house_pricing` walk-away, which startPassNote reads). Otherwise it says
  "we're going to pass on this one for now". The bot's book and the WE PASSED
  line use the same words.
- **Whose house it was.** `broughtBy` (shared/pass-note.js) is "us" when a
  text of ours named the house before its offer was made (`outreach_sent`,
  `outreach_enrolled`, `agent_pulse_texted`, `listing_pinged`) or the thread
  moved onto it as our first-text house (`subject_property_set` with
  `ours`). The pass note and the WE PASSED line then thank them for getting
  back to us on it, never for sending it.
- **The close.** The note ends on the NEXT ONE question ("Have anything else
  that needs work or would be a good flip?").

**We asked about a house after our pass (2026-11-09 audit).** When a house is
we_passed and our own newest text about it in the last 14 days, sent after the
pass by anyone (your hand texts too), asked whether the seller moved or
softened, offered a second look, or asked if it's still available, and their
answer asks for an LOI or an offer or names a number (`askedAfterOurPass`,
reply-agent.js), the reply waits for you with "we asked them about <street>
after our pass: reopen or pass". The draft carries `askedAfterPass`; the reply
is never filed as our pass. A text of ours is about the house when it names
its number or street, or when it's their only house with us. With no such
ask, "we've moved on" stands.

### Offers on Grok's numbers, sent by themselves (2026-12-29)

`settings.grokOffers: { enabled, since, older, anotherLook }`, Settings → Advanced → Automatic pricing → "Send offers on Grok's numbers". Off by
default; separate from `autoPricing`. Matt: price from the visual ARVs and send by text and email with the offer image.
`ghl-broker/grok-offers.js`, every tick after the visual sweep:

- **Which drafts.** An unpriced draft an agent's words made, created since the switch went on (`since` is the broker's stamp), with
  Grok's ARV and rehab both there. Older ones go by themselves only with `older: true` ("Older houses too"), or by id: `POST /api/offers/automations/grok-offers { ids, dryRun: false }`; the
  same call without `dryRun: false` lists what would go and why the rest wouldn't.
- **The number** is the saved formula's, kept under the asking price (`underAsking`). Grok sends the list price with its numbers
  (`list_price` on `finish_job`, 0 when it isn't for sale; asked once more if it leaves it out; `listingOf` reads it from the notes of older runs).
  Against the lowest of that and what the agent said: over 90% goes out at 90%, over the whole asking price waits for a person
  because the comps are off, and so does a house whose asking price nobody knows.
- **Stays a draft:** no ARV or no rehab, a draft a person started, luxury lots, income and land models, not single-family, an
  incomplete address, or an agent who called it land, a development site, a teardown or a gut job.
- **The thread:** they must have written back, and last as an agent; no reply waiting; no earlier offer or outcome on the house;
  not one they called turnkey or the bot passed on.
- **Not one either side said no to.** Last, the model reads the whole live thread, hand-typed texts included
  (`ghl-broker/house-turned-down.js`, metered as `house_turned_down`). The same
  read holds a mobile home (`NEVER_BUY_KINDS`) and a big repair the agent named that Grok's notes don't budget for. A hold is kept on the draft (`grokNo`) until the agent writes
  again. A thread or an answer that can't be read sends nothing, and the next tick tries again.
- **The send** is `sendOfferDocs({ by: "grok" })`: email and text, image and PDF, sending hours and working days, opt-outs and
  stops. One an agent a pass, no daily limit (Matt, 2026-12-30). Claimed before it leaves (`grok_letter:…`), so it can't go twice.
- The offer isn't marked approved by you. One that couldn't go stays "not sent" with `grokOffer.stopped`; naming its id in
  `POST /automations/grok-offers` tries it again. A bot reply nobody sent doesn't hold an offer; one scheduled to leave does. The high-stakes range rule
  (`realmCheck.highStakes`) is off in production since 2026-12-29 (Matt: "let all numbers go").
- **Houses closed only for going quiet** (`closedForQuiet`: the nightly sweep's "held N days and nothing since", or "no price three
  working days" in Needs Matt), with no number sent and **no pass note sent or waiting**, made in the last 60 days with a full address: with
  `older: true`, Grok looks at them too and they go through the same checks. They stay closed until an offer goes; the offer reopens
  the row. An agent we told we're passing isn't offered on by this job (see the next bullet); every other close stays closed too.
- **"We took another look"** (`ghl-broker/another-look.js`, Offers → Needs you and Not sent yet): the same quiet closes where our "we're passing" note
  did go out (`toldWePass`). With `older: true` or `anotherLook: true` (`anotherLookOn`) Grok prices them, the tick reads each thread (their no, sold, a stop, repairs Grok missed) and
  keeps the answer on the row as `anotherLook`, and the list shows the number and the text. Send makes the offer
  and texts and emails it with the image, only at the number shown; that press approves the number. "Leave it closed" takes it off the list.
  A hold that lifts by itself (a reply on its way, our own condition question still open) isn't kept on the row; the next tick looks again.
- **Another-look offers that send themselves** (2026-12-31; Matt, 12-30: "the conversational ai should just send these").
  `grokOffers.anotherLook`, Settings → "Houses we said we were passing on, too". **Off by default.** Its own switch since 2026-12-31: it used to need
  `older`, which also sends every draft from before the Grok switch (91 that day), so these could not go without those. With it on,
  the same tick job (`sendAnotherLooks`) takes each ready row and checks it again just before it goes: still closed, the same number, the
  thread read since they last wrote, nothing in it to hold, no stop of yours, no opt-out. Then it makes the offer (`grokOffer.anotherLook`)
  and sends it through `sendOfferDocs({ by: "grok", message })`: email and text, image and PDF, in the sending hours, one house an agent
  a pass, claimed before it leaves. The text is `anotherLookText` with "Let me know what the seller thinks." in place of the write-up ask,
  because nobody approved the number; the offer isn't marked approved. A reason found at that last check is kept on the row, so the list
  shows it as held. An offer that was made and didn't leave (a thread nobody could read) is tried again with the same words for a week,
  then stays "not sent" with `grokOffer.stopped`; the ordinary Grok sender never touches it. With the switch off again, one already made
  doesn't go by itself. The list (`GET /automations/another-look`) carries `auto: true` and says so in its note.

### Bricked.ai on the draft, and the number it may send (2026-10-28, rehab fixed 2026-11-04)

**What it does.** With `brickedOnDrafts` and a key saved, every house the conversation names gets one
Bricked call (`brickedRead`, ghl-broker/auto-underwrite.js). Its ARV and repairs go on the draft.
With `brickedSendsConfident` on, a read that clears `brickedSendGate` publishes itself at
`brickedSendPct` (70) × ARV − repairs − the fee, capped at `maxOfferPctOfList` of list, and goes
through `onOfferCreated` like any clean underwrite.

**The rehab, after the 2026-11-04 review.** Read against 50 reads: 46 had no repair figure, a $0 line
passed as an estimate, a turnkey house sent itself, and the machine's rehab ran ~40% under Matt's at
every age of house.
- **The skeleton asks Zillow first.** With Bricked on it fetches the listing (`fetchZillowPhotos`, a
  few tenths of a cent) before Bricked, so Bricked gets the listing remarks as the work description
  (`brickedWorkText`), not just the agent's text. The same lookup answers the send's kind, rural and
  list-price checks. With Bricked off, the skeleton still buys nothing.
- **$0 is no estimate.** `withSizeRepairs` fills a null or $0 with the medium band for the size,
  never under `BRICKED_MIN_REPAIRS` ($60k, Matt's ballpark). The gate refuses repairs ≤ 0.
- **The full run's floors apply** (`floorBrickedRepairs`): a gut job or teardown in the agent's
  words or the remarks prices at $150/sqft (`gutSignal`). Matt's calibrated $/sqft floor for the
  house's age applies once he has applied one in Lessons. Neither ever lowers a figure, and the
  calibrated ARV haircut stays on the comps path.
- **The gate holds** a turnkey read (Bricked's as-is ≥ 90% of its ARV, `BRICKED_TURNKEY_SHARE`) and a
  gut or teardown house (`repairsSource: "gut"`). Both stay a draft with the reason in `brickedHeld`.
- **The label reads Bricked's grading.** `is_renovated` comes back null; a comp with
  `renovation_score ≥ 0.7` (`RENOVATED_SCORE`, price-bricked.js `isRenovatedComp`) is renovated. The
  draft keeps the house's own condition grade and renovation score (`draft.bricked.subject`).
- **Lessons sees Matt's pricing.** The draft carries `autoUnderwrite.machineRepairs` and
  `machineRepairsSource` (bricked, size, gut or calibrated), whether or not it sent. Publishing it
  stores `offer.publishedFrom {source, arv: [machine, his], repairs: [machine, his], sqft, yearBuilt}`
  (shared/calibration.js `publishedFromOf`), which `calibrationReport` reads. It is not a revision:
  revisions are read as negotiation history ("first offer", "we moved on price").
- **The bot.** `MATT_PRICES_LINE` speaks only to houses with no number in OUR OFFERS. A house the
  machine priced follows the book.

**Check:**
- New drafts show `brickedHeld` "turnkey: …", "no repair estimate" or "gut job or teardown" where they
  apply.
- `autoUnderwrite.machineRepairs` is on each Bricked draft.
- A published draft has `publishedFrom`.

### A shorthand address, and a run a redeploy killed (2026-09-16)

**Short addresses.** Agents write "34418 54th Ave S" — no city. A geocoder
given only that puts it in another state at street precision or nowhere
("couldn't locate … on the map" held three runs on 2026-09-16). Before the
geocode, `completeAddress` (shared/us-address.js) finishes the line from
what the contact record already knows, best first: a full address we hold
for this agent on the same street (the listing hook at import, the outreach
text, Subject Property), the contact's own city/state, the county off their
outreach batch tag (`agent-outreach-…-king-wa` → "King County, WA"), and
the bare line last. The run's warnings say `address completed: "…" → "…"`.

**Vanished runs.** An underwrite lives in memory; a deploy in the middle of
one (Boots Swan's 3925 SW 317th, 12:56 PT, three deploys 12:55–12:58) kills
it with no note, no draft, no tag change. `restartVanishedUnderwrites`
(auto-underwrite.js) runs on the 15-minute tick: any reply draft from the
last 12 hours whose `start_underwrite` action says "done", older than 20
minutes, with **no row at all** for that agent on that street (no offer, no
held or failed draft, no job in memory) is started again from the draft,
once (`uw_restart:{draftId}` on the timeline). Log line: "underwrites
restarted for <location>: …".

### Where comps come from

Two Settings dropdowns, both defaulted to the cheap path:

**Comps from — `zillow` (default) or `realestateapi`.** Zillow scrapes the sold
map through Apify's `maxcopell/zillow-scraper`, which is the book the operator
already reads by eye and the only source whose $/sqft spread tracks finish
level. RealEstateAPI returns county + MLS records instead; it is authoritative
about *what* sold and vague about what it looked like.

The Zillow path needs no RealEstateAPI account at all — one Apify token covers
both the sold-comp search and the subject's own listing. Two consequences worth
knowing:

- Zillow's sold map has **no subject record**, so the search centre comes from a
  free geocode (`ghl-broker/geocode.js`) and the subject's facts come from its
  Zillow listing. In the manual Comps pane that means beds/baths/sqft are no
  longer auto-filled for you — type them, and the search uses them. Switch the
  source back to `realestateapi` if you want that prefill.
- **When every run suddenly returns nothing.** The Zillow data comes from two
  Apify actors (`maxcopell/zillow-scraper` for the sold search,
  `maxcopell/zillow-detail-scraper` for the subject's listing and each comp's
  photos), and their OUTPUT SCHEMA is not a stable interface. On 2026-09-02
  both were rebuilt with every field renamed — `price` → `listingPrice.amount`,
  `latLong` → `coordinates`, `address` → `listingAddress` (an object),
  `photos` → `listingPhotos`, `homeStatus` → `listingStatus` — and every run
  from that minute reported zero comps and zero photos. Nothing errored: the
  rows arrived and could not be read.

  The tell is in the hold reason. "Zillow returned 21 sold rows for that box
  and not one carried a usable price and position" means the shape moved;
  "returned nothing at all" means the box was empty or the search didn't run.
  Check `https://api.apify.com/v2/acts/maxcopell~zillow-scraper` for
  `modifiedAt` — no token needed — and the store page carries the current
  field list. normalizeRow and fetchZillowPhotos read the curated names first
  and the old ones behind them, so both shapes work; add the new name in front
  when it moves again.

  It moved again the next morning (0.0.91, 2026-09-03T08:48Z), and the store
  page's example row did NOT show it: in map-marker mode the money objects
  arrive as `listingSoldPrice: {currency}` and `listingPrice: {currency,
  formatted: "$345,000"}` — no `amount` on either. 57 rows, 57 zeros, with the
  rename fix deployed. The parser now reads a money object as its amount and
  then as its label. The lesson is the method, not the field: don't verify
  against the vendor's documented example, verify against the LAST RUN. With
  the Apify token (Settings, or `apifyToken` from `GET /api/offers/settings`),
  `GET https://api.apify.com/v2/actor-runs?token=…&desc=1` lists the recent
  runs and `GET /v2/datasets/<defaultDatasetId>/items?token=…` is exactly what
  the broker was handed. Costs nothing and takes a minute.
- **When the AI scan fails with "disallowed by the website's robots.txt".**
  Anthropic fetches a `url` image source itself and honours robots.txt;
  Zillow's photo CDN (`photos.zillowstatic.com`) forbids it, so every scan of
  a Zillow-sourced listing 400'd before a photo was looked at, and comp grading
  came back "unknown" for every comp by the same path. Since 2026-09-03 the
  broker downloads the photos and sends them inline as base64
  (`loadImageBlocks` in `rehab-scan.js`), preferring Zillow's 1024px `-p_f`
  rendition (~200 KB) over the carousel's 1536px one (~650 KB) so forty of
  them fit the API's 32 MB request cap. If the error ever comes back, a
  `source: {type: "url"}` image block has crept in somewhere.

- **When an address won't geocode.** The geocoder asks the US Census (TIGER)
  first and OSM/Photon second, both free and keyless, and tries several
  spellings of the address at each. If neither can pin the house it falls back
  to the centre of the ZIP or the city and *labels* that — an auto-underwrite
  centred on a centroid always holds for review, and the Comps pane says so
  above the board. Photon alone used to be the whole of this, and it has no node
  for a great many ordinary US houses, which failed those runs outright.
- **A centroid is the symptom of a bad address parse, not of a bad house.**
  Every "zero comps, no ARV" run so far has traced back to one: the search was
  centred half a mile to twenty miles off and the comps around it are somebody
  else's neighbourhood. The rewrites on the ladder each exist for a live
  failure — a missing comma before the city ("Riverview Way E Enumclaw"), a
  street with no type ("2614 S 54th"), a unit number, a spelled-out ordinal.
  When a run holds on a centroid, look at the address FIRST: paste it into the
  Comps pane, and if that comes back on the wrong part of the map the fix
  belongs in `queryLadder`, not in the comp bands.
- **The run works from the address that resolved, not the one that was typed.**
  TIGER answers "2614 S 54th" with "2614 S 54TH ST", and that canonical form is
  what then goes to Zillow, onto the Subject Property field, into the duplicate
  check and onto the letter. The contact note says so ("resolved from …") so the
  agent's own words are still on the record.
- Zillow **search** rows carry no `yearBuilt` at all (verified: 0 of 78 on a
  live pull). Since 2026-09-16 the most similar comps in each ring get theirs
  from the detail actor — see "Year built, bought" below. A comp that wasn't
  looked up still abstains on era rather than being penalised.
- Zillow's sold map returns condos, townhouses, multi-family and vacant land
  alongside houses (9 of 33 within half a mile on that pull). Comps are matched
  to the **subject's own** `homeType`, read off its Zillow listing: a condo is
  valued against condos, a house against houses. With the subject's type known,
  a comp whose type Zillow didn't report is dropped — an unconfirmed match is
  not a match, and nobody is watching an unattended run. When the subject's own
  type is unknown, it falls back to excluding the types that are wrong for a
  house rather than stopping.

  The search URL asks Zillow for that type too (verified: 77 rows unfiltered →
  63, all single-family), but that is only an optimization — `filterComps` is
  what guarantees it.

  Consequence worth knowing: **condo and townhouse subjects will hold far more
  often.** Half a mile around that Tacoma address held 24 single-family sales
  but only 1 condo and 6 townhouses, and the price proxy needs 6 to rank. That
  is the correct outcome — a condo comped against houses is worse than no
  number — but it means the automation is really a single-family tool until a
  denser market says otherwise.
- A search row's top-level `price` is an abbreviated LABEL — `"$1.23M"` — and
  the `unformattedPrice` the actor's docs advertise does not exist. The real
  number is `hdpData.homeInfo.price`. `parseMoney` understands the suffix and
  rejects anything under $1,000, because a comp parsed as `$1.23` clears every
  other filter in the file and guts the ARV.

**One loose pool, ranked — the most similar first (2026-09-16).** The pull
uses the pool bands (beds ±1, baths ±1, size ±30%, houses only, half a mile —
`UW_POOL_*` in `auto-underwrite.js`), plus era ±15 years once a comp's year
built is known (`UW_POOL_YEAR_TOLERANCE`). That door is as wide as it was, on
purpose: Matt's call was fewer holds, not tighter bands. What changed is who
inside it carries the number.

Every comp in the ring is scored by `similarity` in `shared/comp-match.js` — a
0–100 closeness, not a vote count. Distance leads (full marks inside 0.15 mi — a quarter
mile before 2026-10-06 — nothing at the ring edge), then size (±10% or ±300 sqft is a full match,
nothing at ±30%), beds (exact, or 40% for one off), baths, year built (full
inside five years, nothing at 15, and weighted above beds since 2026-09-24),
sale recency, and lot when both are known.
A fact nobody has leaves the denominator, as the old scorecard's did. The
scorecard itself stays for the ✓/✗ lines in the pane's tooltip.

Why: the old scorecard counted pass/fail over nine criteria, and on Zillow rows
only about five were knowable (no year built, stories, material or
subdivision), so a whole ring tied at 4/5 and the pick fell to $/sqft. The
price proxy then ranked the **whole ring** by $/sqft and called the top 35%
renovated — so the priciest houses nearby (bigger lots, newer, better streets)
were the ARV evidence and the similar-but-cheaper renovated sale next door
lost. The post-mortem of 2026-09-10 found buyers pay ≤70% of ARV less repairs
and the three dead deals were priced off ARVs that were too high.

**Year built, bought.** No Zillow search row carries it, so era never counted.
The detail actor does — the same batched call the multifamily path was already
making for unit counts and keeping only the units from. Now each ring looks up
its `UW_ENRICH_CANDIDATES` (20) most similar comps in one detail run
(`fetchZillowFacts` in `rehab-scan.js`: year built, lot, size, beds, baths,
units, last sale), keeps the facts a day per street so a retry, the queue or
the Comps pane pays nothing twice, and merges them onto the search rows without
touching the price or the sale date (`mergeFacts`). The 1 mi ring only buys
addresses the half-mile ring didn't. Cost: one detail run of ≤20 addresses per
ring reached; a multifamily pays nothing extra. `UW_ENRICH_CANDIDATES = 0`
switches it off and the run prices on the search rows alone, as before. The
run's warnings say `N in the ring, M with a year built, ARV set match 84` so
the dials can be tuned after a week.

**Renovated comps decided by — `price` (default) or `ai`.** ARV means *after
repair* value, so it has to rest on comps that were themselves renovated.

`ai` reads each comp's sold listing photos with a vision model. It is the
accurate answer and it is expensive: a scrape plus a multi-image call per comp,
which is the single slowest and priciest stage in the whole pipeline.

`price` takes the top of the **$/sqft** spread — but inside the
**`UW_SIMILAR_CANDIDATES` (10) most similar comps**, and the top
`UW_PROXY_SHARE` (half) of those. Similar first, then price: inside ten houses
that are already the closest in distance, size, beds, baths and era, most of
what is left to explain the $/sqft spread *is* condition. Two details keep it
honest:

- It ranks by $/sqft, not by price. Even among close matches the biggest house
  usually posts the biggest number, so ranking on price would mostly
  re-discover square footage.
- It refuses when there are fewer than 6 priced comps among the candidates.
  Calling the best 3 of 3 "renovated" is circular, so the run widens to the
  1 mi ring (the widest since 2026-10-02; it was 1.5 mi) and, failing that, takes the gut check (2–5 priced comps, the top
  three by $/sqft, said in those words) or holds.

The ARV set is then the best-matching four of the marked tier, size-fit first
(±25%), exactly as before. `proxy.reason` leads with `most similar 10 of 41:`.

**How the ARV is weighted.** `deriveArv` (`shared/arv.js`) brings each sale
to today first — `timeTrend` regresses $/sqft on months-since-sale over the
**whole ring** (never the four ARV comps), abstains under eight dated comps or
six months of spread, and is capped at ±1%/month — then applies the usual
half-$/sqft size adjustment, and takes the **similarity-weighted median** (a
comp's weight is its score, floored at 0.2; a comp with no score weighs 1, so
hand-picked and captured comps count fully). The basis now leads with the
reach of the evidence, because the offer document cuts it at 80 characters:

    4 comps · match 84 · within 0.4 mi · size ±12% · built ±8 yrs; 4 comps
    (renovated/updated), size-adjusted to 1,890 sqft, time +0.3%/mo

Marked comps carry `conditionSource: "price"` everywhere they travel, and the
review panel says "condition by $/sqft" rather than letting it read like
someone looked at the kitchen.

**The Comps pane** ranks and preselects by the same score: the chip is the
0–100 similarity (tooltip: each factor's share, then the ✓/✗ criteria), the
route enriches the subject and its twenty most similar comps in one detail
batch — which is also how the subject's beds/baths/size/year/lot fill in
again — and the ARV suggestion uses the board's own time trend.

**Same side of the main roads, and location before age (2026-10-06).** Matt
on 2325 48th Ave SW, Tumwater: "it's picking stuff that is ON THE OTHER SIDE
of a main road, we need to skew towards stuff that is in the same
neighborhood, vicinity, same side of a main road". All four comps carrying
that ARV were new builds across Trosper Rd SW ($860K–1.23M, ARV $922K). Six
sales within 0.4 mi on the house's own side ($485–694K) carried nothing,
because they were built 2005–2014, outside ±15 years of a 1989 house. That
left the half-mile ring too thin, and the run went a mile out.

- **The map.** `fetchBarriers` (`ghl-broker/site-context.js`) makes one free
  Overpass query per run for the square holding the whole ring: OSM
  motorway/trunk/primary/secondary/tertiary, `railway=rail` and
  `waterway=river`. Ramps, creeks and residential streets are left out.
  Trosper is tagged tertiary right there, so a secondary-and-up line would have
  missed the case that asked for it.
- **The check.** `shared/same-side.js` draws a straight line from the house to
  each comp and records the barriers it crosses on `comp.side.across`. A
  crossing within 30 m of either end is the house's own frontage, so it
  doesn't count.
- **Every run, on by default, fails open.** The map is cached a day, runs
  under the comps pull, and never throws. When it doesn't load, comps carry no
  `side`, rank as before, and the note says "side of the main roads not
  checked".
- **Ranking.** `similarity` gives "Same side" weight 25. Distance went 25 → 30,
  with full marks only inside 0.15 mi (was a quarter mile).
- **The ARV.** `gradeByPriceProxy` judges the house's own side first.
  Across-the-road comps only top it up to the 6 the proxy needs, and the ARV
  set ranks same side first. A basis that still uses one says "— 1 across
  Trosper Rd SW".
- **Location before age.** Inside each ring, when the ±15-year band leaves too
  few comps to carry an ARV, same-side houses outside the band come in. They
  are still scored down for age. Only if that fails does the run widen to the
  next ring. The note says "kept the search close and let in same-side houses
  outside that band".
- **The pane.** It gets the same map from `GET /comps` (20 s budget, not past
  1.5 mi). It pre-ticks same side first, tags a row "across Trosper Rd SW",
  and never pre-ticks the house's own earlier sale ("this house").

Tumwater replayed offline: the old logic gave $922K off the across-road lots.
The new logic stops at half a mile with six same-side sales and gives $589K.
That is low against the house's own $690K sale (Nov 2024) and the same-size
Blackstone sale at $694K. Four of the six are ~900 sqft smaller, and the
half-$/sqft size adjustment holds them down. That is the next dial if
Tumwater-shaped houses come in short.

**Wiring it.** There are two front doors. Use the first one if you have a
qualifying bot; it is cheaper and more accurate.

### Buyer view checks (2026-10-02)

**Why these exist.** After a run of deals fell through, every buyer thread with a reply was read: 539 threads with calls, 296 of them substantive. Most of what buyers passed on could have been checked before the offer went out.

| What buyers said | Buyers | What it means |
|---|---|---|
| Rehab too low — never once "too high" | ~26 | Scope was missing, not marked down. Contingency is already 10%. |
| ARV too high | ~16 | Buyers were 10–16% under us. The causes: the size on record, the garage, a short basement, comps that were stale or taken from a ZIP median, and cheaper houses already listed. |
| The street | ~12 | "busy rd", "double yellow is busy street" |

One case set the balance for the whole design: on the Mamer listing the agent agreed with our ARV and rehab, and our $326k still lost to a $425k cash offer. So every check:

- fires only on evidence about that house;
- is measured against the comps;
- is capped;
- prints its reasoning;
- can be removed by hand.

All the logic lives in `shared/underwrite-checks.js` (`buyerView`), which calls `site-check.js`, `arv-checks.js`, `rehab-checks.js` and `house-facts.js`.

**The switch.** Settings → Advanced → Automatic pricing → *Buyer view checks*, stored as `settings.underwriteChecks`.

- The master `enabled` switch defaults to **false** and stays off until Matt has seen the backtest.
- Each check (`site`, `layout`, `actives`, `rehab`, `flags`) has its own switch. These are on by default, so turning on the master switch turns on every check Matt chose.
- `normalizeUnderwriteChecks` clamps every number to a sane range. A cut can never become a premium.

**What each check does.** Nothing here sends anything or holds a run. Each check's output becomes a line on the note, the editor and the package.

- **Street (`site`).** One Overpass query covers the house and every comp (`ghl-broker/site-context.js`).
  - **A busy road** (−5%): the house fronts a secondary road or bigger, or sits within 35 m of one, within 175 m of a primary/trunk road, or within 250 m of a motorway.
  - **Commercial land within 50 m** (−5%). **A rail line within 150 m** (−6%).
  - **Each cut is scaled against the comps.** It is multiplied by the share of ARV comps that don't share the trait, so a busy-road house comped against busy-road sales isn't cut twice.
  - **A quieter house gets a credit.** If the house is quieter than its comps, it gets up to 3% back.
  - **When the street can't be checked,** the warning reads `street not checked (…)` and the run prices without the street check.
- **Layout (`layout`).**
  - **Size.** A size more than 10% over the record is replaced by the record. A basement the listing calls low-ceilinged isn't counted.
  - **No garage** when the comps have one: −3% times the share of comps that have one.
  - **A lot under 60% of the comps' median:** −2% times the share.
  - **A missing bath.** If the house has fewer baths than the ARV comps and 3 or more beds, a bath ($25k) goes into the scope, since the ARV assumes it. If you remove that line, the ARV is re-run on same-bath comps.
- **Today's listings (`actives`).** One Zillow for-sale/pending pull per run, about $0.15, cached for a day (`pullZillowActives`).
  - The ARV is held to the size-adjusted median of the renovated-looking half of the most similar listings.
  - It needs at least 3 listings, and it never cuts more than 20%.
  - A sold row is never treated as a listing, and the house's own listing is never its own ceiling.
- **Rehab (`rehab`).** These become visible "Buyer allowance — …" lines in the scope.
  - **Systems:** built before 1980, electrical $4k plus plumbing $5k scaled to size; before 1950 it's a rewire and repipe at double. Waived when the photos grade the system good, the remarks say it was updated, or the scope already prices it.
  - **Photos:** any area graded poor that has no line in the scope gets the matching catalog line.
  - **The listing's own words:** water damage, mold, roof, foundation, sewer. Fire or a house carved into rooms is flagged rather than priced.
  - **Cleanout:** from the photo scan's new `contents` field, or the remarks.
  - **Distressed floor:** a distressed listing's rehab is held to at least 8% of ARV and the size band's light floor.
  - **Ceiling:** the allowance lines never push the scope past `heavyCeiling`.
- **Flags (`flags`).** These are never priced:
  - the listing is on the market, or how long it's been listed and any price cuts;
  - septic, an easement, a right-of-way, unpermitted work, an HOA, a land lease;
  - a thin buyer pool: ferry-only ZIPs, an ARV over $1.5M, under 1,000 sqft;
  - comps more than 6 months old in a falling market.

**Removals stick.** Each removal is stored in `snapshot.checks.declined`, as `{ arv:[keys], rehab:[keys], cap }`. A retry reads it from the draft it replaces.

**Where the checks show up.**

- **The run note** gets a "Buyer-view checks:" block. It includes the numbers before the checks whenever they moved.
- **The Comps pane** shows a *Buyer view* box with auto chips (×), the listings line, and the flags.
- The same box says when the ARV comps have a bath the house doesn't, so your repairs cover it. (The Rehab pane's *What a buyer will price* went with the pane, 2026-12-16.)
- **The Today offer panel and the offer detail** show *Buyer view*, read from `offer.checks`, which also appears on lean rows.
- **Dispositions:**
  - The package and the blast say "septic" and "incl. systems".
  - The package has a "Worth knowing" line.
  - The bot's deal line carries "about the house".
- **Blasts.** A buyer whose saved dealbreakers ("busy streets", "Vashon Island (too far)", "off-market only") the house hits is never sent the deal (`buyerDealbreakers`, `pickDealBuyers`). This only ever narrows who gets a blast.
- **Lessons** shows *Why buyers passed — last 30 days*, and adds recommendations: `buyer_view_on`, `site_cut_deeper`, `site_cut_lighter` and `rehab_floor_higher`. Each one can be applied.

**Pass reasons.** A buyer's no is now filed under `arv`, `layout`, `location`, `legal` or `exposure` when that's what their words say. `area` still means the buyer's own territory. Older reasons are recoded when they're read and are never rewritten.

**Verify the Zillow field names before trusting the layout checks.**

- `houseFactsFromDetail` (`rehab-scan.js`) reads `resoFacts` fields: above- and below-grade area, garage, sewer, HOA, and `priceHistory`.
- None of these were checked against a live detail row when this was built.
- After deploying, run one quiet backtest on a single house and look at `job.snapshot.subjectInfo.house`. If a fact comes back null when the listing obviously has it, read the field names off the last detail-actor dataset (the Apify method above) and fix the parser.

**The backtest — run it before switching the checks on.**

- The route is `POST /api/offers/automations/underwrite/backtest { items: [{ address }] }`.
  - Each item runs a quiet fill run with the checks forced on.
  - Nothing is written to GHL or the store.
  - Poll each job with `GET /automations/underwrite?jobId=`.
- **Step 1:** `node scripts/underwrite-backtest.mjs` prints the houses and the cost (about $0.6–1.6 each) and runs nothing.
- **Step 2:** `--go` actually runs it. Add `--recent 20` for the newest auto-underwrites, and `--buyers buyers.json` (local only) for what buyers said each house was worth.
- **The pass bars:**
  - Deals that sold must stay within 5% of what the buyer paid.
  - Deals that died must come down toward the buyers' numbers.
  - The median change in the buyer line is the acceptance risk.
- **Caveats:** today's listings and the street aren't what they were when a past deal was priced, and a subject that has since sold may show up in its own comps. Read the results as a direction, not a verdict.

**Re-reading the threads.** `node scripts/buyer-objections-report.mjs` repeats the tally. It is read-only, prints ids only, and writes quotes only to a local file with `--quotes`.

### Calibration from your own revisions (2026-10-15)

From the funnel review: our number fell after the agent saw it on 35 of 305
houses, and hand and machine first numbers were cut about equally (12.6% and
11%), so the inputs are the problem: rehab read low off the photos, ARV read
high. When Matt revises an auto-underwrite by hand, the machine now learns how
far off it was.

- **Recorded.** Every revision (`offer.revisions[]`) now carries `by` (`you`,
  `requote`, `counter_band`), and `arv` and `repairs` as `[from, to]`, plus the
  house's `sqft` and `yearBuilt` off the snapshot (`routes/offers.js`
  `revisionInputs`). Only revisions made from 2026-10-15 have them.
- **Read.** `calibrationReport` (`shared/calibration.js`) looks at a person's
  revisions of auto-underwrites (one correction per offer: the machine's
  figures before the first, his after the last) and adds two recommendations
  to **Lessons** (`GET /api/dashboard/lessons`), the same shape as the rest:
  - `rehab_psf_floor`, by era (built before 1950, 1950–79, 1980 on): at least
    5 corrections in the era, at least 60% of them raising the rehab; the floor
    is the $/sqft a quarter of his revisions run under;
  - `arv_haircut`: at least 5 corrections, at least 60% lowering the ARV; the
    cut is his middle cut, at most 15%.
  With fewer, Lessons says "Not enough of your revisions yet to calibrate:
  N of 5" (`calibration.note`). Apply works as for every other row; it saves
  the whole `underwriteCalibration` block.
  A figure that is not a read of the house is left out: a rehab over the ARV
  or over $2M (`CALIBRATION_REPAIRS_MAX`), or an end on a revision whose price
  was zeroed (`to` 0). The save takes any number, and one typo'd rehab
  (2026-11-03) was once the fifth point of its era and made a floor on its
  own. Only the side calibration reads is judged. The start (the publish
  record, else his first revision's "from") never moves: when the machine's
  read there is not believable, the offer is left out. The end is his last
  revision whose own figures are believable and whose price is above 0, else
  the publish record, so a typo his next save corrected still counts the
  corrected rehab.
- **Applied.** `settings.underwriteCalibration = { rehabFloorPsf: [{beforeYear,
  psf}], arvHaircutPct }`, absent by default (`effectiveSettings` leaves it
  absent; absent changes nothing). When set, the underwriter takes the haircut
  off the ARV (the basis says "calibrated: less N%") and, when the scan priced
  a rehab and the house has a size and a year built, adds an allowance line up
  to the era's $/sqft — never past the heavy band's top, so it can't hold a
  run. `job.calibration` says what it did.
- **Check it.** Lessons shows the rows or the note. After Apply, a new
  underwrite's ARV basis and warnings name the calibration.

### Houses we lost and what they went for (2026-12-05)

Whether we lose houses on price (within 5–10% of our number: money left at
the walk-away) or on supply (far past it: the effort belongs in sourcing).
The data was stored and nothing read it.

- **Read.** `lostBy` (`shared/lost-by.js`) over the lean offer rows
  `GET /api/dashboard/lessons` already reads for the calibration (no new
  read), served as `lostBy`. One row per house where our number went out
  (`wasSent`), every offer that went out ended dead (`passed`, `we_passed`,
  `unavailable`, `no_response`) and none became a deal (a deal that fell
  through is the post-mortems'). A house is still open, and not counted,
  while any row on it is not dead and either went out or carries the
  agent's number: a `countered` row counts sent or not, because the bot
  files their number as a counter on a row whose number never went
  (offer-stage.js). A `new` row priced again that never went out, with
  nothing from the agent, does not hold it open. A house whose number never
  went out is not counted.
  - *Ours*: the higher of the engine's walk-away (`pricing.walkAway`) and
    `cashAmount`, on the row whose number moved last (`pricedAt`). A hand
    revise keeps `pricing.walkAway` when it raises the offer over it, and
    then the offer is the most we would pay.
  - *Theirs*: what it sold for after we offered (`priceWatch.sold`), else the
    agent's own number, whichever they said last: a counter (`counter`, or a
    `countered` history row with an amount) or a pass note that opens
    "Their number ($X)" (the note reply-agent.js files when it passes on a
    counter). A house with neither is left out.
  - `gapPct` = (theirs − ours) / ours. The summary: `n`; `within5` /
    `within10` and their shares `within5Pct` / `within10Pct`, the houses
    lost by a margin (theirs over ours by more than 0 and no more than 5% /
    10%); `medianGapPct`; `atOrUnder`, the houses that went at or under ours
    (in neither band: a sale far under ours is no close miss); `byMonth`
    (the month our number went out) and `byGrade` (the engine's grade,
    where the engine priced it).
- **Lean rows carry two more keys** for it: `soldAfter` (`priceWatch.sold`)
  and `engineWalkAway` (`pricing.walkAway`), only when there is one. Both
  backends: `leanDocSql` (`jsonb_strip_nulls`) and `leanOfferDoc`, kept by
  `toListOffer`. Never `priceWatch` or `pricing` themselves: machines read
  those off a row.
- **The engine era (audit 2026-12-10, L4/L6).** Most houses the engine
  prices it prices in the shadow, so its grade and walk-away are on the
  house's record, not the row. The route reads a year of `house_pricing`
  (`listHousePricing` with `since`, `v2.grade` / `v2.walkAway`) and passes it as
  `engineByHouse`. A lost house the engine priced carries `engine { grade,
  walkAway, gapPct }`: theirs against the engine's walk-away. *Ours* stays
  what went out. The summary adds `engine` (those rows, against the
  walk-away) and `engineUnsent`: houses the engine priced whose number never
  went out, every row dead, with a sale or a number of theirs. They are not
  lost by us, so they stay out of `n`.
- **A counter at or under our offer is not their number.** The model
  sometimes files our own number, or an agreed price, as their counter. In
  `agentsNumber` a counter at or under the cash offer is skipped. A house
  whose only number of theirs was such a counter is left out and counted as
  `counterAtOrUnder`. A sale under ours still counts in `atOrUnder`. On the
  12-10 book: 84 rows → 79, median gap 25.2% → 25.9%, 5 set aside.
- **Shown.** Reports → Results, the fold *Houses we lost and what they sold for* (on the Lessons page, as *…what they went for*, until 2026-12-16): the summary
  line, by month and by grade, the engine lines (its walk-away, the houses it
  priced that never went out, the counters set aside), then one row per
  house closest first (offer id link, our number, theirs, gap, source, the
  engine's grade and walk-away).
- **Report only.** It never moves the counter band, a price or a setting, and
  nothing but Lessons reads it.

### Subject Property

One contact field, `subject_property` ("Subject Property"), answers: *if I
underwrote something for this agent right now, which house would it be?*

**Which house, when the field is stale.** The field (or the workflow body)
is a standing answer, and standing answers go stale — set on Monday's house
while Tuesday's thread is about a different one. So the underwriter reads
the newest slice of the thread anyway and lets the conversation referee:
of the standing address and every address the record has seen this agent
raise, whichever was mentioned *last* in the thread wins. A different
winner is used with source `thread`, a warning is logged ("subject property
was stale: X → Y"), and Subject Property is rewritten to it. Nothing from
the candidate list mentioned in the thread → the standing answer holds.

- **Seeded** at outreach import from the hook address — the listing that made us
  reach out.
- **Kept current** by the AI conversation sweep (it is an agent enrich field) and
  by any auto-underwrite run that reads an address from the conversation. Your
  GHL conversation bot can write it too; the key is `subject_property`.
- **Read** by the auto-underwrite when the webhook body carries no `address`.

It is deliberately **not** in `OUTREACH_FIELDS`, which the import rewrites
wholesale each time. A re-import seeds it only when the contact has none —
putting the hook address back over a property the agent has since moved on from
would silently re-aim the automation at the wrong house.

Because it is a stored answer someone already committed to rather than a guess
made this second, the field bypasses the high-confidence gate that a
conversation-read address must clear. It shows in the offer's provenance panel
as "Address from: the Subject Property field", so a review can still tell where
the number came from.

*Door 1 — a Tier-1 / qualified trigger (recommended).* If a conversation bot
already qualifies the agent and captures the address, that bot IS the filter,
and its capture is better evidence than a one-shot extraction re-reading the
same thread. Trigger on **Opportunity Created** (filtered to the Tier 1
pipeline stage) or on the **Tier 1 tag being applied**, and hand the address
over:

```json
{ "location_id": "{{location.id}}", "secret": "<AUTO_UNDERWRITE_SECRET>",
  "contactId": "{{contact.id}}",
  "address": "{{contact.subject_property}}",
  "askingPrice": "{{contact.hook_price}}",
  "dryRun": false }
```

When `address` is present the run trusts it, marks the provenance
`address from the GHL workflow`, and **skips the extraction call entirely** —
one less Claude call and one less failure mode. No `message` is needed, which
is what makes an opportunity trigger (where there is no inbound message) work.

Point `address` at whichever field your bot writes. If the workflow can fire
before that field lands, either add a 1–2 minute **Wait** step first or also
pass `"message": "{{message.body}}"` — a blank address falls back to reading
the conversation rather than failing.

*Door 2 — Inbound Message.* No bot, or you want it to fire on any qualifying
text:

1. Trigger: **Inbound Message**.
2. Add your filter. The workflow decides which texts are worth spending on —
   the broker trusts it. Firing on every inbound text is what the daily cap
   exists to survive.
3. Action: **Webhook**, `POST`, to
   `https://offers.shepflips.com/api/offers/automations/underwrite`, body:

```json
{ "location_id": "{{location.id}}", "secret": "<AUTO_UNDERWRITE_SECRET>",
  "contactId": "{{contact.id}}", "message": "{{message.body}}", "dryRun": false }
```

Here the broker reads the address itself. It does **not** rely on the webhook
payload alone: it pulls the contact's last ~40 messages and resolves follow-ups
("what about that one?") against the earlier thread, then refuses to proceed
unless the street number, street name and city are all explicit somewhere in it.
Anything less than high confidence holds for review rather than underwriting a
guess.

Either door: the 24-hour dedupe keys on contact **+ address**, so a second
property surfaced by the same agent runs again while a follow-up about the same
one does not.

It answers `202` in milliseconds — a full run takes 2–5 minutes (the Apify
Zillow scrapes dominate) and the webhook action would time out otherwise.

**Watching it.** Three places, deliberately:

- The offer itself, on Offers (since 2026-12-16; it was a strip of live runs
  and an **AI review** chip): under **Not sent yet** as "Needs a price" when the
  run held, or "Check the price" until a person stands behind the number, and
  under **Needs you** once the agent has waited. Opening an offer shows a
  provenance panel: what address the run read, with what confidence, how many
  renovated comps and photos it used, and the ARV basis string.
- The agent's GHL contact record, moved through `uw-running` → `uw-done` /
  `uw-needs-review` / `uw-failed`, with a note at each end carrying the ARV,
  its basis, the comps used and the offer link.

Provenance is deliberately **not** a status. An auto-made offer travels the
same road as any other — not sent → sent → countered — so `isAiGenerated` is a
second, independent question you ask a row (`shared/offer-status.js`). Folding
the two together would have meant an AI offer stopped being one once it was
sent, which is exactly when you most want to know.

**When it holds.** A run stops and saves a **draft** rather than publishing if
it can't find 3 renovated/updated comps within 0.5 mi, if the address was read
with less than high confidence, if the ARV fell back to ungraded comps, if
fewer than 8 listing photos were scannable, if the scope lands more than 25%
past the heavy band for the house size, or if the photo scan flagged a possible
foundation problem. The draft carries everything already paid for — comps,
grades, scope — so reviewing it is "tick two more comps and hit Create", not a
restart. The full list is `evaluateGates` in `ghl-broker/auto-underwrite.js`;
that function is the whole safety argument and is worth reading before you turn
this on.

**Cost.** On the defaults (Zillow + price proxy): one Apify search, one Apify
listing scrape, and one Claude vision call for the scope of work — roughly
$0.20–0.60 and under a minute, plus one Claude text call when the address has to
be read from the conversation. Two runs at a time per location.

Switching condition to `ai` adds up to 6 more Apify scrapes and a second vision
call carrying ~36 images, which is what takes a run to $1–3 and 3–5 minutes.
That is the dial to turn if the price proxy is producing ARVs you don't trust in
a particular market.

## Conversation AI (inbound text → a reply, drafted or sent)

An agent texts "still interested in 12 Elm?"; an investor texts "what's the
price on 54th?". A GHL workflow hands each text to the broker, which works out
**who is texting** from their tags, reads **the right record book** — the
offer book for a listing agent, the deal book and buy box for an investor —
and drafts what we would say in the voice set on **Automation → Bot replies** (`/?view=bot`;
called Conversation AI until 2026-12-16, and still called that below and in
the code). A draft waits for a person in that contact's reply box (Offers →
Needs you lists the agents', Deals the buyers'), or, for the
intents that tab has cleared, counts down a few human minutes and sends
itself. It can also **trigger things in GHL** on what it hears.

Why not GHL's own Conversation AI: it is a generic knowledge-base bot that has
never seen the offer we sent this agent or the deal we blasted this investor,
so it can't answer the only question either of them is asking. This one can,
and it is not allowed to invent a number. Code: `ghl-broker/reply-agent.js`
(the pipeline), `conversation-party.js` (who), `conversation-context.js`
(what we know), `conversation-prompt.js` (what the model is told),
`conversation-actions.js` (what it triggers), `conversation-scheduler.js`
(when it sends), `shared/conversation-ai.js` (the config).

**Prerequisites.** Settings needs the Anthropic key. Two Render env vars:
`AUTO_UNDERWRITE_SECRET` (the same webhook credential the underwriter uses)
and `CARD_SENDS_ENABLED=true` — without it nothing goes out, by you or by
itself, and the tab says so. Scopes: `conversations.readonly` to read the
thread, `workflows.readonly` for the workflow picker (see the scopes list
above).

**Wiring — one workflow.** Trigger **Customer Replied** (GHL's inbound-message
trigger; filter Reply Channel to SMS for now). Add **no tag filter**: the
broker routes by the tag rules on the tab and holds, or answers generically,
when a contact carries neither kind. Action: **Webhook**, `POST` to
`https://offers.shepflips.com/api/offers/automations/conversation`, header
`x-underwrite-secret: <AUTO_UNDERWRITE_SECRET>`, custom data:

```
location_id   {{location.id}}
contact_id    {{contact.id}}
message       {{message.body}}
channel       sms
```

(`/api/offers/automations/reply` still works — it is the same handler.) Add
`party: agent` or `party: investor` only if the workflow already knows; it
overrides the tag rules. Then **switch GHL's Conversation AI off** for these
contacts (location setting, or a "Conversation AI: disable" action at the top
of the workflow) — otherwise both bots answer the same text. It answers `202`
in milliseconds; the draft is written in the background.

**Who is who.** The tab's routing card holds two comma lists of tag patterns
(`*` is the only wildcard): listing agents (`agent`, `agent-*`) and investors
(`investor`, `investor-*`, `dispo-*`, `disposition-*`, `on-deal`). A contact
matching both goes to the party the card says wins. One matching neither is
handled per the card: **classify** (the old GHL "master bot", reduced to one
cheap structured call — is this an agent with a property we could buy, or a
buyer who wants a deal from us?) answers from that playbook and, on a
confident read, stamps the party's first plain tag so the tags decide next
time; when the words don't settle it, it drafts the generic clarifying reply
("is this about a listing you have, or are you looking to pick one up?"),
which never auto-sends. **Hold** leaves a note and writes no draft;
**generic** skips the read. This deliberately does not use `inferContactType`
from the enrichment code, whose substring rules call an agent who was tagged
into a dispo blast ambiguous.

**Before any of that: opt-outs and photos.** A short text that starts with
one of the opt-out words (`stop`, `unsubscribe`, `remove`, `cancel`, `quit`,
`end`) or contains one of the phrases (`wrong number`, `do not text`, …) gets
**silence** — no goodbye, no confirmation — plus the opt-out tags (`stop bot`,
`dnc` on the starter) and any reply counting down to that contact is
cancelled. No model call is made. "Wrong person", "wrong guy" or "wrong
Matt" said to us ends the same way as "wrong number" (2026-12-05,
`saysWrongPerson`). The model can also read an opt-out the
words missed ("lose my number", plain anger); it ends the same way. Point a
GHL workflow at the tag to set DND. Since 2026-11-09 an opt-out on any
channel stops every machine text and email for good: what counts, and what
still goes, is in **Opt-outs: any channel stops every machine send** below. A message that is only a photo gets the
canned line ("Thanks for the images, taking a look!") — pass the attachments
to the webhook as `attachments` (a list, a URL, or a count) so an empty body
isn't refused.

**Addresses on flyers (2026-10-22, `media.readAddresses`, off by default).**
With the switch on ("Read the address off flyers and screenshots they send",
Photos and attachments card), the pictures and PDFs they sent since our last
text, by text or email (attachments, and pictures placed in an email body),
are read by one vision call for the printed street address and nothing else
(`ghl-broker/photo-addresses.js`, metered as `photo_addresses`, a few cents).
The burst is read back from GHL (needs conversations.readonly), so a second
photo text that replaces the first one's waiting reply still sees both. Each
address leads the message as `[photo → address]`, the way a listing link
becomes `[listing link → address]`: the reply is drafted from those lines,
never from the picture, and in skeleton mode every one becomes an agent +
address draft. More than four addresses in one burst (a comps sheet) reads as
none. Pictures are cached six hours by URL, so a burst is paid for once.

**Answers by email are read in their own words (2026-11-09).** GHL lists an
email thread as one stub. Its body is the thread's FIRST email (ours, when
they answered our email), marked inbound at the time of their reply, with no
attachments. The bot's transcript (`enrich.js` `buildTranscript`, which the
reply, the send-time "did a person answer?" read and the underwrites use)
read that body, so an agent's emailed answer showed as our own pitch on a
THEM line. Now the transcript reads the emails inside the stubs
(`ghl.js` `withEmails`, `/conversations/messages/email/:id`): each email is
its own line with its real direction and time, the quoted thread under it
cut (`shared/gmail.js` `cutQuotedHtml`, then `emailReplyText`). An email of
theirs with no words of its own adds no THEM line, and a stub over several
emails that wasn't read adds no line at all. At most 5 email reads per
transcript (`EMAIL_READS_PER_LIST`, `maxEmailReads`), newest first; each
email is read once per process. `listConversationMessages` keeps the stubs
unless a reader asks (`emails: true` or a shared budget), and the bulk scans
(the enrichment sweep, a deal's buyer read, investor suggestions) pass
`maxEmailReads: 0` and read as they did.

**The page** (Automation → Bot replies, 2026-12-16). A status bar (on or off,
"At most N automatic texts a day"), then three closed groups and one Save
that stays on screen: **How the bot writes** (who it is, texting rules, house
rules, examples, answers), **What it may send** (playbooks, following up,
when it sends, counters, buyers who push back, too low, opt-outs) and
**Advanced** (everything else, the starter playbook and History). Where this
file says "Conversation AI → More settings" it means Advanced. Save reads the
stored settings again and writes only what was changed on the page
(`botToSave`), so a tab left open can't turn the bot, or a reply that sends
itself, back on.

**The starter playbook.** "Load starter playbook" under Advanced fills the
persona, rules, examples, routing, texting rules, opt-outs and both playbooks
with the Shep Flips setup consolidated from the three GHL bots it replaces
(2026-09-04): the master router is the classify step; the acquisitions bot is
the agent playbook (Tier 1 = has a deal or a new property → `tier-1`, Tier 2
= open to investors → `tier-2`, Tier 3 = passed → `tier-3`, mirroring the
Acquisitions pipeline stages); the dispositions bot, which had been a copy of
the acquisitions prompt, is written properly for the first time. Its goal is
a **walkthrough** — a buyer who walks a house buys a house — so it steers
toward "want to get eyes on it this week?", offers once and drops it rather
than nagging, and asks which day without ever confirming a time (interested →
`investor-active` + Tier 1 Disposition + link to the deal + a suggested
dataroom link; wants to buy / walk it → ask-first `investor-hot` + link, so a
person sets the actual time). **Workflows.** The bots used to drop a contact
straight into the GHL workflows `TIER 1` / `TIER 2` / `TIER 3` (Agent
Wholesale Automations) and `Tier 1 Disposition` / `Tier 2 Disposition`. The
starter does the same — `add_to_workflow` on the tier rules, alongside the
tags — by matching those names, which needs the `workflows.readonly` scope on
the Private Integration so the list is visible (`matchStarterWorkflows` in
`shared/conversation-ai.js`; without the scope the rules are tags only and
the action editor takes a pasted workflow id). Enrolling a contact needs only
`contacts.write`. A DND workflow on `stop bot` or `dnc` is worth adding.
Nothing in GHL needs to classify, tag tiers or reply any more — switch those
bots off.

**Memory.** With the Memory card on (the starter turns it on), every reply's
model call also returns what is NEW about the person — personal details, the
areas they work or buy, a property event ("7 Pine Ct | sent us the listing"),
an investor's price band, types and rehab appetite — and `applyProfileUpdates`
files it into the same CRM fields the nightly enrichment sweep keeps, through
the same merge rules (facts union, history ledgers dedupe and keep the
newest), so the two never fight. The transcript it reads includes the most
recent call transcripts (default 2) when GHL has them. The prompt's PERSONAL
TOUCH rule then lets the reply lean on that once, lightly — "thanks again for
the Tacoma addresses", "hope the surgery went well" — never every message,
never as surveillance. Each draft row and its note say what was filed.

**Hands off.** A contact carrying a hands-off tag (`stop bot`, `bot-off` on
the starter — the same tag the opt-out writes) gets no draft, no send, no
note. So does anyone you are actively working a deal with, which needs no tag
to remember. Two sides:

- the **agent or seller** on a property at `under_contract`, `buyer_found`
  or `assigned` — an accepted offer turns outreach into a negotiation you
  are handling yourself;
- the one buyer marked **`committed`** on one of those deals — the person
  signing the assignment. Past that the deal is paperwork.

**`evaluating` is not a handoff.** It is every buyer actively weighing the
deal, a dozen of them on a good blast, and working them is the job: the
investor playbook's goal is getting them to *walk the property*, and the bot
keeps talking to them until they sign or pass. A buyer who **passed** is free
for the next deal. A buyer never linked is still the bot's to pitch — that is
the blast itself, which tags rather than links. A closed or fallen-through deal releases everyone. The routing
card's "People you're already working" can narrow this to the acquisition
side only, or switch it off. Both checks run before the model call, so
neither costs anything. The stand-down window ("stand down after you reply")
is **never under 30 minutes** (`HUMAN_ACTIVE_MIN_FLOOR`, default 45; the page
can lengthen it, not shorten it). It shipped at 0 on 2026-09-07 because Matt
works the outbox by hand and wanted the bot to pick back up around him — and
on 2026-09-16 it answered Angela Jaeger three minutes after he had ("I'm an
assistant on Matt's team keeping up with texts!"); she closed the thread as
"Totally AI". Once a person has jumped in, the bot stays out for at least half
an hour. Beside it, narrower and always on: an auto-send checks
the thread the moment it comes due, and if a person answered that thread
after the draft was written it stands aside for that one — the draft is
dismissed with "you answered it yourself" and History shows "you answered
it" — then picks up again on the next inbound. Pressing Send by hand is a
person deciding and is never second-guessed. Three texts in a row are one reply: the draft waits the
debounce (45s on the starter) and a newer text replaces the waiting job; the
same words twice inside two minutes are one message. Each contact also has
its own daily cap (12). **A burst never silences a thread** (Colin Foote,
2026-09-15): a link and "$950k, quick close" drew a reply that was counting
down; "buyer to pay my 3%" a minute later read as a person's call and its
held draft superseded the one about to go, so nothing went. Now a draft held
for a person leaves the scheduled reply to the earlier texts alone and waits
in the outbox on top of it (`keptScheduledIds`) — unless the new text turned
the conversation (a no, a counter, a yes, an opt-out), which still supersedes.

**A buyer's standing on a deal** is one of three: `evaluating` (actively
weighing it — many buyers at once, and the bot's to work), `committed` (the
one who signs the assignment; advances the stage to `buyer_found` and stands
the bot down), `passed`. There used to be a fourth, `sent`, meaning we had shown them the
deal and heard nothing — retired, because putting a buyer on a deal *is* the
act of shopping it to them, and "no answer yet" was already told by the blast
tag and the dataroom invite trail. Rows written before the change still carry
it and read as `evaluating`; there is no migration. Adding a buyer to a deal
by hand now starts them at `evaluating`, which also stands the bot down for
them.

**Subject Property** is the underwriter's aim, so the pipeline keeps it
current on **every agent message that names a property** — not only on the
tier-1 intents that used to carry a `set_field` rule, because an agent raises
a new address in a question or a status check as readily as in a "got one for
you". It is written only when the property actually moved (compared on
`addressKey`, so a spelling difference is not a move) and only when the model
returned something an underwriter could search: a house number and a street.
"the Tacoma one" and "her listing" are honest answers to what a message is
about and useless as an aim, so they leave the field where it was. Investors
never touch it. It is filed even when profile learning is switched off.

**Catch-all and status.** Each playbook has a fallback that runs when no
intent rule matched, unless the contact already carries one of its tags: on
the starter, any agent reply with no fit is Tier 3 (tag + TIER 3 workflow),
never demoting a Tier 1 or 2. Tier moves also LEAVE the lower tiers'
workflows (`remove_from_workflow`) so a nurture drip can't keep texting an
agent we're now working, and a Tier 1 read writes the named address to
Subject Property (empty tokens write nothing) so the underwriter reads it. A
counter marks the agent's open offer countered and a pass marks it passed
(the same write as History's status menu); an investor passing is marked
passed on the deal; the committed buyer is ask-first because it advances the
deal. The investor book now also recognises a dispo blast tag as "sent to
them" and lists finished deals they saw as NO LONGER AVAILABLE, so "is 54th
still open?" gets an honest answer.

**The realm check.** The flow Matt described: an agent confirms a listing →
Tier 1, Subject Property written, the auto-underwrite runs (your Tier 1
workflow, or the `start_underwrite` action). While it runs, the agent
playbook's QUALIFY paragraph has the bot learn condition, the seller's
number, timeline and occupancy, one question at a time. When the underwrite
creates an offer, the underwriter's `onOfferCreated` hook calls
`startProactive` and the bot drafts a text it STARTS — "we'd likely land
around 410k as-is, quick close; is that in the realm for the seller before I
send it over?" — with the number from the offer book (so the money guard
allows it) and the letter's terms. It waits in the outbox like any reply,
labelled "floated our number", and on the starter it goes by itself — the one
message the bot STARTS rather than answers. Untick `realm_check` on the
agent's auto-send list, or turn `realmCheck` off, to make it wait. The agent's answer is read as `realm_yes` (tag
`realm-yes`, the offer noted "in the realm" and a ledger line, so History
and the next context both know) or as a `counter` / `rejection` like any
other. The agent book now also carries each offer's terms (close days,
earnest money, as-is) and its counter history; the ARV and repair estimate
ride along too but reach the prompt only when the playbook's **Show the
math** switch is on (off on the starter — it's leverage).

**What the model is given.** The persona (name, role, voice, length, sign-off),
the house rules, the party's playbook (standing instructions, "it may / it may
not"), the examples of our voice, the intent definitions, and then per party:

- *Agent* — the offer book, newest first: our cash offer, the asking price,
  status, when and how it was sent; the Subject Property field; anything the
  enrichment sweep learned (areas served, personal details, last conversation
  summary); and any auto-underwrite running for them right now ("numbers
  coming shortly", never a number).
- *Investor* — their buy box (from the Dispositions book, or their GHL fields
  if they were never synced); the live deals they are already on, with their
  status and whether they opened the dataroom link we sent; and up to five
  other live deals that fit their buy box, each with **only the buyer price**
  (contract price + our fee), ARV and estimated repairs. The contract price
  and the fee are handed to the money guard as **forbidden**: a draft that
  names either is flagged even if the investor said the number first.

**What it will not do on its own.** `evaluateReplyGates` holds a draft that
names a number not in the record book or the inbound text, that leaks a
forbidden number, that the model marked `needsHuman`, that is under high
confidence, that is empty, that is too long for a text, or — under the
texting rules on the tab — that carries a `$` or a link (carrier spam
filters key on both; money is written 525k). Em dashes are scrubbed from
every draft. And every intent
in `NEVER_AUTO` (agent: counter, acceptance, wants a call, scheduling, proof
of funds, new property, other; investor: price pushback, wants to buy, wants
to walk it, wants a call, other) is a person's call whatever the tab says.
(Two guarded doors exist, each with its own switch and its own arithmetic: the
agent's counter band, and since 2026-09-17 "The investor band" for a price
pushback. Both are off by default and both leave `NEVER_AUTO` itself alone.
Since 2026-10-02 the counter band never releases — see "Never above what we
sent" below — so on the agent side it only shows the ceiling on the draft.
Since 2026-09-22 the counter band also answers on an offer that is dead on
THEIR side — `passed` or `no_response`, `REVIVABLE_STATUSES` / `isNegotiable`
in `shared/offer-status.js` — because the passed-offer check-in asked for
exactly that answer: Pink Skulls Realtor came back at 144k on Longfellow,
inside the 145.6k ceiling, and the band said "no open offer". Re-issuing a
revived offer records it `countered` first so the paper can follow. An offer
WE passed on is never revived by the machine.)
`decideAutoSend` then adds the tab's switches: the bot is on, the broker can
send, the party's auto-send is on, the intent is on its allowlist, the channel
is allowed. The first switch that is off is recorded on the draft and shown
on the row ("Would have been safe to send on its own. Didn't, because
auto-send is off for agents").

**Unsubscribed (DND) — flagged, never drafted (2026-09-16).** A buyer who
had texted STOP got a blast reply that failed "Cannot send message as +1425…
has unsubscribed" and sat in Today as "Needs you" — a text nobody could send.
GHL records a STOP as `dndSettings.SMS.status: "permanent"` (the top-level
`dnd` stays false); `smsUnsubscribed(contact)` in `ghl.js` reads both. Now:
the reply agent and every proactive kind stand down before the model call
(`handsOffReason` → "they unsubscribed"), the auto-send re-reads the contact
and dismisses a due draft to anyone who unsubscribed since, GHL's own 400 is
dismissed rather than handed back, and the contact is flagged once — tag
`unsubscribed` and an `unsubscribed` timeline row — so lists and the drawer
show it. "Needs you" is for texts a person could actually send.

**Auto-send.** **On** out of the box for both parties, with the allowlist set
to everything `NEVER_AUTO` doesn't forbid — reviewing every text is the thing
that stops a bot being used, and the allowlist is only what the gates would
let through anyway. What it can never include: a counter, an acceptance, a
call, a showing time, proof of funds, a new property, a price pushback, a
buying decision. Those are locked out of the list, not merely unticked. Turn
the whole thing off with the switch at the top of the tab, a party at a time
with its own switch, or an intent at a time on the allowlist. When a reply
clears
everything it is **scheduled**, not sent: `sendAt` = now + a random delay in
the configured band (default 2–4 minutes), pushed to the next opening if that
lands outside the sending window (default 08:00–20:00 America/Los_Angeles).
The row shows "Sending itself in 2m 10s" with a **Hold** button; the contact
note says the same. A 30-second ticker in `broker.js` sends what has come due,
as written, and notes the contact "Conversation AI sent this reply itself". A
failed send goes back to the outbox with the reason and is never retried
silently; a send interrupted by a restart is handed back after five minutes.
State is in `reply_drafts` (status `scheduled` / `sending`), so a redeploy
loses nothing.

**Actions.** Per party, per intent, the tab can wire: add tags, remove tags,
set a custom field (`{{intent}}`, `{{propertyAddress}}`, `{{summary}}`,
`{{date}}` and friends interpolate), add the contact to a GHL workflow, and
the broker's own moves — link an investor to the deal they mean as
"evaluating" (the deal-interest logic, now shared), start an auto-underwrite
for an agent's new property, text an investor a dataroom link. A rule runs
**automatically** the moment the intent is read with high confidence, or
**ask me first**, which shows it on the draft row as a violet chip for one
click. A dataroom link is always ask-first. Every outcome is recorded on the
draft and in the contact note.

**Try it.** The app has no window for this now; the route still answers
(`POST /api/offers/automations/conversation/test`). It was a chat window
in the shape of GHL's own "Test your agent": pick a real contact (every reply
then has their real thread, offers, deals and buy box behind it) or talk to
it cold as an agent or an investor, text as the lead would, and read the
reply turn by turn. Under each reply: the intent, whether it would have sent
itself and if not why, the actions it would have fired, and a "details"
toggle with what the model saw. The typed turns are appended to the
contact's real thread on each call, so a test is "their conversation so far,
then this". Nothing is saved, sent, tagged or scheduled, it never reaches
the contact, and it doesn't count against the daily cap. This is where the
page gets tuned: when a reply is wrong, add a line to the playbook and ask
again.

**Graduating an intent.** The history table on the tab shows, per party and
intent, how many drafts the gates would have let go (*auto-sendable*) and how
many a person then sent **as written**. Read it the other way round now that
auto-send ships on: an intent whose sent-as-written rate is poor is one to
untick. Counters, calls, showings, proof of funds and buying decisions stay
yours for good, whatever the numbers say.

The history (`GET /api/offers/automations/conversation/history`) and the
autopilot card's ready count (`autopilot.readyToGraduate`, 14 days) read the
newest 1,000 drafts of their window, and at about 310 drafts a day that is
three or four days, not the window asked for. Each says so (2026-12-05):
the response carries `span` (`autopilot.graduationSpan` on the card)
`{ n, limit, capped, from, days }` (`readSpan`, `shared/graduation.js`), the
tab's Drafts and Not sent yet tiles name those days ("Drafts · 3.5d", not
"30d"), the History section reads "last 3.5 days only: capped at 1,000
drafts", and the card says "nothing new to promote in the last 3.5
days only". Display only: the caps are where they were, and the verdicts are
still worked out on the rows read.

**What happened next (2026-12-10, off until you switch it on).** The verdicts
above are yours, and since auto-send took over you send almost no drafts from
the app (0 of 171 sends Dec 7–10), so they no longer say whether a reply that
sent itself worked (audit 2026-12-10, L1). Bot replies → Advanced → *What happened
next* turns on a nightly read (5am Pacific, `conversationAi.outcomes.enabled`,
`ghl-broker/reply-outcomes.js`, the arithmetic in `shared/reply-outcomes.js`)
that judges each sent draft of the last four weeks by its next 72 hours:
**useful** (an answer with something in it: a house, a number, a call, the
answer), **said no** (a rejection, or words that are a plain no, "no
thanks", "not interested", whatever intent the model read), **chased** (an
agent asking where things stand: a status_check, or "any update?"; what a
stall like "taking a look, I'll get back to you" tends to get back),
**STOP**, **you** (you texted them yourself, in the app or in GHL, before
they answered), or nothing. A later useful answer in the 72 hours outweighs
a no or a chase. "Is this a bot?" and "who is this?" are answers with
nothing in them, not useful. A buyer asking whether a deal is still there is
interest, not a chase. A text GHL shows with a user on it, with a sent
draft's words and within a minute of it, is the bot's own send (12 of 394
were, 2026-12-10): the hand-reply sweep no longer writes it down as yours
or sets drafts aside for it, and this read drops any hand text within a
minute of a sent draft. Each answer counts for the last text we
sent them, the text scoreboard's rule: any text of ours, so an answer to a
follow-up, an offer, a check-in or a blast that went after a bot reply is
not the reply's. An answer the bot drafted late is dated by when their text
came. The graduation table gets six columns, *scored* (how many texts the
rates stand on), *useful*, *said no*, *chased*, *STOP* and *you*, greyed under 20 texts, with a
line saying which days they cover (lot owners fold into agents there, as the
drafts columns fold them). Every other kind the bot sent (a lot owner's
texts, the check-ins, the nightly audit's own texts, an unknown party) gets
a row in *Other texts the bot sent* below. It reads the lean outbox ledger, not the
1,000-draft history read, so at 310 drafts a day it still covers its four
weeks. Report only: it sends nothing, costs nothing, and no intent graduates
or comes off the allowlist by it.

- **History.** Each night writes a row per day onto the job cursor
  (`replyOutcomes`, `doc.history`, 90 days kept): per intent the scored texts
  and their useful, STOP, you, replied, said no and chased counts (in that
  order: `[n, useful, stop, override, replied, no, chased]`), once the day's
  texts have had 72 hours; numbers out, drafts the machine sent, drafts you
  sent and texts you typed, once the day is over; and the held replies
  waiting as the 5am read found them. History shows the last four weeks as
  one line ("useful answer 12% → 19% · said no … · they chased … · STOP … ·
  held waiting …"); a week kept before a count existed shows "—" for it.
- **Which prompt wrote it.** Every model-written draft now carries
  `promptVersion` = `p` + a fingerprint of its system prompt and the rule
  blocks in its user message (the goal, buy box, honesty and promise rules,
  the owner and builder playbooks, your saved playbook and instructions;
  not one contact's priced-anyway houses), then its channel and lane, e.g.
  `p1x2y3/sms/owner`. Edit the persona, rules or examples, or change any of
  those rules in code, and new drafts carry a new version; History's *By
  prompt* line groups the versions by party, lane and channel, newest first.
  Per-kind text the code writes into a machine text's request (a check-in's
  hook, a nudge's step) is not in the fingerprint. A fixed text that
  replaced the model's (desk first, the bank-sale pass, the photos pass, a
  bare address ask) and every draft from before 12-10 still say 3.

**Where the config lives.** `settings.conversationAi`, written only by
`PUT /api/offers/automations/conversation/config` — the Settings page re-attaches the stored
value rather than carrying its own copy, so a stale Settings form can't
clobber what the tab saved. A location that never opened the tab is seeded
from the old `replyAgentDailyCap` / `replyAgentInstructions` and behaves as it
did.

**Cost.** One Claude call per inbound text (~$0.02–0.05, a little more with
call transcripts and the profile extraction), read once at the daily cap on
the tab (default 60, plus 12 per contact), counted from the store so a
restart can't reset it. No Apify. Two drafts in flight per location at a
time. Settled drafts older than the retention (180 days) are pruned daily.

### Our word, a missing address, and questions they already answered (2026-12-12)

Gates on replies to listing agents, from the 2026-12-12 audit. Each one only
adds a hold.

| The reply | What happens |
|---|---|
| says yes to a house ("lock it up for us", "we'll take it", "highest and best") | held for Matt, not rewritten (`commitFlags`, `shared/our-word.js`) |
| takes on a job outside the thread (calling a company, the seller, an office) | held for Matt, not rewritten (`errandFlags`) |
| moves ahead on a house nobody has asked the address of | one rewrite that asks for the full address (`needAddressFlags`) |
| asks for the price, work, timing or address they just gave | one rewrite without the question (`shared/asked-already.js`) |
| says the number is being finalized, worked up, or waiting on "a piece of info" | the working-on-it gate (`shared/reply-claims.js`) |

A held yes or job says "yours to", so it reaches Needs Matt while held
replies are on. "I'll get a number put together" now starts the promise
clock, like "I'll get you a number" (`shared/follow-up.js`).

### What reaches the model, no scripted stalls, and paper waits for you (2026-12-10, needs Matt's approval)

The 2026-12-10 audit (BOT-1, BOT-3, BOT-5) found three things in what the
bot is told and what it may send.

**The fixed rules reach the model.** The goal, the buy box, our paper,
talking past each other, what you can't do and promises (`AGENT_GOAL_RULE`,
`buyBoxRule(saved)`, `AGENT_PAPER_RULE`, `CLARIFY_RULE`,
`AGENT_HONESTY_RULE`, `PROMISE_RULE`) used to ride in the user turn behind
the saved playbook, and that block is cut at 4,000 characters. With the live
playbook at 3,498 characters, 6,577 characters of rules never reached the
model. They are now in the system message (`fixedRulesFor` in
`conversation-prompt.js`, after COMMITMENTS):

| Who | In the system message |
|---|---|
| A listing agent | goal, buy box (this location's counties), paper, clarify, honesty, promises |
| An owner on a lot | paper, clarify, honesty, promises |
| A buyer (and a builder) | clarify |

The user turn carries only your saved notes, under "MATT'S SAVED NOTES
(follow them; where one disagrees with a rule in the system message, the
system message wins)", still cut at 4,000. The agent's WHAT WE BUY RIGHT NOW
line (`agentFocusRule`, per contact because it names houses we priced
anyway) follows the notes and is never cut with them. `promptFor` in
`reply-agent.js` builds exactly what `draftReply` sends, so a test can read it.

Land: with the focus line reaching the model, "land — say we're only buying
single-family" would have turned lots away, and `lane-holds.js` holds every
such reply. Land came off that list, and the buy box now says "We also look at
lots, land and teardowns. Never turn one away: ask the lot size and what the
seller wants, and set needsHuman." (D1 from the 2026-12-05 eval.)

**No scripted stalls.** The code told the bot to say it was working on a
number nobody was working on. It now says there is no number yet and asks
what the seller would take:

| Where | Was | Now |
|---|---|---|
| `heldInPlainWords` (take_ask, promise_due) | "you're running the numbers yourself" | "you don't have a number on it yet" |
| offer book, draft only | "MATT IS PRICING THIS ONE HIMSELF … you are looking at it yourself" | "NO NUMBER YET (priced by hand): … never say you're working on it, looking at it, running numbers or getting back to them" |
| `MATT_PRICES_LINE` | "Say you'll take a look at it" | "Don't say what you'll do with it" |
| promise_due | "say you're still on it" | "say you don't have it yet" |
| IN PROGRESS RIGHT NOW | "you may say you're working on it" | "don't say you're working on it" |

**Paper waits for you.** `shared/paper-topics.js`, read by
`evaluateReplyGates` on every agent reply: when their newest text or our
reply is about proof of funds, a signature (sign, signed, DocuSign, dotloop),
disclosures (Form 17), the PSA (purchase and sale, a contract, Form 21), an
addendum or an agreement, the reply is held, whatever the intent. Our own ask
for them to write it up "for us to sign" is not paper. "Under contract" is the
house's status, not paper. The hold is not the intent lock, so no guard opens
it; it is never redrafted; the audit never releases it. It only adds holds.
It also holds the yes to a buyer agency agreement that BUYER_AGENT_RULE
(2026-11-04) lets go.

Documents sent to us to review are paper too (the replay, round 2, pa02: "I
just emailed you the documents the listing agent sent over … any questions as
you review!" read as nothing, and "Thanks, I'll go through them" would have
gone out). Their text or ours holds when it puts documents, docs, paperwork,
an inspection report, title (prelim, report, commitment) or HOA docs beside
their being sent, emailed, attached, forwarded or shared; says "as you
review" or "for your review"; or sends a counter to review. Our reply also
holds when it says we'll review, go through or look over the documents they
sent ("I'll review and come back with any questions"). An agent's "we'll
review offers Monday" is the seller's side and is not read.

**Their text decides, whatever the reply says (the replay, round 3, pa07).**
"Those docs expire today !" got "On it now …", "Looking at them now so they
don't lapse" and "I'm on them today": no sign, review or docs in our words,
so nothing held them. A hold keyed on the model's wording keeps missing the
next wording. Their side is now read wider and on its own: the reply waits
for you when their newest text, or anything they've said since our last text
(`theirLatestWords`), mentions documents, docs, paperwork, an inspection
report, title (prelim, report, commitment, work, docs) or HOA docs, sent or
not; signing or a signature; a contract, the PSA, purchase and sale, an
addendum, an NWMLS form by number or an agreement, buyer agency included;
proof of funds, a lender letter or contact, a pre-approval; or the earnest
money's wire, delivery or deadline, escrow instructions or opening escrow.
Not read as paper: the house under contract or pending, someone else's
signed offer, a tenant's lease, the seller's listing agreement (signed or
not), "the title company I work with", a buyer's rep, and "Earnest?
Inspection?", which the bot answers itself with the write-up terms. Our reply
is still read as a second net. Measured before shipping over the last 1,000
production drafts: 13 held (1.3%; 13 of the 255 that answer a text), the
same count as before, all but two plainly paper.

**After the blind replay (2026-12-10).** Three changes, each with a test:

- **Representing us is the write-up step.** With the rules reaching the model,
  "we'd love to have you represent us, so you'd earn the buyer side too" went
  to agents who hadn't asked (9 of 129 takes against 1 on main: a buy-box
  answer, a backup offer, an asking price, a house and lot they brought, and 3
  to an agent whose seller's price assumed no buyer-side commission).
  `AGENT_REPRESENT_RULE` now says: asking them to represent us, write it up on
  NWMLS forms for us to sign or earn the buyer side is step 5 only, once they
  agreed to our number on a house the book doesn't mark NOT APPROVED, or they
  ask how we'd go ahead (who writes it, who our agent is, whether we have a
  buyer's agent). Never before; never when the thread says the seller won't
  pay a buyer-side commission or the agent can't represent us. Asked whether
  the seller pays a buyer's agent commission, it says we have no agent on this
  one, so there's none. `REPRESENT_US_LINE` and "when it fits — your reply to
  their first answer, a check-in, a house they bring us" (2026-10-15) are gone.
  The buy box says an answer about what we buy never pitches it. When an agent
  offers to represent us, `BUYER_AGENT_RULE` still says yes.
- **Our write-up ask is read on our side too.** The paper gate took "for us to
  sign" out of our reply before reading it, so "would you write it up on NWMLS
  forms for us to sign? Happy to have you represent us" went out after "They
  are open to back up offers". `paperHoldFlags` now holds a reply that asks
  them to write it up for us to sign, names NWMLS or OREF forms, or puts
  "represent us" beside a write-up or a signing, unless the write-up step is
  open (`writeUpStepOpen`): the hot push; a number of ours on the house that
  you approved (`writeUpOk` and `ourAmount`); or their text is warm on our
  number, presenting it or writing it up (`dealSignalFromText`, plus "get it
  written up"), hands the write-up back to us (`handsWriteUpBack`), asks who
  our agent is or how we'd go ahead, or offers to represent us. Where the two
  meet, the existing write-up flow wins: the "we're not agents" answer to a
  hand-back and the yes to an offer to represent us are not held, and the
  write-up gate still holds an ask at a number you haven't approved. Our own
  signature ("sign it on my end", "get it signed") and proof of funds were
  already read and still are, step open or not.
- **Someone else's signed offer is not ours.** "We have a signed around offer
  in hand" and our "Congrats on the signed offer" were held as paper. Those
  words ("a signed offer in hand", "signed-around offer", a congratulations on
  a signed offer) are taken out before reading; "can you sign", "your
  signature" beside them still hold.
- **An open counter gets no time.** `PROMISE_RULE` adds: an open counter of
  theirs, a number or terms we haven't answered, is a number we don't have;
  never "today" or any time on it.

### Opt-outs: any channel stops every machine send (2026-11)

Matt, 2026-11-09: anyone who opts out by text or email never gets another
machine text or email, and Matt can still text them by hand. Until then each
channel heard only itself: an agent who texted STOP still got the day-2 intro
email and the check-in emails (48 emails to 35 opted-out agents from 10/21 to
11/9), and a buyer who unsubscribed from email, or said "wrong number", still
got deal texts.

**What counts** (`shared/opt-out.js` `optedOut`, the one read every machine
send asks):
- a STOP in GHL (SMS DND) or an email unsubscribe (Email DND), either channel;
- a tag that says do not contact, however spelled (`dnc`, `dnd`,
  `do-not-text`, `opted-out`, `unsubscribed`, `stop`, `wrong number`,
  `phone-dead`), or one of the page's opt-out tags. A bot-off tag (`stop bot`)
  is not one: it holds the bot and is yours to take off again;
- an `unsubscribed` event on their timeline. The reply agent writes it for a
  keyword opt-out by text or email, for a model read at high confidence, when
  you press **Opt out**, and when one of our replies that went by itself
  promised to leave them alone ("I won't text you again", "I'll take you
  off", "I'll remove you from our list"; not "I'll take you off the Tacoma
  list" or "off for that one": one area or one house isn't all of us). One
  per contact, ever (`dedupeKey unsubscribed:<contactId>`);
- an opt-out the reply agent handled (a `handled` row with intent `opt_out`).

**What it stops.** Everything the machine starts: the cold ladder, the
check-ins, the intro and check-in emails, gatekeeper steps, the buyer pulse,
the written offer that sends itself (after a float, a clean underwrite or a
promise; held as "they opted out ..."), every deal text in a wave, a resume,
a pre-sell, the Find buyers blast and the tag-and-workflow blast. A machine text or email already counting down is
dismissed at the send (`dismissedBy: "opt_out"`, "they opted out, not sent").
Nothing sets DND in GHL on the other channel: that would block your own
texts.

**A check that can't be read waits (2026-12-05 audit, A5).** At the send,
`sendReplyDraft` reads their GHL contact (DND and tags), the page's opt-out
tags and the store's opt-out record (`optedOutFor`). Until then a read that
failed counted as "not opted out" and the text went. Now a text or email the
machine started (`machineStarted` in ghl-broker/opt-out.js) whose check
can't be made is not sent: it stays scheduled and is tried again after the
waits the scheduler uses for a send GHL refused (`SEND_RETRY_MINUTES`: 10,
30, then 60 minutes, counted in the same `sendRetries`). After the last wait
it comes back to the outbox for your Send ("held: couldn't check whether
they opted out"). It is never binned and never marked sent. An answer to
their text that goes by itself, and anything you send, read a failed check
as before.

The written offer that sends itself (`sendOfferDocs` with `unattended`: a
clean underwrite, the pending-send retry, the paper after a float, a
promise) makes the same check strictly. A check that can't be read holds the
letter ("couldn't check whether they opted out", `unread`) instead of
sending it unchecked. The paper after a float gives its claim back and tries
again on the next tick, as it does for a thread GHL wouldn't read; a letter
waiting to send stays waiting, inside its week. A clean underwrite floats
the number instead, and the promise driver marks its row "skipped" with the
reason, as for any held letter. You pressing Send on the letter is not held
by it.

**A bot-off tag holds the emails too (2026-11-23 audit, FT-7).** `stop bot`
is still not an opt-out, but the intro and check-in emails are the bot's:
they skip a contact carrying a bot-off tag when queued ("bot is off for this
contact (tag: …)"), and one queued before the tag went on waits for your
Send instead of sending, like a deal text.

**What still goes.** You pressing Send, always: a hand text from the app
(the composer's dry run says they opted out, `optedOut { via, at }`), and a
held reply you send. If they write back after opting out, the bot drafts its
answer and it waits for you ("they opted out earlier: this waits for you");
it never sends by itself. A buyer who asks for the deal after opting out gets
it drafted, waiting for your Send.

**What the words read** (`detectOptOut`, `optOutMaybe` and
`optOutInTranscript` in `shared/conversation-ai.js`, one reading for all
three):
- Footers come out first: "Reply STOP to opt out", "STOP to end", "To
  unsubscribe, click here", "Reply REMOVE to stop getting these", and the
  footer of an agent's own listing email ("You are receiving this email
  because...", "Unsubscribe | Update preferences", "View in browser"). An
  email is read for their words above the quoted thread only.
- These never count: "stop by / in / over", "end of the day / week / month /
  year", "end up", "cancel that", "cancel the showing / appointment",
  "remove the", a quit claim deed, and a channel they'd rather we used ("don't
  call, just text me", "text me, don't call"). "Don't text" always counts.
  Nor do someone else we shouldn't reach ("do not contact the tenants",
  "don't call the seller", "don't email the listing office"), a time to call
  ("don't call me before 10"), a house off the list ("take 12 Wicket Ln off
  the list, it's pending", "take the house off the list"), a thing to stop
  ("please stop sending the photos one at a time"), "revoke my offer", and a
  contract term ("opt out of the inspection contingency").
- Anywhere in the text: "take me off", "remove me", "off your list", "do not
  text / contact / call / email", "stop texting", "stop sending me these",
  "unsubscribe", "please stop", "opt me out", "revoke" (not "revoke the
  offer" or "revoke my offer"), "lose my number", and any configured keyword of more than one word
  ("wrong number").
- A one-word keyword ("stop", "remove", "end"...) counts when it opens a text
  of three words or fewer ("STOP", "Stop texting me").
- **Wrong person** (2026-12-05 audit: agents who told us we had the wrong
  person were drafted small talk and stayed in the check-in pool).
  `saysWrongPerson` in `shared/opt-out.js`, read by the reply agent before
  any model call, gets what "wrong number" gets: no reply, the opt-out tags,
  the `unsubscribed` event, so the machine starts nothing more for them.
  Only when it is all they said, across the burst: "wrong person / guy / gal
  / lady / Matt", or "you have / you've got / you texted / this is the wrong
  person", with nothing around it but a sorry, lol, haha, my bad, thanks or
  who is this ("Wrong person, sorry", "Sorry wrong guy", "I think you have
  the wrong person", "Wrong Matt lol"). Not "not the wrong person", a
  question ("do you have the wrong person?"), or their own slip ("I sent
  that to the wrong person"). Like "wrong number", it also silences an agent
  who meant that their own text to us was misdirected. Not while opt-outs
  are switched off. It is not read back over old threads
  (`optOutInTranscript`), so it doesn't move the STOP counts.
  With more said it is a **maybe**, below (`wrongPersonMaybe`, review
  2026-12-05): "Wrong guy for that one, call Jim", "Wrong person, it's my
  partner's listing", "you have the wrong guy for that one but I can help"
  are working agents pointing us elsewhere, so they are never silenced.
- **A maybe.** A longer text that opens with one ("Stop, not interested") is
  drafted by the model and held for you, with no tag and no silence:
  "this may be an opt-out: press Opt out if it is". **Opt out** on that row
  writes the event and the opt-out tags, and the reply doesn't go. Send it or
  dismiss it and it was never an opt-out. While it waits, nothing the machine
  makes goes to them, and a second text from them keeps the button.

**Bursts.** Two or three texts in a row get one reply; every text in the
burst is read for an opt-out, not just the last. "Please stop texting me
about it", then "Thanks", is a stop.

**The backfill** (`POST /api/outreach/opt-outs/backfill`, body
`{ dryRun = true }`). Matt's rule for the past: every contact with a handled
opt-out, or a `dnc` / `unsubscribed` tag (or one of the page's opt-out tags)
in GHL, gets an `unsubscribed` event (`via: "backfill"`), and the machine
texts and emails waiting for anyone opted out are dismissed. A reply to them
waiting for you is left alone. Contacts you tagged `dnc` by hand are included,
on purpose. It answers in counts only (`contacts`, `fromDrafts`, `fromTags`,
`alreadyMarked`, `eventsWritten`, `draftsDismissed`, `truncated`), never a
name, phone or email. Run it dry, read the counts, then run it with
`{ "dryRun": false }`. Run twice, it does nothing twice.

### One number per house — the price lock (2026-09-16)

Heather Vandyken, 36721 6th Ave SW. We offered 825 in August and the seller
accepted it in September; a re-underwrite had quietly dropped our number, so
her "they agreed to accept 825" read as a counter and was held. A second run
then floated 795 "after the latest look" — 30k under an accepted price. She
got the seller to 795, then 800, which the counter band accepted and we
promised a PSA on. Then a phone call was transcribed, read as a rejection
with a repair figure in it, re-quoted to 731.5, and **sent** — by text and
email. She's gone. Three rules now, all in code:

- **A house the agent already has our number on is never re-priced by the
  machine** — `findOfferOut` in `auto-underwrite.js`: an unattended run on an
  address with a live sent (or agreed) offer for that agent stops and says so
  in the note; only a person replacing the offer on purpose (`replaceOfferId`,
  the form's fill) re-runs it.
- **An agreed price is locked** — `priceAgreed` / `priceLocked` in
  `shared/offer-status.js`: a realm-yes, a counter the band accepted, an
  accepted status or a deal writes `offer.agreed {amount, at, via}` (derived
  for older rows). `requoteFromAgentNumbers` refuses on a locked offer; a dead
  offer (passed / no response / we passed) is a fresh negotiation again.
- **The machine never lowers a number already out** — `planRequote` refuses
  any re-quote that lands under the sent price. Re-quotes move toward the
  agent on their numbers; a retraction is a person's call every time.

What a person still owns: the PSA after a yes. "14 days works on the 800k"
was held as "an acceptance is a person's call" and nobody sent the contract
that day; the bot had already promised it twice. That handoff is on Today.

**Our last number on the house, wherever it came from (2026-11-09).** An
audit found 56 threads where the bot's text, the letter, the row and Matt
disagreed. 102 of 166 bot floats from September to November named no house
("we'd probably come in near 515ish"), so never-raise and never-cut never saw
them. All in code, all holds only:

- **A float that names no house still counts.** `lastQuoteOnHouse(offer,
  transcript, { offers })` (`shared/current-offer.js`) counts a line of ours
  with a price and no house when the agent's book says it can only be this
  one: they had no other house in play then, or the nearest line before it
  that named a house named this one. A line naming another house, or a house
  we can't place, is nobody's. `machineRaise`, `machineCut`, `paperCheck` and
  `holdNumber` all read it.
- **The reply bot never moves our number by itself.** The reply gate
  (`quoteGateFlags`, via `quotesFor` in `reply-agent.js`) holds a draft that
  names a price above or below the last one we texted on the house when no
  person stood behind the book's number since (send, revision, re-quote, pin,
  a row they made or published). A re-run row that came in above the float is
  held, not texted. A counter's number above it is still the band's to weigh,
  and the bottom of a range we floated is not a cut.
- **Never under Matt's own number.** `holdNumber` returns nothing when Matt's
  last typed number on the house (a line of ours that lines up with a
  `hand_reply` event) is above what the hold would say. The draft goes to you
  with the why "you texted 270K on 88 Larch Way; the offer says 263,750".
  Hold texts say the number rounded down to the thousand ("hold at
  418,000", not 418,640), inside never-cut's slack. A closed house we already
  told "still at 418,640" isn't told "still at 418,000" as a second goodbye.
- **Two agents, one house, one number.** Before the machine floats a number
  or our read (realm check, hot push, take check), a number a person put on
  the same house for another agent in the last 14 days must match ours within
  max($1k, 0.5%) (`otherAgentsNumber`), or the float stands down with "you
  gave another agent 290K on <street> and this number is 306K".
- **Rows the old machine priced before engine mode.** In engine mode
  (`underwriteMode` "engine") a machine row nobody stood behind, never sent,
  never floated and not the engine's own (`awaitingReprice`) is shown to the
  bot as "not sent: being re-priced (no number yet)" when the thread doesn't
  already carry its number. Its amount is not one the bot may say, no
  write-up ask goes on it, nothing floats it, and the float's touch prices the
  house in the engine (`repriceStaleRow` in `price-v2.js`, the house record
  only; the row waits for you).
- **The timer never re-floats after you talked.** The float timer
  (`today-timers.js`) reads your own texts (`hand_reply`) and connected calls
  from the last 7 days. A machine-priced row for someone you texted or talked
  to that week reads "you texted them yourself or talked this week" on Today
  and the timer leaves it.

### Never above what we sent (2026-10-02)

17044 Woodcrest Dr NE, Bothell. Matt had taken the offer from the
underwriting's 405k down by hand to 390k, then sent a letter at 386k that
the agent wrote up on NWMLS forms and Matt signed. The seller came back at
410k; Matt answered "let me know if he comes down at all". The next morning
the agent asked again, and the counter band — 410k was inside 10% of its
402.5k ceiling (75% × 650k − 75k − the 10k fee) — re-issued the letter at
402.5k, sent it, and texted "Best we can do… is 402,500". The seller said yes
to a number nobody decided on. Matt: "we need to stick with our prev numbers".

- **The machine never goes above the number we sent** —
  `never_above_sent` in `evaluateCounterBand` (`shared/auto-accept.js`). Every
  counter is above our number, so the band no longer re-issues, sends or says
  yes to one: a counter is a person's call. The ceiling is still worked out
  and rides along in the draft's reason ("…is your call, 7,500 over the
  402,500 ceiling"), and the Counters card's switch now reads "Show the
  ceiling on every counter". It is in code, so the autonomy dial can't turn
  the old behaviour back on. The acceptance half (a yes at OUR number) is
  unchanged.
- **A person can take back an agreed price** — `DELETE /api/offers/:id/agreed`
  writes `offer.agreedCleared {at, by, amount, via}` and nothing else.
  `priceAgreed` ignores every marker from before it (the agreed record, the
  band's acceptance, a realm yes); the markers stay as history, and a new yes
  after it locks the price again. A deal is refused: its price is the
  contract's. The Offer pane's pencil does this before a re-quote on an
  agreed offer and says so first. Sends nothing.

### A second look at a strong past offer (2026-10-16, off by default)

The 2026-10-16 audit found 36 offers that died close, with nothing planned:
they passed, went quiet or countered and stopped; the seller's number was
within 15% of ours; and the agent had really talked to us. Matt: "checking
really good past offers to see if they would reconsider if the margin's good
enough and the conversation warranted a follow-up".

- **Who** (`secondLookDue`, `shared/second-look.js`, pure). The agent's
  current row on the house, no deal, and all of these:
  - status passed, no_response or countered, or our own pass over their
    counter (`numbersPass`: a counter on record or the counter hold, never a
    pass for the kind of house, the area, or one a sweep closed out);
  - our number went out: paper, `floatSentAt` (a number texted in a plain
    reply) or a realm check; the status is 21–120 days old;
  - their number within `withinPct` of ours: the lowest of their counter,
    the seller's number the agent gave (`sellerAsk`), and the list price (the
    price watch's last look, else the list when we priced it);
  - they wrote us `minTheirTexts` times (auto-replies don't count) or we had
    a real call (`realCall`);
  - quiet: nothing from them, and no text of ours about this house, for
    `afterDays`;
  - not off the market (the price watch) and not "it's pending/sold" in their
    newest texts; unknown is allowed;
  - at most `maxPerHouse` sent per house, `everyDays` between looks (per
    house and per agent: one house at a time), and none after a no to the
    last one;
  - never to an agent who is stopped, opted out, tagged off or annoyed
    (`agentStops`), on a live thread (`machineMayStart`), the day a call to
    them is queued in GHL, or while another house of theirs is live.
- **The text** (`second_look`, `conversation-prompt.js`, carrier-checked):
  one or two lines under 240 characters naming the street — if the seller is
  still open to it, we can still do our same number — and is it worth a
  quick call. Never "did it sell?". The number is worked out from the thread
  in `startProactive` (`secondLookNumber`: the lowest we put to them on the
  house, via `holdNumber`), and it is the only number the money guard allows
  (`onlyFloats`, ours or ours in thousands rounded down). Anything above it,
  even "378K" on 377,552, or over 240 characters, is written once more and
  then dropped, never left on the Desk.
- **Running it.** The morning follow-up sweep (`secondLookCandidates`), after
  every other clock, one house per agent (the closest to ours), with the
  sweep's own gates: Stop/Pause, one text a morning, 72 hours apart and two a
  week (`second_look` is an unprompted kind), the outbox, the claim
  (`follow_up_sent`, `data.kind: second_look`). A clean draft sends itself:
  the sweep releases it (`releaseHeld`) the way the agent check-in's runner
  does, so it is not on the auto-send grid and the dial never touches it.
  When it actually sends, `second_look_sent` goes on the timeline; that is
  what `maxPerHouse` counts. A second look on our own numbers pass is the one
  machine text allowed on a we_passed house, and only if the offer's status
  hasn't changed since it was drafted.
- **Switch:** `conversationAi.parties.agent.followUp.secondLook { enabled:
  false, withinPct: 15, afterDays: 21, everyDays: 45, maxPerHouse: 2,
  minTheirTexts: 2 }`. Party auto-send and `CARD_SENDS_ENABLED` still gate
  every send.
- **Check:** `GET /api/offers/automations/conversation/follow-ups?preview=1`
  lists `secondLooks.rows` — who the next sweep would ask and why ("their
  counter 410K is 7.9% over our 380K; passed 30 days ago"), even with the
  switch off, no names. `POST …/follow-ups/run {dryRun: true}` shows each as
  `would send`. A real one's claim carries the same `data.why`, and the
  timeline reads "we asked once more at our same number".

### How we got our number — the math behind every offer (2026-10-07)

Matt benchmarked a No Fluff wholesaling video (Ed Zamora, 3–5 deals a month
working listing agents). His setup call explains how he underwrites before any
number, and floats a range rather than one figure. Matt: "we usually use the
70–75% ARV − rehab number, but I want them to know what we base it off of
(holding costs, profit margin, etc)". **Pricing did not change.** Automatic
offers are still `mao` (maoPctOfArv × ARV − rehab − fee). What changed is
that the agent sees what the gap between the ARV and our price is made of.

- **One source: `offerMath` (`shared/offer-breakdown.js`).** It reruns the
  back-stack cost model on the offer's own frozen settings, against the same
  ARV and repairs, for every pricing mode. The rows are:
  - after-repair value
  - closing costs, buying and reselling (7% resale plus `buyClosingPct`, 1%,
    on the flipper's purchase basis; the purchase closing is explanation
    only, never pricing)
  - holding (loan interest and points, taxes, insurance, utilities)
  - the work
  - **profit & risk**, the residual that makes the column add up exactly to
    the price we sent. The fee sits inside it and can't be recovered by
    subtraction. A price set above what the costs leave room for shows a
    "premium" row. A residual over 22% of ARV (cheap houses, where the flat
    fee dominates) gets a caption on the page.
  - `pctOfArv` is (price + work) ÷ ARV: the "about 69%" Matt prices off.
- **Texts name every cost and never give profit & risk a figure.** The page,
  the letter and the email show every line. A gate (`namesHidden` in
  `evaluateReplyGates`) holds a text that names it in any form: "$91,217",
  "91k", or the bare "91".
- **Where it shows:**
  - **The bot, asked or pushed** (`parties.agent.showMath`, on in prod since
    2026-09-17). The offer book's `[our math: …]` line now carries every
    cost; the MATH rule walks through it and ends by asking for their numbers.
    An offer that was capped, set by hand or came down by text gets the method
    without the arithmetic.
  - **The float** (`realmCheck.withMath`, off until Matt flips it). One
    clause before the number.
  - **The written offer.** The text that carries the letter adds
    `mathSentence`. The email shows the whole column under "How we got to the
    number". The agent page's breakdown is on by default (older pages keep the
    sections they were saved with).
  - **The letter of intent.** A "How we priced it" box beside the closing
    paragraph, to the cent.
  - Settings → Pricing → "How we got our number": `buyClosingPct` and `showPricingMath`
    (off removes it from the letter, the text and the email).
- **A range topped by our number** (`realmCheck.range {enabled, pct}`, off).
  - The float says "the 280s to 295": `floatRange` puts our number, rounded
    down, on top, and the bottom `pct` under it on a round step. The letter
    only ever goes at the top.
  - A range that went out is stamped `offer.proactive.range`, live until the
    number moves (`liveRange`).
  - The offer book tells later replies our number is its top. The gate holds
    the bottom said on its own.
  - The readers in `shared/current-offer.js` skip a range's bottom and take
    its top, so a float never holds the letter at 280 or reads 295 as a raise.
  - **Their number inside the range** ("285 works") is `in_range`: the reply
    waits with the letter at ours and a revise to theirs both one click away.
    It is never filed as a counter, never a realm yes at ours, and never
    released by the nightly audit. A plain yes sends at the top; above the
    top is a counter, and `never_above_sent` is untouched.
- **One setup question** (`realmCheck.setupQuestion {enabled, ask}`, off).
  - `SETUP_QUESTIONS`:
    - other offers and the seller's timeline
    - "anything I won't see in the photos" (roof, foundation, water, septic)
    - their read on the work and the value
  - One per float, rotated by offer, never one the dossier already answers.
  - The answers land where they always did: their take → re-quote, condition →
    property details.
- **The transcript readers ignore the math.** Cost words ("38 to buy and
  resell", "26 of holding", "500 it's worth fixed up") are not prices. An
  offer letter's text and email are read only up to their math
  (`MATH_MARKER_RX`).
- **Preview before switching on.** `POST /api/offers/:id/float {preview:
  true, realmCheck: {withMath, range, setupQuestion}}` drafts the float on a
  real offer with those switches, without saving them. It returns the text,
  its length and the gate's flags. Nothing is filed or sent; it costs one
  model call. Turn the switches on with one PUT of the whole conversation
  config (GET it first).

### Price once: a range on a big house, the seller's number first (2026-10-15)

The funnel review (July to October) found our number fell after the agent had
seen it on 35 of 305 houses, 11 of them after a counter or a yes. Hand and
machine first numbers were cut about equally (12.6% and 11%), so the inputs
are the problem (rehab read low, ARV read high). The gap between their number
and ours decided the outcome: within 5%, 13 of 25 agreed; past 25%, none of 95.
Both halves live in `shared/number-stance.js` (pure).

- **A range until we know more** (`parties.agent.realmCheck.highStakes`:
  `enabled` off by default, `overAmount` 500000). A house is high-stakes when
  it is off-market, the agent brought it (`autoUnderwrite.leadSource:
  agent_brought`), or our number is over `overAmount`. Until we have the
  agent's read of the value and the work AND eyes on it (8+ photos scanned, a
  walkthrough video on the offer, or `offer.seen`), the house is in range mode
  (`numberStance` → `mode: "range"`):
  - the float never leads with the number (`leadsWithNumber` is false), uses
    the rough wording with a range topped by ours, and asks for their read,
    then (once their read is in) "any chance of a few more photos or a quick
    walkthrough video?";
  - nothing goes on paper by machine: `paperWorthy`/`sendsItselfOnClear` say
    no, the silence and answer timers skip it, the pushback paper skips it,
    and the conversation's `sendOfferDocs` holds any send nobody pressed
    (`unattended`, `forRecord`, or an auto rule's `send_offer`) with a
    "Letter on hold" banner. A person pressing Send has decided;
  - the offer book tells the bot "RANGE ONLY until …": no firm number, no
    "our offer", no write-up ask.
  A person-made or published offer is firm. Matt's approval (below) clears it.
- **A listed house: the seller's number first** (`parties.agent.listedFirst`:
  `enabled` off by default, `minPctOfTheirs` 75). Agents only, the machine's
  first word on a house only (a person pressing Float, and a re-quote, skip
  it). `listedFit` in `startProactive`:
  - **ask_number** — a listed house (a list price, or our hook listing, and
    not off-market), nothing of ours on it yet, and no seller number known:
    the float becomes a take check that floats our ARV/rehab read and asks
    "what's the seller hoping to get?" (`subject.askSeller`). Their answer
    (filed as `property_details.sellerAsk`) fires the realm check the way
    their read does.
  - **no_fit** — ours is under `minPctOfTheirs`% of the seller's number (their
    words, a `house_mentioned` with one, or a counter), or of the list price
    once we've asked, and no number of ours has gone on the house (no price in
    the thread, no paper, no floated number): nothing with a number goes. A
    `kind_pass` with `why: "too_far"` says it's too far from where the seller
    is to send a number and asks for other fixers on or off market (no
    number). `offer.noFit {at, theirs, source, ratio, ours}` puts a **no_fit**
    row on Today ("ours is 68% of the seller's 600K") with Price it by hand ·
    Float ours anyway · We passed. It is never we_passed. The row goes when the
    number moves, a number is floated, paper goes, or the offer closes. The
    pushback paper never goes on a no-fit house.
  - 75% of theirs is not the counter walk-away (`WALK_AWAY_GAP`, 25% over the
    most we'd pay, so ours under about 80% of theirs): that rule answers a
    counter after ours went out and is unchanged.
- **Check it.** `POST /api/offers/:id/float {preview: true, realmCheck:
  {highStakes: {enabled: true}}}` on a big house shows the range and the
  question. Offers with `noFit` show on Today; `GET /api/offers/:id` shows
  `noFit` and `paperHeld`.
- **Never above the seller's own number (Matt, 2026-11-09).** The seller's
  own number is `sellerOwnNumber`: the agent's words (the dossier's
  `sellerAsk`), a `house_mentioned` with one, or their counter, newest first.
  Never the list price, a payoff or what they owe. When ours is above it,
  `listedFit` (any house, off-market too) says:
  - **requote_down** before anything of ours went out on the house: the most
    we'd say is their number floored to 250 (`to`, reason "capped at the
    seller's number"). The machine does not re-price the row by itself: the
    float stands down and the row says "re-quote it at N or price it";
  - **hold** once a number of ours went out (we never cut a number we gave by
    machine), or when the engine read its walk-away as far over theirs
    (`pricing.triage` "over_theirs");
  - **hold** too when the agent's repair figure landed after we priced it and
    is above our rehab (`workAfterPricing`): "the agent put the work at 90K
    after we priced it on 45K".
  With the switch off, `startProactive` still never floats a realm check or a
  hot push above the seller's own number, and never floats an engine number
  the agent put more work on since.

### The agent's own numbers only ever lower ours (2026-10-16)

An agent brought us a Shoreline house and said it was worth 650–680K fixed up
and needed 80–100K of work. Zillow had no record of the house. The rough pass
guessed its size from the comps and stretched three small sales to 842K. The
bot texted "we're actually seeing comps closer to 842k fixed up", then
"around 531.5k". He said yes. On his own numbers it is about 380K. The county
has no house at that number, so the address was probably wrong too.

- **No record of the house, no number.** The map places an address whether
  or not a house stands there. A subject with a point but no size, beds, baths,
  year built, home type or lot (`knowsTheHouse` in auto-underwrite.js) holds
  with `NO_HOUSE_RECORD`. That reason is an address hold:
  - the triage asks the agent to confirm the address;
  - no rough number or rescue prices past it;
  - the comps' size is never lent to such a house.

  Over 2026-10-05 to 10-16 this would have held 3 of the 19 rough numbers
  (Shoreline, a 1.19M Redmond offer, and a Puyallup house).
- **Their value under ours prices the house** (`theirNumbersBound`, pure). It
  takes the agent's value (the dossier's `agent_estimate`) when it is under
  ours, with or without a list price. A higher value of theirs changes nothing
  here; that is the rescue's and the re-quote's. It runs after the rescue and
  the rough pass, on clean runs too. The offer carries `autoUnderwrite.agentValue
  {theirs, ours}`, and the basis reads "their 665k value (our comps read
  842k)".
- **Their repairs over ours are budgeted.** A repair figure of theirs above
  ours replaces ours. A lower one leaves ours alone (the rescue's own
  quarter-cut is unchanged).
- **The reply never argues the value up.** Once they've said what it's worth,
  `evaluateReplyGates` holds a draft that names a value above theirs (more
  than 5%; `valuesWeName` in shared/current-offer.js reads "842k fixed up",
  "comps closer to 842k", "ARV around 842k"). It also holds our own ARV said
  back within 2% without a value word. Their own figures may be echoed. Their
  value comes from this message's take (the model's, else `agentTakeFromText`,
  which now reads "value fixed up could be" followed by two figures), else their
  timeline (`theirValueFor`). Outbound texts read it from the dossier. Before
  they've said, floating our ARV to get theirs (the take check) is unchanged.
- **Check it.** `GET /api/offers/:id` → `autoUnderwrite.agentValue`, and the
  `warnings` "priced on their … value" / "repairs at their …". A held reply
  shows "… for what it's worth fixed up — they said …".

### The current offer — one live row per house (2026-09-25)

13041 SE 208th St, Kent. Five offer rows on one house: a July offer, two
August revisions, an August draft, an unsent first pass. From 8/7 on, the
thread said "~400K". On 9/22 "She's at $420k" landed as a counter on the July
row (416,500), the only one not marked passed. On 9/25 "draw it up" was read
as realm_yes, and the rule's `send_offer` auto-sent a letter of intent at
416,500. It was off that July row, and the draft's own summary said "400k".
The acceptance band then released "I'll draw it up in the morning" as the
seller taking our number. The deal died on it. About 20 selectors each
picked "the" offer their own way, mostly newest-`createdAt`. A revision keeps
its `createdAt`, so a re-priced row sorted *below* the stale one it replaced.

**The rule** (`shared/current-offer.js`, derived on read, nothing to migrate):
1. A draft is never current.
2. A deal on the house is current. A deal is never superseded.
3. A row a person pinned is current, until a sibling is **sent** after the pin.
4. Otherwise it's the row whose number moved last: sent, revised, re-quoted,
   or created. A status change is not a price move.

Status never disqualifies. A passed current offer is still our number on that
house. Every other row on the house is **superseded**.

Since 2026-10-23 the editor never adds a row to a house that has one (see
"Saving an offer: it saves as you type"). Superseded rows are older
history, or what auto-underwrite and the machines still write.

**Every machine path acts on current offers only:**
- the conversational deps in `routes/offers.js` (via `currentOffersFor`):
  status, heat, realm, re-quote, counter revise, promote, `sendOfferDocs`
- the counter band and the acceptance band
- the follow-up ladders (offer nudge, hot push, passed check-in)
- the price watch, the nightly audit, the promise resolver
- the board (one card per house; a draft on an older row moves to the current card)
- the GHL mirror's value and the agent's offer-status tag

A selector finds the current row of the named house, then applies its own
status filter to that row. If the row fails the filter, the selector refuses.
It never falls back to a superseded sibling.

**Paper holds.** `paperCheck` / `ourComeDown` look for a lower number we
texted after the current row last moved.
- A reply whose actions would send the offer or call it in the realm is held
  as `stale_number`. Its paper actions move to "ask", the offer is stamped
  `paperHeld`, and the draft carries `paperHold`.
- The nightly audit never releases a `stale_number` hold.
- `sendOfferDocs` runs the same check for every machine caller:
  `onOfferCreated`, the retry tick, the audit's queued send. If it can't read
  the thread, it holds.
- Both bands gained a `current_number` check.

`ourComeDown` doesn't count the offer's own number said short ("227K" for
227,552), or figures named as ARV, rehab, repairs or work.

**The machine never raises our own number (2026-09-29).** 336 SW 15th St,
Chehalis: we quoted 185k. The agent said the floors were new, a re-underwrite
landed at 192,250, and the realm check texted "we can go around 192k" to an
agent who hadn't countered. Separately, the hot push asked her to write it
up at 173k, which was her other listing's number.
- `machineRaise` finds the last price we texted on the house, in a line of
  ours that names its number and street (`lastQuoteOnHouse`). It fires when
  the offer is above that price and no person has stood behind it since. A
  pin, a revision, a re-quote, a send, or a row a person made or published
  counts as standing behind it.
- `startProactive` reads the thread before a realm check or hot push and skips
  on a raise. The skip is marked on the offer (Today's "priced, not floated"),
  and `floatNumber` leaves a contact note. **Float** on the offer
  (`personAsked`) sends it anyway.
- `paperCheck` holds paper on a raise the same way it holds a come-down, and
  offers **Re-quote at** the number the agent has.
- The hot push may name only its own house's number (`onlyFloats`), not every
  number in the agent's book.

**The bot's offer book** lists one line per house: the current row, plus a
count of superseded rows. Superseded amounts are stale, so a draft that says
one is held.

**Where you see it:**
- **Offers tab:** a green *current* pill when the house has more than one row.
  Superseded rows are greyed with "superseded by $X". The funnel chips count
  current rows only.
- **Status menu:** "Make this the current offer" (`PATCH /:id/current`) and
  "Unpin".
- **Editor:** a superseded banner.
- **Held-paper banner** (editor, offer window, Today's pane): **Re-quote at N**
  (`POST /:id/requote`) re-prices the row in place. Nothing is sent; Send is
  your next press.
- **Today's pane:** shows the house's current offer, even when the row
  pointed at an older one.

**Before and after deploy:** run `node scripts/current-offer-report.mjs`
(read-only). It lists every house with more than one offer, the current row,
the row the old send path would have picked, and any paper that would be
held. First run, 2026-09-25: 207 houses; 57 with more than one offer; on 36
of those the old path picked a different row; 2 held.

### Next follow-up — one answer per offer (2026-09-29)

Matt asked for every offer to be in the right stage and to show the follow-up
it has coming. On 9/29 the live book had 230 houses. Every ladder was on and
auto-sending on the Full dial. Offers still stalled, for four reasons:

- **The offer ladder ended at their first reply.** `stopOnAnyInbound` turned
  "they answered, we answered, then silence" into no clock at all.
- **`no_response` had no clock.** It is revivable, but only `passed` got
  check-ins.
- **A sold or pending house kept getting check-ins.** The price watch saw
  it go, but the check-in ladder never asked.
- **Nobody could see what was next.** The preview ignored inbound, caps and
  the hot and passed ladders.

**What changed in the sweep** (`ghl-broker/follow-up-sweep.js`):
- **Re-anchor.** The offer nudge re-anchors on the last time the thread was
  dealt with, instead of stopping. A reply sent counts. So does a closer we
  left unanswered on purpose ("ok thanks", a draft that was dismissed or
  skipped). The anchor day rides in the subject id (`offerId@day`), so the
  new rungs get fresh claims, the same trick the hot push uses.
  - It asks `threadHealth` first, like the hot push. It ignores the
    two-unanswered stop, which the plain offer ladder never had either.
  - If their text is the last word and nobody has dealt with it, there is
    still no nudge. That is a reply owed, not a follow-up.
- **Gone-quiet offers.** `passedCandidates` reads `no_response` as well,
  counted from its no_response history entry. The check-in text says "we
  never heard back" instead of "they passed" (`outbound.quiet`).
- **Off the market.** A `listing_off_market` event after the pass or silence
  ends that house's check-ins.

**The column.** `nextFollowUp` in `shared/next-follow-up.js` is pure. It uses
the same start points as the sweep (`offerNudgeStart`, `offerNudgeAnchor`,
`passedStart`, `threadTimes`, `nextRungAt` in `shared/follow-up.js`), so the
day it shows is the day the sweep acts. First match wins:

1. **Nothing, by design.** A deal, our pass, a superseded row, a draft, or
   an accepted offer.
2. **Stopped.** They opted out, or you stopped it on Today.
3. **Queued.** A draft is already scheduled; its send time shows.
4. **Reply held.** Their text is waiting on you.
5. **The soonest of:**
   - a promise we made
   - a check-in they asked for
   - the hot push
   - the offer nudge
   - the passed or quiet check-in
   - the float timer (after a day overdue, it reads as yours)
6. **None scheduled**, with the reason (the ladder ran out, the machine
   stands down, and so on).

A rung lands on the first daily sweep at or after its day (16:00 UTC). A
weekend rung moves to Monday unless `autoSend.weekends` is `all`. The weekly
per-contact cap can't be seen ahead of time, so the column is the plan, not a
guarantee.

**API.** `GET /api/offers?lean=1&next=1` adds `nextFollowUp {at, kind, label,
who, reason, overdue}` to each row. It is opt-in, like `activity=1`. It costs
two location-wide reads (reply drafts and the clocks' events), done in
`ghl-broker/next-follow-up.js`.

**Opening the Offers page is a light read (2026-11-23).** The page's load,
`GET /api/offers?lean=1&limit=2000&activity=1&next=1`, used to read the
location's 4,000 newest reply drafts whole (~10KB each, mostly prompt
context) on every load, on the one broker that also takes GHL's webhooks.
`ghl-broker/offers-list.js` now does the work:
- **Trimmed drafts.** It reads `store.listReplyDraftActivity` (both
  backends; `draftActivityRow` / `draftActivityQuery` in `store.js`): only
  the fields the two columns read, which are id, contact, status, the four
  times (`createdAt`, `updatedAt`, `sendAt`, `sentAt`), `autoSent`, `intent`,
  `answeredBy`, the inbound text (threadHealth reads its words), and
  `outbound.kind`/`offerId`. The window is the column's own
  `NEXT_WINDOW_DAYS` (130). `attachNextFollowUps` reads the same way when no
  drafts are handed in, which also lightens Line.
- **A minute per location.** The whole response for that load (both columns,
  no `contact_id`) is kept 60s. Any offer write (`createOffer`, `updateOffer`
  or `deleteOffer`, counted in `store.js` `offerWriteGeneration`) drops it at
  once. Two loads at the same moment share one read. A new draft or event
  isn't an offer write, so a queued text can take up to a minute to show.
- `offers-list.test.mjs` pins that the trimmed read gives the same Next
  follow-up, Last activity and Floated stamps as the whole one. Dropping any
  field the columns read fails it.

**Opening the Offers page doesn't wait on the whole read (2026-12-30).** Timed
on the live broker the page's load took 0.3s when the kept minute was current
and 10 to 15 seconds when it wasn't, and it rarely was: any offer write drops
it, and the machines write offers all day. The page showed nothing meanwhile,
and read it all again on every return to the tab. What changed:
- **The page asks for the next step alone.** Its load is now
  `GET /api/offers?lean=1&limit=2000&next=1&stale=ok`. `activity=1` (every
  agent's last activity: the timeline plus ten pages of GHL conversations)
  fed a column the page stopped showing on 12-16; it still works for anyone
  who asks. `floatedAt` is attached whenever the location's drafts were read,
  so the next-step read carries it too.
- **`stale=ok`: the answer the broker has.** `createOffersListCache.latest`
  (`offers-list.js`) answers at once from a kept answer under 35 minutes old
  (`OFFERS_LIST_STALE_MS`; ten minutes until the broker began reading one
  for itself, below). Under a minute old it stands even with an offer
  written since; older, it is served while one newer read runs behind it. So
  a busy day costs one whole read a minute a location at most. The response
  says `stale: true` with `ageMs` when an offer may have been written since
  it was read, and `refreshing: true` when a newer one is on its way. Without
  `stale=ok` the route waits for a current answer, as before.
- **Two reads at once, whichever lands first is shown.** The page reads the
  rows on their own (`GET /api/offers?lean=1&limit=2000`, never kept, always
  as they are now) beside the kept answer (`offers-refresh.js` `openBook`).
  Rows that land first say "Updating…" for the next step until it arrives.
  A kept answer that lands first is shown, and the rows fold in what was
  written since. A stale answer read before this app last saved an offer is
  never shown as rows (`bookUsable`): the page waits for the rows instead.
  The broker reads the book once for the two (`createSharedRead`).
- **The page keeps its book while the app is open** (`offers-book.js`).
  Coming back to Offers shows it at once; within a minute of a read nothing
  is read again. An offer saved while the page is closed drops it.
- **A deal on a row leaves its heavy readings behind.** `feedbackPackage`
  and `postMortem` (`LEAN_DEAL_DROPS` in `shared/offer-status.js`, dropped in
  the lean SQL and in `toListOffer`) were 1.06 MB of the 4.3 MB list, 375 KB
  on one row. Deals, Lessons and the Line read the whole deal
  (`store.listDeals`), so nothing that shows them reads a row.
- **The broker reads the answer for itself** (later the same day). Timed
  live after the above shipped: rows in about 2 seconds every time, the kept
  answer in 0.2 to 0.4s, but the first open after a deploy still waited 15.5s
  for the next steps (a new process has nothing kept; the same read is 6.5
  to 8s once the process is warm), and so did one after ten minutes with
  nobody on the page. Now `broker.js` runs `warmOfferBooks`
  (`offers-list.js`) as soon as the store is up and every fifteen minutes
  after (`OFFERS_BOOK_WARM_MS`, its own timer, not the tick: a tick held up
  by GHL would leave the page waiting). It calls the offers router's
  `warmOfferBook`, which reads exactly what the page asks for into the same
  kept answer (`createOffersListCache.warm`). It leaves an answer under a
  minute old alone and never starts beside a read already out; the page
  opened while it runs shares that read. Store reads only: no GHL, nothing
  written. A read that fails is logged and the page waits as it did before.
  The start logs `offers list read at start for <location> in <ms>ms`.
  Cost: 96 of these reads a day per location with nobody on the page.
- **The rows are kept in memory too** (2026-12-31). The rows read
  (`lean=1&limit=2000`) was still 1.7 to 4 seconds, all of it the lean query
  over 1,200 rows. `createLeanBook` (`offers-list.js`) keeps each location's
  lean rows; after an offer is written it re-reads that offer's row alone
  (`store.listOffersByIds`, told which by `offerWritesSince` in `store.js`,
  a log of the last 2,000 offer writes). A row that comes back replaces the
  kept one, one that doesn't was deleted. The whole book is read again when
  the log can't say what changed, when more than 200 rows were written, when
  the kept book is over 20 minutes old, and on every one of the broker's own
  reads (start and each fifteen minutes), so nothing the log missed outlives
  that. It holds because one broker runs and every offer write goes through
  `createOffer`, `updateOffer`, `deleteOffer` or `replaceReviewDraft`
  (`OFFER_WRITE_METHODS`): **a new way of writing an offer row must be added
  to that list**, or the page shows the old row for up to fifteen minutes.
  Lean reads with `contact_id`, and whole-document reads, still go to the
  database each time.
- Check after a deploy: `curl -s -o /dev/null -w '%{time_total}\n'
  'https://offers.shepflips.com/api/offers?location_id=…&lean=1&limit=2000&next=1&stale=ok'`
  as soon as `GET /` shows the new commit. It answers in well under a second
  once the start read has landed (up to ~20 seconds after the process
  starts), and from then on whatever was written or however long nobody
  looked.

**An offer's type (2026-12-31).** Matt, 12-30: filter offers by type. Every
list row from `GET /api/offers` now carries `type`: `agent`, `seller` (Direct
to seller) or `luxury`. The rules are `shared/offer-type.js` `offerTypeOf`, in
order: the type set by hand on the offer (`offer.offerType = { value, by, at }`);
a luxury lot (`isLuxuryLot`); an offer whose contact is a homeowner; otherwise
Agent. It is a label for the filter and changes no price, lane, text or tag.
- **Who is a homeowner** is one read per location, ids only
  (`store.listSellerContactIds`): the lot finder's owners, any contact with a
  `lot_owner_*` event, a profile filed as `owner`, and a profile whose stored
  GHL tags fit `settings.offerTypes.sellerTags` (default `lot-owner`,
  `lot-pocket-*`, `src-trustee-sale`, `seller`, `seller-*`; `PATCH
  /api/offers/settings { offerTypes: { sellerTags: [...] } }`, no page for it
  yet). The broker keeps the answer fifteen minutes and reads it again on its
  own fifteen-minute read, so a contact newly tagged shows within that.
- Stored tags are as last seen in GHL (`contact_profiles.tags`, written when
  a contact is reconciled). A contact tagged in GHL since then is missed until
  its profile is read again.
- A single-family offer to a lot-finder owner is already put in the luxury
  lane (`luxuryLaneFor`), so it reads Luxury, not Direct to seller.
- By hand: the Type picker in the offer editor's header (`OfferTypePick.jsx`),
  `GET` and `PATCH /api/offers/:id/type` (`"agent" | "seller" | "luxury"`, or
  `"auto"` to take the mark off). A full save keeps the mark.

**The Offers page (2026-12-31: a plain list by status and type).** Matt,
12-30: "we've overcomplicated the UI and need to be more minimalistic… the
only thing that helps is the ability to see/organize offers in list view". The
page is tabs, a type filter, search and the rows, and nothing else above them.
`messaging-app/src/offer-place.js` is the only place that decides a row's tab,
status word and next step; `OfferList.jsx` draws it. Derived on read: no
stored status, GHL card, follow-up or send changes.

| Tab | What's in it | Order |
|---|---|---|
| **Negotiating** | they said yes (accepted with no deal yet, a price agreed, writing it up, or a yes on GHL's Needs Matt list, even on a house we passed on), countered, or hot | a yes first, then hot, then countered; the newest news first in each |
| **Sent** (`active`) | they have our number and the next step is automatic, or yours on a later day | hot, countered, sent, then the soonest step |
| **Not sent** (`notsent`) | our number hasn't gone out, by letter or by text (`wasSent`); and an offer that didn't reach them (a letter on hold, a send that failed on every channel) | newest first |
| **Done** | They passed, We passed, No longer available, No reply | newest first |
| **All** | every offer, replaced ones and deals too | open ones first, then newest |

- Every current offer that isn't a deal is in exactly one of the first four
  (`offer-place.test.jsx`). The page opens on Negotiating, or on the first tab
  with anything in it.
- **The type filter** is under the tabs: All, Agent, Direct to seller, Luxury
  (the row's `type`, "An offer's type" above; a row with none yet is worked out
  in the page from the offer alone). Each chip counts what the tab holds and
  each tab counts within the type. Every row says its type.
- **There is no Needs you tab, chip or count on Offers** (Matt: "annoying and
  duplicative"). What only a person can do is still worked out (`askOf`) and
  said on the row in words, under the house: "They accepted and it isn't a deal
  yet", "They asked for proof of funds", "The offer didn't go out: the last
  send failed". A yes also reads **Said yes** as its status word, sits first on
  Negotiating, and posts to Slack as before. `needsYou` still puts each Needs
  Matt item on the house it is about. An item about no single offer has no row
  (there is no offer to open); it is in Slack and on the person's record.
- **A click on a row opens the offer in its editor**, over the list
  (`OfferEditorSheet.jsx`): see it, change it, set its type, send it, record
  what happened. **Conversation** in the editor's header opens the person's
  record with the thread and a reply box, over the editor. The open offer is
  kept in `?offer=<id>`, so a link or a reload opens the same one. A deal's row
  (All and search list them) goes to its deal. A row has no button of its own
  but the ★ (a star is Hot, which moves it to Negotiating).
- **A row** is the house and the person, its type, our number ("They want
  $655,000" under it on a counter, "Agreed $322,000" once a price is agreed),
  one status word (Needs a price, Check the price, Priced, Sent, Hot,
  Countered, Said yes, or how it ended), and one next step in words: what you
  do next ("Price it", "Send", with the day a house passes by itself), or
  "Automatic · follow-up text Thu" when it goes by itself. A house to price
  also shows what the agent gave: asking, ARV, repairs and their words.
- **Search** covers every offer, whichever tab you were on, then people in
  GoHighLevel who match, offer or not; the type filter narrows it too. The
  column headings sort; a third click goes back to the tab's order.
- The tab, the type and the search ride in the URL (`?filter=`, `?type=`,
  `?q=`; not `?tab=`, which is the deal window's). An old `?filter=` key opens
  the tab its rows are in now (`tabFromKey`): `needs` and `needs-yes` open
  Negotiating, `needs-price` and `letters` Not sent.
- Changing a status shows "Updating…" rather than a schedule worked out for
  the old status.
- More → Sellers → **All luxury offers** is the same list with search and no
  tabs or type filter.
- **Taken off the page on 2026-12-31**, and where each went: the Needs you tab
  and the red chip beside Offers (said on the row); the "Scheduled agent
  texts" button (`MessagePreview.jsx`) and the "We took another look" list
  (`AnotherLook.jsx`), both now on Automation → Scheduled & sent; the hint
  line over each tab; the "Show N older" fold (old drafts are just listed,
  50 rows at a time); the split view with its rail, arrows and J/K keys
  (`OfferRail.jsx` deleted); the row's action button and Edit offer (the row
  is the button). Gone before that, with the table: grouping by agent, ticking
  rows, the Full table, the queue tiles, the numbers strip and the GHL stage
  strip. The reply rate is `offer-stats.js`, for Reports → Results.

**Hot is not a yes (same day).** Four offers went hot when the agent said
they would take our number to the seller (`signal: "presenting"`). The push
to paper was about to ask each agent to write it up before the seller had
answered. `pushesToPaper` (shared/offer-status.js) now decides the push. It
needs a yes: an agreed price (`priceAgreed`), the `writing_up` signal, or
your own flag. "Presenting" and "warm" still put an offer in the Hot lane,
but the offer nudge keeps it until a yes. The sweep, the hot_push `ready`
check and the column all read this.

**Fixing a status after the fact.** `PATCH /api/offers/:id/status` takes an
optional `at` (ISO, between the offer's creation and now) and `amount` (only
with countered; it becomes `offer.counter`). A July pass marked in September
keeps its July date, so its check-ins count from then.

### One voice, a recorded yes, and room for replies (2026-09-29)

**A machine text never talks over a reply that is waiting.** Until now every
text the machine started (a nudge, a check-in, a float, a price drop, a
promise) superseded whatever was in the contact's outbox, so a question held
for you left Today and a canned text went out in its place. Now
(`blockingDraft` in shared/follow-up.js, `draftWaitingOnYou` in
ghl-broker/outbox-guard.js):

- A reply to their text, or anything a person wrote (your check-in, your
  answer on Today, the walkthrough ask, a queued deal text), holds every
  machine-started text for that contact. The row's reason reads "their text
  is waiting on you" or "your check-in to them is waiting in the outbox".
- An older machine text nobody sent is still replaced by the next one.
- A text that carries on from a reply may replace that reply and no other:
  the realm check after their read, the re-quote on their numbers, and the
  "never got a reply" check-in, which is the net under the draft it was made
  for (`continues`).
- A person pressing Float, or your answer on Today, replaces anything, as
  before.
- Every sweep asks before it claims its rung, so a text that waits spends
  nothing and goes on a later run: the follow-up sweep, the promise, check-in
  and address sweeps, the audit's nudges and re-quote, the held-underwrite
  ask, the promise driver's float and the float timer. A float that waits is
  not filed as skipped, so the timer floats it once the reply is dealt with.

**A seller's yes at our number is an agreed price.** "The seller accepted"
used to add the `seller-accepted` tag and warm the offer, and nothing else:
the push to paper waits for an agreed price, so the offer kept its weekly
"any update?". Now the reply agent checks the yes
(`acceptanceAtOurNumber` in shared/auto-accept.js: sure, one house, no other
number named, the thread's number is the offer's) and injects
`mark_offer_agreed`, which is never wirable on a rule. It writes
`offer.agreed {via: "acceptance"}` and a ledger line "accepted our offer — at
N, not in writing yet". The price is locked, `hot_push` picks the offer up,
and the Offers column says "Push to paper". A yes on an offer they passed on
brings it back; a house we walked from is never brought back. It also writes
`acceptanceSignal`, which the acceptance band's once-per-offer check had been
reading while nothing wrote it.

**Replies to people always have room.** `conversationAi.dailyCap` counts
every draft of the day, but it only ever stopped replies. Machine-started
texts now stop a reserve short of it (`REPLY_RESERVE_SHARE` 25%, at least
`REPLY_RESERVE_MIN` 10): with the live cap of 400 the machine stops at 300 and
the last 100 are for people who text us. Both constants are fixed, not
settings. The day's count reads past the cap (it used to stop at 500 rows),
and the band's daily count reads the whole day.

**Nudges say only what's true.** An offer nothing went out on (no letter,
nothing floated) is not nudged: the float timer owns it. A number floated by
text is followed up from when it was floated, and the nudge, check-in and
price-drop texts say "the number we floated", never "the offer we sent"
(`whatWentOut` in reply-agent.js).

### One agent, one house at a time (2026-10-02)

**Why.** Every house kept its own clock, and nothing looked at the agent as
one person. One listing agent got six machine texts from 9/19 to 9/30 about
three houses: the live offer's nudges, a ten-day check-in on a house they had
passed on in August, and one on an old row of a house that had sold. On 9/21
the passed-house check-in went out *instead of* the nudge on the live offer:
both were due that morning, and the later draft replaced the earlier one.
The weekly cap (`maxPerContactPerWeek`) only counted the morning's run, so
three texts in five days each looked like the first. The nightly audit's
"floated, never heard back" nudge wasn't counted as a rung either, so the
sweep asked the same thing again two days later.

**Matt's rule** (`shared/agent-focus.js`):

- **The live offer is what we text about.** `focusOf` picks one house per
  agent from the current rows: a deal still closing, then an agreed price,
  an acceptance, a counter, and otherwise the open offer whose number moved
  last. A priced row nobody floated isn't live.
- **A house they passed on gets a light touch.** While a live offer is out,
  its check-in doesn't go on its own. When it's due it is held without being
  claimed, and rides on the live offer's nudge as one closing line: "still
  around if it ever shakes loose". It's a statement, not a question, with no
  number, at most once every `LIGHT_TOUCH_DAYS` (30). Its rung is then
  claimed (`follow_up_sent` with `data.aside`), and its `followUps` entry
  carries `aside: true`. A house we passed on never comes up. With nothing
  live, the check-in goes on its own as before.
- **One text a morning per agent.** The push to paper goes first, then the
  live offer's nudge, and the rest wait for another day.
- **Three days apart, two a week.** `minHoursBetween` now defaults to 72
  (was 40). The weekly cap counts what actually went out to them, sent or
  queued (`spacingHolds`, `machineTexts`). It covers the unprompted kinds:
  offer and counter nudges, passed check-ins, the agent check-in and the
  outreach texts. It never holds a reply, a number they're waiting on
  (realm/take check, take ask), a promise (promise due, call follow-up), a
  check-in they asked for, an address chase, a price drop, or the push to
  paper (which keeps its 20-hour floor).
- **Check-ins 14 days apart, whichever clock (2026-10-21).** Matt: "if we
  checked in the day before and then we double-text them the day after, it
  just comes off as too needy and aggressive." The check-ins are the agent
  check-in (`agent_pulse`), the outreach follow-up (`outreach_nudge`) and
  the passed-house check-in (`passed_checkin`). Each waits
  `CHECK_IN_GAP_DAYS` (14, stretched by "check in less") after any other
  check-in, sent or queued (`spacingHolds` in shared/agent-focus.js). A
  ladder's own next rung keeps its steps (the outreach follow-ups on day 3
  and day 10); the agent check-in has no ladder, so it is spaced against
  itself too. A held check-in is voided and tried on the next run.
- **A nudge another path sent is that day's rung** (`rungsCovered` and
  `nudgeTimes` in shared/follow-up.js). That covers the audit's nudge and a
  Float pressed by hand. The Offers column reads it the same way.
- **A ladder that keeps asking has no "last check".** With `repeatEvery` on,
  the day-14 nudge used to say "I'll leave it alone" a week before the next
  one. Repeat rungs are now worded as repeats.

**Where it's enforced.** The follow-up sweep asks before it claims, so a
held text spends nothing. `startProactive` asks again for every other door
(`agentTurnReason` in ghl-broker/agent-focus.js): the audit's nudges, the
agent check-in, outreach. A refusal there comes back as `{ skipped, spaced:
true }`. The Offers column and the work pane show a passed house as "Rides on
the <street> nudge".

**Live setting.** The saved config keeps whatever `minHoursBetween` it has.
Prod had 40 on 2026-10-02, so set it to 72 when this merges.

### Reads that keep the newest (2026-09-29)

Several reads stopped at a fixed number of rows and kept the OLDEST, so on a
busy location the week every clock was asking about was the part cut off.

- **The timeline window** (`store.listContactEventsSince`): past its limit it
  now keeps the newest rows and says so (`rows.truncated`). A reader that
  needs all of a window pages through it (`listContactEventsPage`, and
  `allEventsSince` in ghl-broker/contact-events.js). The 14-day outreach
  follow-up read enrollments and replies together, oldest first, capped at
  5,000: months of replies filled the read and this month's enrollments fell
  off the end. It now pages the enrollments and checks each agent's own
  timeline for a reply.
- **The follow-up sweep's offers** (`followUpRows`): open offers used to be
  read oldest-first, 200 at a time (400 for check-ins), superseded rows
  included. Now it pages through the whole book (500 a page, up to 5,000). A
  run starts at most `MAX_STARTS_PER_RUN` (150) texts, hot pushes first, so a
  backlog the paging uncovers goes out over days; a ladder only ever fires its
  latest due rung. The push to paper no longer counts against the week's
  two nudges.
- **The price watch** reads only its 90-day window, all of it. It used to take
  the oldest 300 offers of all time and then keep the last 90 days.
- **The buyer book**: `listInvestors` stopped at 2,000 rows sorted by name, so
  the end of the alphabet silently left every pulse, wave and search. It reads
  the whole book now (and `listContactProfiles` 20,000).
- **Underwrites that never ran**: an address that waited past the daily cap
  for 3 days, or was refused on the tick, is written down
  (`underwrite_dropped`) and shows on Today under "Underwrites that never ran"
  with a Run it now button, until the house has an offer or a week passes.
  It used to be a console line.
- **Flow**: "Replied" counts only agents answering, meaning their inbound text
  or a call. Investors, and the backfill's summaries of our own texts, no
  longer count. "Opened" is measured against the buyers blasted, so it can't
  pass 100%. The page says when a window was bigger than one read holds.

**The price watch sees more.** A house that went off the market and comes
back is recorded (`listing_back_on_market`). Off-market no longer ends its
check-ins for good. With `followUp.relist` on, the passed-offer check-ins
start over from the relist and say it's back on the market. A drop found
while their text (or your own draft) is waiting in the outbox is kept
(`priceWatch.dropOwed`) and texted on a later run, measured from the price
before the drop. With `followUp.watchFloated` on, a number floated by text
and never sent is watched too. Both switches ship off.

**A number texted in a plain reply counts as out (2026-10-16).** Our number
said in an ordinary reply leaves the offer "new" with only `floatSentAt`, no
realm check's own stamp. The follow-up sweep learned to nudge it the same
morning (b8c360e); three readers still took it for a number that never went
out:
- **The price watch** skipped it, so a cut on that house went unseen. It now
  reads `floatSentAt` like a realm check's stamp, still behind
  `followUp.watchFloated` (off in code; the coordinator turns it on).
- **The Offers column** (`nextFollowUp`) said "Our number never went out" and
  the agent check-in read the offer as unsent and took the agent; it now
  shows the offer nudge, counted from `floatSentAt`, the way the sweep acts.
- **Today's "Priced, not floated"** row (and the float timer it drives) no
  longer lists it, so the number is never floated a second time.
No switch beyond `watchFloated`. Check: an offer with `floatSentAt` and status
new shows "Nudge · …" in Next follow-up, and once `watchFloated` is on the
next morning's watch (`job_cursors` row `priceWatch`, `last.watched`) counts
it. Not changed: the board's
lane (`laneFor`) still places such a row in "ready", which the GHL mirror
reads.

**Reads that only need a few rows ask for a few (2026-11-09).** Three reads
pulled whole tables to keep a handful of rows:
- **The tick's two send retries** (`retryPendingOfferSends`,
  `sendPaperAfterSilence` in routes/offers.js) read the newest 300 whole
  offer documents every fifteen minutes. They now ask
  `store.listPendingOfferSends(locationId, { limit, floatedSince })`: among
  the same newest 300, only an offer with `autoSendPending`, or (with
  `floatedSince`) a float since then with no `paperAfterFloat`, never a deal.
  The paper send picks the house's current row off the lean book, as before.
- **Names for a few contacts** come from `store.contactNamesByIds(locationId,
  ids)`: the investor book's name, then the contact record's. Flow used to
  read the whole investor book (about 3.5MB) on every thirty-second poll for
  them; Today's `namesFor` read 5,000 contact records. Since 2026-12-05
  Today's own name map and its own-contact check read this way too.
- **Typed event reads across a location** ("every stop since 1970", a year of
  lead events) have their own index, `contact_events_loc_type_at_idx` on
  `(location_id, type, at desc)`. Additive; the first boot that applies it
  builds it once.

### The tick: every job on its own, every day comes back (2026-09-29)

**One job can't stop the others.** The 15-minute tick ran every job for a
location inside one try/catch, so a throw in an early job skipped everything
after it: promises, the audit, the price watch, the waves, the pulse, the
calls. The jobs are now a list (`TICK_JOBS` in broker.js), each run on its
own by `runLocationTick` (ghl-broker/tick.js). A failure is logged as
`tick:<area> failed` and recorded in `app_errors` under that area. The nightly
enrich sweep is awaited now: it is async, and its rejection used to escape
the tick entirely.

**A daily run a deploy kills comes back the same day.** Every push to main
redeploys the broker. A daily job that stamped its cursor and then died used
to lose the day. The follow-up sweep, the outreach follow-up, the dispo
second wave, the nightly enrich, the price watch and the tier check now share
the audit's gating (`claimDailyRun` / `closeDailyRun` in
ghl-broker/daily-gate.js):

- the cursor carries `run` while the job goes and `last` when it's over;
- a run still marked going after 45 minutes with nothing in memory behind it
  is retried;
- a failed run is retried up to four times a day, 20 minutes apart;
- a new day may start anywhere in the job's window (follow-up sweep 16–19
  UTC, outreach follow-up 11am–4pm PT, dispo waves 17–21 UTC, enrich 10–13
  UTC, price watch 9am–5pm PT, tier check 7am–8pm PT), so a deploy across
  the start hour doesn't skip it;
- a cursor from before this change (only `at`) counts as the day's run.

`GET /api/offers/automations/conversation/follow-ups` now returns `daily`: the
cursor's tries, whether a run is going or failed, and `last`, which is what
the day's run did. The tier check's summary moved into `last` on its cursor,
like the others.

**A restart or a deploy drops nothing, and a crash is announced (2026-11-09).**
The 11-09 crash was found by an audit script, not by the app. Pushes ran up
to 14 a day in October, and each one used to cost the tick its clock, could
send a due text twice, and dropped any reply job still in memory.

- **A crash says so in #machine.** At boot the broker writes the
  `brokerBoot` cursor with its commit (`RENDER_GIT_COMMIT`, ghl-broker/boot.js
  `recordBoot`). A start on the same commit as the last one is a crash or a
  restart by hand: the cursor's `last.status` is `error` with "restarted
  without a deploy (manual or crash)", and Slack's existing job-failed line
  posts it to #machine once ("Broker start failed its last run"). It shows on
  Automation → On & off → Background jobs as "Broker start" too. A crash loop posts once an hour; the
  line counts the restarts. The next deploy clears it and says nothing. The
  broker's memory is sampled onto the same cursor every 5 minutes, so the
  line also says what memory was just before it went down (an out-of-memory
  crash reads as a high number a few minutes before). A manual restart from
  Render's dashboard also posts; it is labelled "manual or crash".
- **`GET /` says more.** `offer broker ok @ <commit> db=pg schema=ok`.
  `db=file` means `DATABASE_URL` is missing and the broker is on the
  throwaway JSON file (claims and cursors won't survive a deploy).
  `schema=failed` means `schema.pg.sql` didn't apply and every column it adds
  is missing; `schema=pending` is the first seconds after boot.
- **The tick never runs over itself.** The 15-minute tick skips a beat while
  the last one is still going (boot.js `guarded`), and one tick runs 90
  seconds after boot, so a burst of pushes no longer leaves half an hour with
  no tick. The 30-second send loop has the same guard. A run going longer
  than 45 minutes (5 for the send loop) is taken for stuck on a call that
  never answered, and the next one starts beside it, with a log line.
- **A due text is sent once.** The send loop claims a draft with one
  conditional update (`store.claimReplyDraft`, both backends: scheduled to
  sending, only for the first caller) and sends only a draft it got back.
  During a deploy Render runs the old and the new broker side by side; both
  used to be able to send the same text.
- **A deploy finishes what it's sending.** On SIGTERM the broker stops every
  timer, claims nothing new, waits up to 25 seconds for the texts already
  going out, then exits. What's still scheduled stays scheduled for the new
  broker, instead of being cut off mid-send and handed back as "auto-send was
  interrupted".
- **Every inbound text is written down the moment it arrives.** The text
  webhook writes `inbound_received` (channel and GHL's message id, never the
  words) before the reply job starts (reply-agent.js `recordInbound`). GHL
  delivering the same text again, even after a restart, is skipped when a
  reply was drafted since, or when this broker still has the first one's
  reply job (under 10 minutes old). With no job here, the first try died
  before its reply started (GHL only sends again after a failure) or a
  restart took the job, and the text is answered.
  "The same text" is GHL's message id when the webhook carries one
  (`message.id`, `messageId` or `customData.message_id`), otherwise the same
  words from the same contact inside the same or the next minute.
  Automation → Scheduled & sent counts a reply from it, so a text the bot skipped
  (switched off, a cap, a hold) still counts as an answer. An auto-reply or
  our own words echoed back don't.
- **The boot pass (off by default).** `conversationAi.nightlyAudit.bootPass`:
  about 5 minutes after the broker starts, every text from the last hour with
  no draft, hold or "nothing to answer" after it is read back from GHL and
  goes through `startReply` like a fresh webhook: the caps, the stand-down,
  the gates and the dial all apply. Claimed on the `bootPass` cursor, once
  per start, retried by the tick if it failed, at most 30 a day. With it off,
  a dropped reply waits for the daytime pass or the 7pm audit, as before.
  The switch (since 2026-11-10): Automation → Bot replies → Advanced →
  "After a restart" → "After a restart, answer texts from the last hour that
  got no reply" (`BootPassCard`, messaging-app). Off by default; turning it
  on keeps the rest of `nightlyAudit` as it was, and Save writes it. By API
  instead: the PUT replaces the whole Conversation AI blob, so `GET
  /api/offers/automations/conversation/config`, set
  `config.nightlyAudit.bootPass` in what comes back, and `PUT` that whole
  `config` to the same path.

### Never more than our number (2026-09-28)

Jesse, 39811 226th Ave SE, Enumclaw. Our offer was 550K, already over
the band's ceiling (the ceiling reads 0 on this house). The passed check-in
asked if the sellers had moved. He came back with "$650 is their bottom
bottom … $650k plus my fees". The bot asked for his value and repairs. He sent
a scope, and the bot auto-sent a `deal_available` reply: "That scope is
workable for us at 650. Can you write it up on NWMLS forms". **"at 650" has no
k**, so `moneyIn` never saw a number and the money guard had nothing to check.
His "Yes I can do that" was then released under the acceptance band as "they
took our number". The band read the book's 550, not the 650 we had just
texted. Three days of "waiting on my partner" texts followed.

What holds it now:
- **Shorthand is money.** `shorthandPrices` (`shared/current-offer.js`) reads
  a bare 2–4 digit number beside a price word ("at 650", "do 650",
  "650 works", "650ish as-is") as thousands, when ×1000 is plausible beside
  our number (0.4–3×). It never reads a number before a unit or a capitalised
  street name, or the tail of a comma group. The gate's `said` includes it.
  Their shorthand ("$650 is their bottom") counts as theirs to echo.
- **Nothing above ours.** `evaluateReplyGates({ ourAmount })` flags any price
  in an agent reply above our number on the house (`pricesWeName`, slack
  max($1k, 0.5%)), even when the agent typed it first. Our number comes from
  `ourNumberFor(book.numbers, draft.propertyAddress)`: the come-down when there
  is one, and 0 for a named house with no offer. A `counter` stays clean so
  the band can weigh it, and the band's own words replace the reply. The gate
  carries `overOffer`, and `releaseForAudit` never releases it.
- Not counted as ours: the ARV, rehab or work, the list price, "came down to",
  "reads as", EMD or earnest, and "Nk is way past…".
- **The thread moved up.** `ourMoveUp` is `ourComeDown`'s other half. It finds a
  higher number we texted after the row last moved. Both bands' `current_number`
  check fails on it. `paperCheck` holds paper with no `comeDown`, so there is no
  "Re-quote at N" button: paying more is a person's call. The offer book tells
  the model the number is not ours, and hides the HOT line.
- **Counters read as theirs** in the book: "they countered at $650,000".
- The prompt's goal rule (3) says never to call a number above ours workable.

Replay over the 30 days before the fix: 11 of 606 agent replies with an offer
on the book would have held. Most were genuine mismatches, e.g. "still at 400"
on a 373.5K book, and "still good for 700k" on a 669K book.

**Rough numbers and the seller's number (2026-11-09).** In Bend an agent named
the seller's number and two minutes later the bot floated ours 49K over it.
The agent said yes, which unlocked the write-up ask.

- **Rough numbers are money.** `shorthandPrices` also reads "NNNish" anywhere,
  a number after "is", "likely", "probably", "land at", "number is", "come in
  at" or "around", "NNN range" and "NNN or so", and a band as its bottom
  third: "low 400s" is 400K, "mid 400s" 433K, "high" or "upper 400s" 466K.
  The unit, year and street skips still apply.
- **Their number said back is not ours.** A rough number after their words
  ("the seller's bottom is 450", "their number is", "he's hoping for") or
  after a figure that is no price on the house (HOA, dues, rent, taxes,
  payoff, owe, mortgage, loan, Zestimate, appraisal, assessed) doesn't count.
  These words only ever take a rough number out; a figure the gate already
  read as ours stays ours, and "our bottom line is 400" is ours. A hedge
  between the word and the number doesn't change whose it is: "the rehab is
  probably 110" and "ARV is likely 450" are the work and the value, never our
  price (a review on 11-09 caught the counter hold texting the rehab as our
  number). A year is never a rough price ("built 1995 or so").
- **Only our words are read rough.** The agent's own figures the bot may say
  back (the money gate's allowlist) are read as before
  (`shorthandPrices(text, ref, { rough: false })`), so reading more of our
  words never lets the bot echo more of theirs.
- **Never above the seller's own number.** The reply gate holds an agent
  reply that names a price above the house's seller number: "the seller's
  number on <street> is 610K: we never offer above it". The number is their
  own: the dossier's `sellerAsk`, a `house_mentioned` ask, their counter, or
  the one in the message being answered (the model's `propertyDetails.sellerAsk`,
  or their counter). Never the list price or a payoff, and never a figure
  under 10K (one filed without its thousands). Saying their number back, or
  ours at it, goes.

### What the drafts cost (2026-09-25)

September's bill was about $7 a day, and 85–90% of it was the reply drafter
on Opus 5, at ~100–130 drafts a day and ~5–8¢ each. What changed:

- **Every draft records its cost.** `usage` sits on each reply-draft row:
  tokens by kind (cache read, 5-minute and 1-hour writes, output), whether it
  was batched, and dollars (`shared/ai-cost.js`, prices from the pricing
  page). Address extraction and the coach log a line with the same numbers.
  Read it with `node scripts/ai-usage-report.mjs [--days N] [--pairs file.md]`.
- **The system prompt caches for an hour.** Drafts arrive every few minutes.
  The 5-minute cache missed about half of them, and each miss re-wrote ~5K
  tokens at 1.25x.
- **The output format is part of that cache, so it is one format per party
  for every machine text** (2026-10-02). Each kind used to carry a
  one-value intent list naming itself, so each kind (realm check, check-in,
  pulse, nudge…) had its own cache entry and re-wrote it at 2x: 46 writes in
  158 machine texts over two days. The kind is named in the text's
  instructions ("Set intent to …") and `parseDraft` stamps it on the draft.
  Replies to a person keep their own format and their intent list. A test in
  `draft-cache.test.mjs` fails if two kinds' formats ever differ again.
- **Sweep texts go through the Batch API at half price.** These are the
  `BATCHABLE_KINDS` in `reply-agent.js`: nudges, check-ins, pulse, hot push,
  promise and price-drop texts, first outreach.
  - They run on their own lane (`<location>:machine`, 8 wide), so they never
    queue in front of a reply to a person.
  - `draft-batch.js` collects them for 20 seconds and sends one batch.
  - Any error or refusal, or a batch not finished in 15 minutes, falls back
    to the ordinary direct call.
  - A redeploy while a batch is out loses those drafts, the same way it loses
    any in-flight job.
  - Switch: `conversationAi.ai.batchMachineDrafts`.
  - Never batched: realm/take floats, partner answers, address chases, and
    every reply.
- **Plain check-ins draft at low effort** (`LOW_EFFORT_KINDS`). Replies, and
  anything with a number, a counter or terms, stay at medium.
- **Address extraction runs on Sonnet 5 at low effort.** The coach runs at
  medium.
- **The thread reaches the model newest-first.** The prompt used to keep the
  first 14K characters of a 16K thread, which dropped the newest messages on
  long threads. It now keeps the last 14K. The classifier and extraction had
  the same cut.

**The shadow.** `conversationAi.ai.shadowModel` (Sonnet 5) drafts every
message beside the real Opus draft, until `shadowUntil` (2026-09-30).
- The shadow draft is stored on the row as `shadow`: its reply, intent and
  needs-a-person flag, the same gates' verdict, and its own cost.
- It is never sent or acted on.
- The real draft waits for it 20 seconds at most.
- Judge it with the report's `--pairs` file. If intent and gate agreement
  hold and the replies read right, change `REPLY_MODEL` to `claude-sonnet-5`.
  That's about 60% off the drafter.
- Set `shadowModel: ""` to stop it early.

### What every Claude call costs (2026-09-30)

The drafts report said about $8 a day while the bill said more. Photo scans
(up to 40 photos each), comp grading, enrichment, dispo ranking, party
classification, post-mortems and the coach were never metered.

- `ghl-broker/ai-spend.js`: every Claude call goes through `meterAi(feature,
  response)`. It logs the call and adds it to a per-day, per-feature ledger in
  `job_cursors` (location `_all`, name `aiSpend`, last 60 days). Metering never
  throws. Until `startAiSpendMeter` runs at broker boot it only logs, so tests
  and scripts write nothing.
- Features: `draft_reply`, `draft_machine`, `draft_shadow`, `photo_scan`,
  `comp_grade`, `address_extraction`, `enrich_contact`, `deal_interest`,
  `buybox_parse`, `buyer_rank`, `classify_party`, `post_mortem`, `coach`.
- Read it at `GET /api/offers/automations/ai-spend?days=N`. The last section
  of `node scripts/ai-usage-report.mjs` prints it.
- **Every model priced (2026-11-09).** `shared/ai-cost.js` prices Opus 5.5
  ($4 / $20, cache reads $0.20), Sonnet 5.5 ($2 / $10, cache reads $0.20) and
  Haiku 5.5 ($0.10 / $0.50, $0.50 / $2.50 once the prompt passes 100K tokens).
  A model id matches its longest listed name, so Opus 5.5 is no longer billed
  as Opus 5. A call on a model with no price adds $0, counts as `unpriced` on
  its day, and logs one warning per model per day. Yesterday's total is in the
  7am Slack post.
- **Drafts moved to Sonnet 5** (`REPLY_MODEL`). The case for it was 420
  drafts side by side with Opus 5: same intent 80%, same needs-a-person 87%,
  42% of the cost, and every number above ours caught by the gates. Sonnet
  has no server-side fallback, so `callDraftModel` writes a declined draft
  once more on Opus 5 (`REFUSAL_RETRY_MODEL`). The shadow stops by itself,
  because it only runs when its model differs from `REPLY_MODEL`.
- `classifyParty` set `output_config` twice. The second one (format only)
  dropped effort "low", so the call ran at the default. It is one object now.

### The nightly audit (2026-09-16)

**The audit answers what it finds (2026-09-22).** "From last night" had 18
rows and the bot had touched none; seven read "drafting was tried on an
earlier run and nothing came of it". Read against the threads: five were
tapbacks or closers ("Ok thank you", "Sound good.", a thumbs-up on Matt's own
text), one was the bot-off tag (Michael Lindekugel), one was the per-contact
cap (Melissa Willet, 12/12 after an eight-address afternoon; the same-day
retry hit the same cap). Now:
- a tapback or a closer (`isCloser`, shared) is read BEFORE the claim and is
  not a finding at all — not started, not on Today;
- a redraft that was skipped (a cap) says why on Today ("not drafted: this
  contact's daily cap reached (12/12)"), records an `audit_outcome`, and is
  tried again the next night, up to `MAX_REDRAFT_TRIES` (3) — the claim key
  carries `:tryN`;
- a hold before any draft (bot-off tag, live deal, "you have the thread",
  no party tag) writes a `reply_held` timeline row from the reply agent, and
  the next night's row says "the bot stood down: bot is off for this contact
  (tag: stop bot)" instead of "nothing came of it".
The per-contact daily cap now defaults to 0 (none) — Matt, 2026-09-22; the
location cap (400) still bounds a runaway loop.
What stays a person's by design: scheduling / wants a call (NEVER_AUTO; the
calendar booking that could release one is retired, 2026-11-10), a counter
with no number read, "other", a live deal.

Fifteen ticks push pieces of the loop. None of them stood back at the end of
the day and asked, per thread: did we answer? do we owe them something, and is
it on a clock? is the next move queued? Three threads went quiet on 2026-09-16
for three different reasons (a burst superseded the only reply, a held draft
nobody clocked, a reply job that hung) and each was invisible until Matt asked.

**What it is.** `shared/conversation-audit.js` is the analysis — pure, rows in,
findings out; read it to know what the sweep would and wouldn't do.
`ghl-broker/conversation-audit.js` runs it once a night at `nightlyAudit.hour`
Pacific (19 by default, after the promise window closes; retried through the
evening, a stale run retried like the outreach sweep's) with **zero GHL calls
except one cached `ghlLastMessages` read** — that read is what catches a text
that produced no draft row at all. Every finding names ONE existing mechanism:

- **Texts we never answered** — no row at all, or only rows a burst replaced →
  redraft via `startReply` (the redraft button's own path); a held draft →
  make sure the reply agent's "unanswered" check-in clock exists (same dedupe
  key, so never two); a `handled` wants-a-call → yours. When that check-in
  comes due it sends their text back through the reply path once ("their
  text, again"), and the draft it writes carries `fromCheckIn`. If that
  reply holds for a person too, it's yours (`heldAgain`,
  `shared/conversation-audit.js`): the audit books no more clocks, and a
  check-in still standing settles as `heldAgain` without a third go.
  Before this (2026-11-09, Bend), one text about when an agent could take a
  call was re-answered four times in twelve days, each draft waiting on
  Matt; 11 threads had the same shape. Drafts from before the stamp are
  matched by their same words, read before a "their text, again" with no
  other text or call of theirs since.
- **They said the number works, no offer went** → queued as `autoSendPending`
  (`by: "audit"`) so the morning tick sends it (`retryPendingOfferSends`
  honours that without the clean-underwrite switch). Never sends at night.
- **Still owed a number** — the promise sweep already texted once; the audit
  never texts twice. (What the machine would do about each one, and the rows
  that are never owed: "Promises", below.) Past two days with no word it books a morning check-in;
  under, a Today row (which is what keeps it visible past the queue's 3-day drop).
- **Counters nobody moved on** (48h, no re-quote/band/decline) → re-quote on
  the agent's numbers when re-quoting is on and a take exists; else yours,
  with their number, ours and the gap.
- **Floated, never heard back** / **offers with no follow-up clock** → when
  the offer ladder is on and the follow-up sweep hasn't run today, the sweep
  is started (once a night); ladder off → yours, said so.
- **Offers that couldn't send themselves** → yours, with the reason.
- **Ran out of asks** → the address chase is closed with a terminal event.

**Loose (default, Matt 2026-09-16: "fire where it can").** `nightlyAudit.loose`:
a held draft the money guard passed, that the model didn't flag for a person,
held only because its intent is a person's call / off the list / the band's
arithmetic didn't open, is **sent** (scheduled at the next open minute) rather
than clocked — it is a holding reply that commits to nothing. What the audit
itself starts (a redraft, a nudge) is released the same way
(`releaseForAudit` in reply-agent.js, via `deps.releaseHeld`). A stalled
counter with no numbers to re-run on gets a `counter_nudge` (asks for room,
names no number of ours; not on the playbook grid — the audit releases it). A
realm-yes queues the send whatever the underwrite switch says. The gates,
`needsHuman`, a person holding the thread, and drafts older than three days
are never released. `loose: false` restores clocks-only.

**Rules it never breaks.** Nothing texts at night — every remedy goes through
`startReply`/`startProactive` → gates → the dial → the 30-second scheduler at
the next open minute. Every text-ending remedy is claimed first (`audit_action`
with a key on the thing it answers) so a re-run or the morning sweep starts
nothing twice. A person who replied last owns the thread; unsubscribed,
opted-out and bot-off contacts are never in the list. With the bot switched
off it reports and touches nothing. `dryRun` analyses and writes nothing.

**Where to look.** Automation → On & off → "What automation did last night"
(checked / answered / queued / on a clock / need you, with Run now), and
`GET /api/dashboard/audit` (`last`, `run`, `tries`, `failed`); `POST
/api/dashboard/audit/run { dryRun }` runs it by hand. Cursor `conversationAudit`.

**New or carried (2026-12-10).** Each finding carries `firstSeenAt`
(`markCarried`, `shared/conversation-audit.js`): a finding about the same
contact or offer and the same anchor as one an earlier run reported keeps
that one's date, so a text that turned from unanswered into a held draft
overnight still reads as carried. The dates live on the cursor as `seen`
({ contact:anchor → firstSeenAt }), written only when a run finishes: a
failed run, a run with GHL unread, or the 150 cut on `last.findings` doesn't
reset them. `counts.carried` is how many of the "need you" were on an
earlier run. The card says "N need you (M from earlier runs)", lists the new
ones first, and dates the rest "on the list since Dec 4" (the time, when it
was a run earlier the same day). The N is every finding that's yours, not
Today's rows (those drop anything over 3 days or already answered). Report
only: nothing the audit does changes (audit L4: 66 of 124 findings were a
week old or more and read as new).

**Only what still needs you (2026-09-30).** Matt: "if they say 'no' nothing
else we need to do… I just want the high leverage important stuff."
- A plain no to our check-in — "No / Sorry", "Nope", "Not right now",
  "Nothing yet, thanks", "Not a project" (`isPlainNo`: short, no question, no
  number, nothing after a "but") — is dropped like a closer: no redraft, no
  row. Unless our offer is out or a deal is live: then the no may be their
  pass, and the reply agent answers and records it.
- Today re-reads last night's rows when it loads (`stillOwed`): a "texts we
  never answered" row leaves once a reply was sent or queued after their
  text, whoever wrote it; and no row that would text someone who
  unsubscribed (an `unsubscribed` event) is shown — audit rows, held drafts,
  scheduled drafts or promises. The counts drop with them.
- Goodbyes are closers however they're spelled ("Sounds good! Thank you for
  reaching out, have a good weekend!", "Sounds great man! I will do that",
  "Please do!", "🙏🏻" with a skin tone), up to 80 characters.
- The audit reads every text they sent since our last one
  (`getUnansweredInbound`), not just the newest: only when all of them are
  goodbyes, reactions or plain nos is the thread left alone — "We just have
  the one in south park…" then "Otherwise. Not really" is a lead.
- A row about their text shows it ("“7022 in Kenmore is the only thing
  close.” — the bot stood down: bot is off for this contact (tag: stop
  bot)"), and a stood-down reply says why before "a reply was started".

### The daytime pass (2026-09-17)

**Why.** The audit's fixes ran once, at 7pm. A thread that stalled at 9am sat
for ten hours, and the morning's counters, realm-yeses and unanswered texts
were exactly the rows on Today.

**What it is.** `driver.daytime` (off by default; the dial turns it on at
Normal): `{ enabled, startHour: 9, endHour: 18, everyHours: 2,
releaseMinAgeMin: 120, heldSweep: false }`, hours in Pacific. It is a second
**mode** of the audit's own runner, not a sibling: `runConversationAudit({ mode:
"day" })`, the same findings, the same claim keys (`auditDedupeKey`), the same
remedies, so day and night can never start the same thing twice.
`maybeRunDaytimeDriver` hangs off the 15-minute tick after the nightly audit's
gate, with the same gating (cursor written before the run, a stale run retried
after 30 minutes, tries capped at passes-per-day + 2) on **its own cursor,
`daytimeDriver`**. The night's `last` is never touched, so Today's "From last
night" keeps meaning last night. Weekends are skipped unless
`autoSend.weekends` is `all`: everything it starts is machine-started.

**What is narrower by day.**

- A held reply is released only when it is at least `releaseMinAgeMin` old
  **and** its intent is not a person's call (`NEVER_AUTO`). At 7pm you have had
  the day to look; at 11am a counter held at 10:50 is a decision you may be
  about to make. The night's "loose" rule is unchanged.
- The follow-up sweep is not started (it keeps its own hour and its own 20-hour
  cursor).
- The held underwrites are left for the night unless `heldSweep` is on: two
  GHL reads per held house, five times a day, is about 500 reads. The promise
  driver's `onHeld` hook covers the urgent ones.
- Anything it **starts** (a re-quote, a counter nudge, an offer nudge) asks the
  brake first (`threadHealth`); a stopped row says why. A redraft is an answer
  to something they said, not a push, and is not braked.
- A released reply says "released by the daytime pass".

Today shows its last run above the queue ("Daytime pass last ran 1:05 PM: 2
started, 1 left alone by the brake"). Automation → On & off lists it.

### The investor band (2026-09-17, Matt's decision)

**Why.** A buyer pushing back on price ("it's a deal for me around 400k") always
waited for a person. Matt chose a guarded band for it, modelled on the agent's
counter band, in the task that built it. It is the one addition to
`GUARDED_AUTO` (`investor: price_pushback`, guard family "band").
`NEVER_AUTO.investor` is unchanged, and a price pushback is still never a box
on the auto-send grid.

**The switch.** `parties.investor.priceBand = { enabled: false, dailyCap: 1,
minFee: 10000, maxDropPct: 5 }`. Off by default; **Full** on the dial and no
lower; a card on Automation → Bot replies → What it may send ("Buyers who push back on price").
The normaliser holds `minFee` at 5,000 or more, `maxDropPct` between 1 and 15,
and never lets an agent playbook carry the switch on.

**The guard.** `evaluateInvestorBand` in shared/auto-accept.js, pure, every
check recorded pass or fail on the draft:

| Check | Means |
|---|---|
| `their_own_words` | the exact figure is in the message they sent |
| `one_deal` | one live deal of theirs, or the address is named |
| `deal_live` | under contract, not spoken for by another buyer |
| `below_asking` | under the price they were quoted (the dataroom's headline when there is one) |
| `above_floor` | at or over contract price + `minFee` |
| `within_drop` | no more than `maxDropPct` off asking. A second, independent rail: the floor is only as right as the contract price typed on the deal |
| `sure` | confidence high, and the model didn't flag it for a person |
| `once_per_deal` | `deal.investorBand` is unset. One concession per deal, ever, to anyone |
| `under_daily_cap` | investor releases today, counted from the store, separately from the agent band's |

There is no counter-back: it never says a number they did not say.

**Neither band borrows from the other.** `releaseUnderGuard` releases an
investor's pushback only on an `investor_band` verdict under `priceBand.enabled`,
and an agent's counter never on the investor's. `base.code === "never_auto"`
still bears the whole argument: a draft the money guard flagged, or one that
arrived while a person had the thread, is never released.

**What a release does.**

1. The reply is fixed words: "415k works on 138th. Want to walk it this week,
   or should I send the paperwork over?" It names their number and nothing
   else. Our contract price and fee stay forbidden; the gate that flags them is
   untouched.
2. The reply agent injects `agree_investor_price`, an action no rule can carry
   (absent from `INTERNAL_ACTIONS_FOR`, like the dataroom invite). It runs
   `agreeInvestorPrice` (ghl-broker/investor-price.js), which **re-checks** the
   floor and once-per-deal before writing `deal.investors[i].agreedPrice` and
   `deal.investorBand`. The deal's own contract price and fee are never touched.
   If the write fails the text is held: "works for us" has to be true.
3. From then on that buyer's context quotes the agreed price, marked "agreed
   with them; hold it, do not reopen it". Every other buyer still sees asking.
   Two more figures become forbidden for that buyer: the fee they are actually
   paying, and how far we came down.
4. Today gets a **Your call** row: "the machine agreed $415,000 with Alex · the
   dataroom still says $425,000 · they are not marked committed". A note lands
   on the contact. Marking them committed is still a person's press, and when
   it happens the assignment drafts at the agreed price.

**The risk to know about.** The floor is contract price + minimum fee, and the
contract price is one typed field on the deal. `within_drop`, the daily cap of
1 and once-per-deal are the backstops if it is wrong.

### The hot push — an agreed price, pushed to paper (2026-09-17)

**Why.** "Hot" was the end of the machine's road: a price was agreed (a realm
yes, the counter band, a warm signal) and nothing chased the paper. The goal
from there is the listing agent writing it up on NWMLS forms for us to sign.

**What it is.** A sixth follow-up ladder, `hot_push` (agent; `[1, 3, 6, 10]`
days, stops when it runs out; **off by default**, on with the other ladders at
Normal; on the auto-send grid as "pushed an agreed price toward paper", so a
second tick is needed before it sends itself). `hotCandidates` in
follow-up-sweep.js: open offers where `isHot` and there is no deal.

- **It re-anchors on their reply.** The ladder counts from the later of when it
  went hot and when they last wrote, and the subject id carries the anchor day
  (`<offerId>@<yyyy-mm-dd>`), so a restarted ladder gets fresh claims. Rungs
  sent before the anchor belong to the old one. So `stopOnAnyInbound` does not
  apply to it: a reply is the agent working it.
- **Its own rails.** A fixed 20-hour floor between texts (`HOT_MIN_HOURS`, a
  constant) instead of the shared 40; the weekly cap does not hold up an agreed
  price. With the ladder on, the offer ladder skips hot offers: one house, one
  ladder.
- **It asks the brake first** (`threadHealth`). Two pushes with nothing back,
  an annoyed agent, a thread you stopped or picked up: it stands down, and
  Today gets a **Stuck** row, "price agreed, 2 pushes and nothing back", whose
  next move is a call (`hot_stalled`).
- **The ask.** Rung 1: can you write it up on NWMLS forms at the agreed number
  and send it for us to sign. 2: what do you need from us to get it written.
  3: is the seller still good at that number. 4: a quick call today. The agreed
  number (the offer's own) may be said; nothing new may.
- **Never our paper.** A `hot_push` draft that says PSA, purchase and sale, or
  contract is held by `evaluateReplyGates`. Offering our own paperwork is a
  different move, and a person's.

The auto-send list's length bound went from 20 to 40: with this ladder the
agent side has 21 eligible intents, and the last one was being dropped on
save. Every entry is still filtered against `autoEligible`.

### Approved numbers only go to a write-up (2026-10-15)

From the funnel review: "since we're aligned at 752,500, can you write it up on
NWMLS forms?", then "can't get there" the next day. The machine now asks an
agent to write it up, use NWMLS forms or represent us only at a number Matt
stands behind (`numberApproved` in `shared/offer-status.js`). No switch: this
only tightens.

- **Approved** means one of: an offer built by hand that no machine has moved;
  `offer.approved = {amount, at, by}` at today's number, written by Send
  (`by: "send"`), publishing a held run (`publish`), a hand revision in the
  editor or the held-paper banner's re-quote (`revise`; revisions now carry
  `by`), pinning a row (`pin`), or **Approve** on Today (`today`,
  `POST /api/offers/:id/approve {amount?}`); or a run published or pinned after
  the machine last moved the number. A re-quote on their figures
  (`by: "requote"`) and the counter band running by itself
  (`by: "counter_band"`) are not approval, and a new number voids an old one.
- **What it holds.** The hot push (`asksForWriteUp` = `pushesToPaper` and
  approved) — its `ready` and `hotCandidates`; the offer ladder still leaves an
  agreed price alone, so nothing texts until Matt approves. The offer book says
  "AGREED … but the number is NOT APPROVED on our side yet — don't ask them to
  write it up … say you'll confirm the number on our side today". A gate
  (`writeUpOk` in `evaluateReplyGates`) holds any agent draft that asks for a
  write-up ("NWMLS", "write it up", or "represent us" beside an offer or a
  price) on a house whose number isn't approved — except the "we're not
  agents" answer when they handed the write-up back to us. The machine's own
  letter text and email drop the NWMLS ask; so does the "taking it to the
  seller" reply; the confident float doesn't promise the write-up.
  `pushesToPaper` itself is unchanged: the focus house, the call list and the
  offer ladder still read it as "a price is agreed".
- **Today.** An agreed price (`priceAgreed`) at an unapproved number is an
  **approve_number** row, "they agreed at $410,000 — approve it before we ask
  for the write-up", with **Approve 410K** and Open.
- **Check it.** `GET /api/offers/:id` shows `approved`; Today shows the row;
  the hot push's skip reason is "the agreed number isn't approved yet".

### Timers on Today's rows (2026-09-17)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

`driver.timers` (off by default; Normal on the dial): `{ enabled,
floatAfterHours: 4, goneQuietDays: 14 }`. `timerMoves` in shared/pipeline.js is
the one table: the Today row reads it for its "Next:" line (and moves to "The
machine is on it"), and `ghl-broker/today-timers.js` carries it out at the end
of every **daytime pass**, so the timers do nothing while `driver.daytime` is
off (the switchboard says so).

| Row | What the machine does | Guard |
|---|---|---|
| Priced, not floated | floats it `floatAfterHours` after it was priced, through `deps.floatOffer` (their read first, "our offer already went out" still stops it) | asks the brake; never when the float was skipped, because that row is Stuck with why |
| Gone quiet | marks it no response through `deps.setOfferStatus`, the door the board's button uses (tags, mirror, promise settle all fire) | not braked: it ends a thread, it doesn't push one |
| Underwrites that failed | one retry, only when the error reads as the network's or the model's (a timeout, a 5xx, a rate limit, an AI scan cut short), never "no address" | the underwriter's daily cap; a dry run unless it is live |

Each is claimed first (`audit:timer_float:<offerId>`, `audit:timer_quiet:
<offerId>`, `audit:timer_uw_retry:<jobId>`), once ever. The file reads no
environment switch; a test asserts it.

**Left out on purpose.** "Followed up, no reply": the follow-up sweep already
marks no response when the ladder runs out, unless the ladder is set to
"stop", and that is a setting, not an oversight. "Blasted, nobody opened it":
those rungs are the follow-up sweep's, which refuses a second run inside 20
hours, so a timer would do nothing. "Stage is behind": check the deal's commit
path first; the row looks like a bug there rather than a job for a timer.
Closings, hand-offs, deals with nobody on them and failed bands stay yours.

### Promises — what the machine would do about each one (2026-09-17)

**Why.** Today carried ten "we owe them a number / an answer" rows and every
one offered a single button, Dismiss. Some were never owed (our text ended by
asking THEM something), one had a priced offer nobody had floated, several had
an underwrite held on thin comps that the agent's own numbers would clear.

**What it is.** `shared/promise-resolver.js`, pure. `openPromises(events)` is
the one derivation of "what is open for this contact"; `resolvePromise` picks
one move, in this order:

| Move | When | The Today row offers |
|---|---|---|
| `not_owed` | an owed ANSWER we have since given (a sent reply to something they wrote, not small talk, not another "I'll get back to you"); or our text ended with a real question to them ("sound good?" does not count) | no row |
| `send_number` | a priced open offer on that house, nothing sent or floated since the promise | Float our read / Float the number |
| `wait` | an underwrite for them is queued or running, or the triage says we already asked | nothing but Dismiss |
| `rerun` | held, and they have given the numbers that clear it (`triageHeldUnderwrite`) | Re-run on their numbers / Open and fix |
| `ask_numbers` | held on a value or work hold, never asked | Open and fix |
| `start_underwrite` | a promised number, a full address, and nothing ever ran | nothing yet |
| `yours` | anything else, with the reason | Open and fix when there is a draft |

A promised number is only ever kept by a number: "ok thanks" and "sounds good"
back never closes it.

**What changed in behaviour.** The promise sweep settles a `not_owed` promise
(`promise_kept`, `by: "not_owed"`) before it writes `promise_owed` or texts
`promise_due`, so nobody we asked a question gets "we owe you", and a row
already on Today for one clears by itself on the next tick. It only removes a
send, so it has no switch. Nothing else acts yet: the moves are shown, and a
person presses the button, unless the driver below is on.

**The send records the ending.** `promise_made` keeps only the first 200
characters of what we said, so a long text's ending is unknown. `sendReplyDraft`
now writes `data.asksThem` from the whole body; for older events a text that
fills the 200 characters is never read as ending in a question.

**The driver (`conversationAi.driver.promises`, off by default; the dial turns
it on at Normal).** `ghl-broker/promise-driver.js` presses the row's button
itself. It runs first on the promise sweep's tick (same working hours, same
in-flight guard), and straight away for one contact when an underwrite holds
(`deps.onHeld` from `finishHeld`):

- `send_number` → `deps.floatOffer`, which is `floatNumber` in routes/offers.js:
  the same step a finished underwrite takes, so "our offer there has already
  gone out" still stops it, and their read is still asked for before our price.
- `start_underwrite` → `deps.startUnderwrite`: the daily cap, queued if capped,
  a dry run unless `AUTO_UNDERWRITE_ENABLED`. Only with a full address on the
  promise; an address is never read out of a text here.
- `ask_numbers` / `rerun` → `carryOutHeldVerdict` (held-underwrites.js), the
  nightly held sweep's own carrier and its own claim key, so day and night can
  never both ask, or both re-run on the same numbers. The two GHL reads the
  triage needs (the contact, their opportunities) are made here, only when a
  hold is in the way.

A promise younger than 30 minutes is left alone (the reply agent may be
starting the underwrite itself), and nobody who unsubscribed is driven. Every
float and start is claimed first (`audit_action`, `audit:promise_<move>:
<contactId>:<since>`). When the driver has moved, the promise sweep still
writes `promise_owed` (Today shows the row as waiting) but does **not** send
the "still working on it" text: one voice at a time. Everything the driver
starts is a draft in the ordinary lane; the gates, the auto-send list, the
caps and `CARD_SENDS_ENABLED` decide whether it leaves.

Adding the switch means a location that was at Normal or Full reads **Custom**
on the dial until the mode is pressed again (`detectAutonomy` matches the plan
exactly). That is the rollout: nothing new runs until Matt re-presses.

Re-pressing holds nothing (2026-09-18). The dial holds every reply that is
counting down only when the move takes something away: a switch going off, an
intent leaving an auto-send list, stricter send rules (`autonomyTurnsDown`,
shared/autonomy.js). It used to treat any move from Custom as down, so pressing
Full again to pick up new switches pulled back every reply about to send.
A half-on ladder set going fully on is not down either: that was prod's exact
shape on 2026-09-18 (every ladder on but the new hot push), the first version
of the rule read it as down, and ten nudges were pulled back. The undo is
`POST /api/offers/automations/autonomy/release-held { dryRun }`: every draft the
dial held in the last day that had passed the gates, and that the dial as it
stands would still send, goes back to scheduled (`dialHeldReleasable`), nudges
spread across the day as the sweep spreads them. A dry run unless `dryRun:
false`.

**The machine's own texts stop at 5pm (2026-10-05).** Matt saw check-ins
landing at 7 and 8pm: "not send outreach texts after 5pm… feel like it hurts
our chances". `autoSend.machineUntil` (default "17:00") shuts the window for
anything the machine starts on its own (`MACHINE_STARTED_KINDS`, blasts,
written offers, the walkthrough ask). `machineHours(autoSend)` in
conversation-scheduler.js is the page's window shut at that time. Replies to
their texts keep the whole window (8am–9pm live). It applies in three places:
every scheduling path for those texts uses it; `spreadAcrossDay` now keeps a
spread inside the day's window (a noon sweep fills the afternoon instead of
rolling a third onto 8:00 tomorrow); and the 30s ticker moves a machine text
that comes due outside its hours to the next opening (`afterHours`) rather
than sending it. Automation → Bot replies → What it may send → "Automatic texts
stop at". A pile of machine texts due in the same tick (a rolled spread, a
backlog after a restart) goes `MACHINE_BURST` (5) at a time; the rest are
spread across the hours left (`respread`).

**A hold the reader got wrong undoes itself (2026-10-05).** First texts saying
"your listing at 1301 225th Pl SE" were held as naming $1,301,000 until
`SHORT_STREET` fixed the reader that morning, but a held draft is never read
again and the 7pm audit never releases a gate's hold, so the ones held before
the fix sat under Decide. Every tick (`misread-holds.js`, area
`misread-holds`) reads again each held text the machine started whose only
flags are "names $X, which is not in the offer/deal book". When the gate's own
readers (`moneyIn`, `shorthandPrices`) no longer see any $X in it, it is under
72h old, the model didn't ask for a person, and `decideAutoSend` as the
switches stand would send it, it goes back to scheduled, spread across the
day. One open draft per contact: a newer one wins. The send-time checks still
apply. A reply to their text, or a hold for anything else, stays yours.

**Dismiss asks why.** One tap: Handled it by phone / We didn't owe anything /
They went quiet / Not a deal / Something else (`PROMISE_DISMISS_REASONS`); a
second press on the button skips it. The reason rides on the `promise_kept`
event with what we had said, and the nightly coach reads it as
`promiseDismissals`. "We didn't owe anything" more than once is a `code_gap`:
`detectPromise` is misreading something.

**Two other rows now say why and offer the fix.** "Priced, not floated" shows
why the float didn't go (`offer.proactive.skipped = { kind, reason, at }`,
written by `onOfferCreated`, cleared when a float does go). "Underwrites that
failed" offered Retry and Open what loaded; that strip and its Retry went on
2026-12-16. A failed run is an event on the contact's timeline and a Slack
line (`underwrite_failed`), and a draft it saved is on Offers like any other.

**Today's read is local.** `heldTriageForPromises` (promise-sweep.js) runs the
held triage from the contact's timeline and drafts only. GHL is not asked, so
the tag and stage checks are skipped on the row; the nightly sweep makes them
before anything is actually done.

#### The bot stops promising what it doesn't have (2026-11-09)

**Why.** The 11-09 audit. After the 10/22 prompt fix the stall texts went
from 4.6 to 7.3 a day ("I'll run the numbers and get back to you soon",
"should have something for you today"). About half got no number in 72 hours
and were then passed on the clock: 139 threads with a promised number that
never came, 42 of them after the fix. Since 10/23 the bot promised 27 calls
and 1 connected. It also checked with partners, teams and underwriters we
don't have, said "we connected" when no call had happened, and said it had
emailed the offer when nothing went.

**The checks** (`shared/reply-claims.js`, pure, read in `evaluateReplyGates`).
Each one only adds a hold:

| Check | Flags a reply when | Then |
|---|---|---|
| A number or a time on an unpriced house (agents) | the house has no number on its row, nothing of ours went out on it (no send, no float that left, no live engine number), and it's priced by hand (draft, skeleton or engine mode, or a draft-only, skeleton or engine-held draft); and the reply promises our number (`detectPromise` "number"), the written offer by a time, or puts a time word within 8 words of a promise verb and our number or offer | rewritten once, told the rule; still there, held |
| A second call (agents) | a call we promised in the last 14 days (`promise_made` or `promise_owed` with what "call", or a text of ours that promised a call beside a number) with no connected call, no dismissal and no booking for a time still ahead since, and the reply promises another ("let me give you a quick call", "I'll be calling you shortly"). A reply confirming the slot they picked is the call being booked and passes | held for you, never rewritten: "we already promised them a call that didn't happen" |
| Someone working on it that nobody is (agents) | priced house or not: "I'm working through them on my side", "still working on it", "running numbers on both today", "we're going over the counter now", "I'm pricing it myself", anything "on my side / our end" beside working, running, checking or confirming (the 2026-12-10 audit BOT-3; the replay round 2, st04, about a seller's counter nobody had answered). "Running it by" someone is the check above's, and "I have his counter" passes | rewritten once, told to say we have it and ask what moves it; still there, held |
| Someone who doesn't exist (agents and investors) | first person only: my or our partner, a team with my, our or the in front of it, an underwriting team, our underwriter, "our underwriting came back", "confirm internally". Their partner, the seller's partner, and a thank-you to them and their team pass | rewritten once; still there, held |
| A call that didn't happen (agents and investors) | "we connected", "I spoke with", "spoke to the owner", "like we talked", "per our call" with no connected call in 14 days; "I called", "sorry I missed you" with no call either way in 14 days. "As we discussed" and "per our conversation" pass: a text thread is a discussion too. Their talk ("when you spoke to the seller") passes | rewritten once; still there, held |
| An email that never went (everyone) | the emailed words (`CLAIMS_EMAIL_RX`: "just emailed it", "check your inbox") when no email went in this run. It used to run only when the reply had automatic actions, and most plans have none | held; checked after the actions run (step 5), whether or not any ran |
| An offer that never went (agents) | "sent our offer over", "just sent the LOI", when the written offer never went on that house and no `send_offer` went in this run | held, same place |

Your canned replies (the desk-first answer to a showing, the number-first
reply) are exempt. The text after a call counts that call. The facts come
from the offers and timeline the prompt already loads (`claimFacts`, on
`context.claims`); a caller with none flags nothing new.

**The words.** (Since 2026-12-10 the line reads "NO NUMBER YET (priced by
hand)" and never says anyone is working on it; see "What reaches the model"
below.) The book's MATT IS PRICING line: "you are looking at it
yourself. Never give a figure, a range, a time or a day for it, and never
say you'll get back to them. If the seller's number is unknown, ask it once;
otherwise ask about their timing." The held and still-being-underwritten
lines carry the same no-time rule, and the held line says "a second look on
our side" (no team). `PROMISE_RULE` no longer says "say when": a time only
for something the app does on its own, never a time or a day for a number we
don't have. The promise_due text no longer says "you'll have them shortly",
and the in-progress line says "you're working on it, never a figure or a
time for it".

**Reading promises.** `detectPromise` reads the stall as a number: "have
something / it / an answer / a number for you" with today, tonight, soon,
shortly, tomorrow, this week, before a weekday or by a time; "give me today"
or "until Thursday"; "still working through the numbers"; "get back to you
today / soon / this week". A partner's question, or something we said we'd
confirm or check, stays an answer. `CALL_PROMISE` also reads "will call
back" (the GHL missed-call text-back) and "I'll be calling you".

**What changes for you.** More replies on houses you haven't priced wait for
you; the morning post lists the ones about to pass (below). A reply that
promises a call after one you never made waits with that reason. The checks
send nothing and there is no switch. One thing does go out that didn't: a
stall that leaves (a priced house, or one you send) is now a promised number,
so the promise sweep's follow-through text and Today's owed row pick it up
like any other promise, under the follow-up switches you already have.

**Check:** a reply "I'll get back to you today with a number" on a
draft-only house shows `redraftedFor` on the row, or holds with "the draft
promises a number, or a time for one…".

### A promised number stays owed until it's delivered (2026-10-14)

**Why.** Reading 2,014 threads turned up at least 15 where we told an agent
"I'll get back to you today with a number" (or the LOI) and nothing
followed. The promise row above drops off Today after 72 hours. Several of
the houses were then closed out by the nightly held-underwrite sweep, stale
or no answer, with nothing sent. The agent was never told. These were the
agents who answer us.

**The row.** `shared/promise-owed.js` `owedPromises`, pure. A `promise_made`
of a **number** or **the written offer** that is 24h old (`OWED_AFTER_HOURS`)
becomes a "Needs you" row, kind `number_owed`: "Owed: a number to Pat on
12 Elm St". The detail says when we promised ("promised Oct 7, again Oct 9")
and what we said. It doesn't expire at 72h; it reads back 60 days
(`OWED_WINDOW_DAYS`). While the 72-hour `promise_owed` row is up for that
person, that row speaks for them. The buttons are the resolver's (float,
open and send, re-run) plus Dismiss-with-why.

It clears when:
- a text of ours on that house names a price (≥ $50k; "449kish" counts) or
  passes (`keepsOurWord`);
- a float or `kind_pass` goes out, or the written offer goes out;
- they passed, the house is gone, it's a deal, or a person marked it we passed;
- there's a `promise_kept` after it: the sweep, a status you set, or Dismiss.

A house the held sweep closed out by itself does **not** clear it. The agent
hasn't heard yet. Not owed at all: an "answer" promise (the 72h row's
business), a number promise that ended on a question to them, and a
conditional one ("…circle back if it pencils out", "see if we can",
`isConditionalPromise`).

**The send writes the keep.** `sendReplyDraft` records `promise_kept`
(`by: our_number | our_pass | realm_check | take_check | kind_pass`) for any
agent text that delivers. A text that promises again keeps nothing ("Got it,
480k, let me run that…" is their number said back).

**Your own texts count.** The composer and texts typed in GHL go through
`notePromiseInHandText` (promise-sweep.js, via the offers router's
`onHandText`). A promise opens a `promise_made` with `by: "you"`, and a price
or pass keeps one. Only what kind of promise it was is stored, never the
words. The sweep, the driver and the 72h row ignore `by: "you"`, so no "still
working on it" text ever goes out in your name. Only the owed row carries it.

**Detection widened.** `detectPromise` now reads "I'll come back to you today
with a number", "will have a number for you this afternoon", "let me run it
and get back to you", "…with where we'd land", and "run both of these by
underwriting" as a number. When a partner is named, it stays an answer, for
the answer box. "Can you send it over?" and "so I can get it in front of
underwriting" are no longer read as promising the paper.

**Retiring a house we owed tells them.** See the held-underwrite triage,
"promised" below.

**Replay (2026-10-14, 968 saved threads).** 115 threads have a firm promise
of a number or the offer from us. In 55 of them, at least one promise saw no
price, offer or pass from us within 48h. Of those, 44 were in the last 60
days and 28 never got one at all. On deploy, expect up to about that many
`number_owed` rows. Only promises recorded since `promise_made` existed
(bot sends from 2026-09-14) show, and your own typed promises only from now
on.

#### The stall is owed too, and the morning post says what passes today (2026-11-09)

**Why.** 43 houses were passed on the 72-hour clock unpriced since 10/25, and
18 of them had stall texts in the week before. Nothing read the stall as a
promise, and nothing told you which houses were about to go.

**The stall is a promised number.** `detectPromise` now reads "should have
something for you today", "give me until Thursday" and "still working
through the numbers" as a number (see the checks above), so a stall that
goes out opens `promise_made {what: "number"}` and becomes a `number_owed`
row after 24h like any other. The GHL missed-call text-back ("will call
back…") now opens `promise_made {what: "call"}`: a "We said we'd call" row
after a day, kept by a connected or tried call. Expect more of both after
deploy. Changing the text-back itself is a GHL setting, yours.

**The morning line.** #daily's morning post adds "Passes today unless you
price it (three working days, no grade-A or -B engine number): N — 14 Quarry
Rd, 5 Thistle Ln (engine $151,000, grade C), …": the Needs Matt price cards
whose three working days (2026-11-10: weekdays, not the off days) run out in
the next 24 hours (or are already due and go on the next tick), soonest
first, up to five streets. A house the engine priced at grade A or B is never
in it: the clock doesn't pass those (2026-11-10), and each house is re-read
for its engine number before it's listed. A grade-C house is listed with the
engine's number and grade. It reads the needsMatt
cursor (`passesToday` in shared/slack-notify.js, `passesTodayFor` in
ghl-broker/slack-notify.js).
Streets only, never a name. No line when nothing passes, and none while the
Needs Matt runner is off (`ghlStages.mode` off, or no Needs Matt stage on its
last run): its cursor stays behind, and nothing would pass. Each house is
re-read the way the runner re-reads it before a pass, so one you priced or
floated since its last read isn't listed. It rides on the daily stream, so
there is no new switch.

#### The promise clock, and the number they asked for (2026-11-23)

**Why.** The 2026-11-23 audit: bot texts that promised a number went unkept
108 times in October (56 kept) and 34 in November (16 kept). Some of the
words were never read as a promise at all, a second stall pushed Needs Matt
back a day, and an agent who asked what we'd pay and got a question back was
owed nothing on the record.

- **More words read as our number** (`detectPromise`): "let me run the
  numbers on it", "I'll run numbers this afternoon", "running numbers now",
  "I'll get you / send you a number today", "I'll let you know where we
  land". First person only. "Circle back today", "let you know today", "be in
  touch shortly" read as an answer with a time.
- **A named time is the deadline** (`promiseDeadline`, shared/follow-up.js):
  "today", "this afternoon", end of day: 5pm Pacific; "tonight" 8pm;
  "tomorrow" or a weekday: 5pm that day; "by noon", "by 3pm": that hour. Said
  after it passed, two hours on. `owedPromises` is due at the sooner of that
  and a day after the first promise (`dueAt` on the `number_owed` row), and
  the Needs Matt price card lands then. A second "still working on it" never
  moves it. The 72-hour `promise_owed` row lands at the sooner of its day's
  wait and the named time.
- **Their ask is owed too.** A reply of ours to a text that asks our number
  (`asksOurNumber`: "what would you offer", "what's your max") that gives no
  price and no pass writes `promise_made { what: "number", by: "their_ask" }`.
  It becomes a `number_owed` row and a Needs Matt price card a day on. Like
  your own promises (`by: "you"`), the sweep, the driver and the "still
  working on it" text leave it alone: the machine never sends a number for
  it. A held answer to such an ask lands as a price card ("They asked what
  we'd pay on <street>: price it or pass") after the day's wait.
- **No check-in while we owe it.** While a number or the written offer we
  promised (or they asked for) is open, the agent check-in and the cold
  ladder's rungs wait (`numberOwedHolds`, shared/agent-focus.js, asked at
  every door and by the check-in planner), the way they wait for a call we
  owe. A price, a pass, the offer, their pass or a dismissal ends it.
- Slack: the Needs Matt cards ping `#needs-matt` as before; nothing new to
  switch on.

### A call, a time to walk it, the earnest money: promises we keep (2026-10-15)

**Why.** The funnel review: in 37 of the 58 negotiations we dropped, we'd
promised something nobody delivered, and the bot's defaults kept inventing
people to check with ("my underwriting team", "my partner … back to you this
afternoon").

**Three more kinds of promise** (`detectPromise`, shared/follow-up.js):
`call` ("I'll give you a call tomorrow", "let me call you back"), `tour`
("I'll get you a time to walk it", "let me set up a walkthrough") and `emd`
("we'll get the earnest money over to title"). A conditional one ("…give you a
call if it makes sense") is not a promise. They're `PERSON_PROMISES`: only a
person keeps them, so the promise sweep never sends its "still working on it"
text for one and the driver never acts on one. `sendReplyDraft` and your own
typed texts (`notePromiseInHandText`) record them as `promise_made` with
`what: call | tour | emd`.

**Owed rows** (`owedPersonPromises`, shared/promise-owed.js), a day after the
promise, for 60 days:
- `call`: a **call_owed** Call row ("Owed: a call to Pat on 12 Elm St"),
  score 110, so it leads Today's calls, and it's on Today even when
  `desk.dailyCalls` is 0. Kept by a connected call or one of ours that was
  tried (`call_attempt`, not their missed call to us).
- `tour`: an owed row "Owed: a time to walk it to …". Kept by a booking
  (`call_booked`) or a text of ours that names a time.
- `emd`: an owed row "Owed: the earnest money to …". Kept when the deal's
  "Earnest money to title" checklist item is ticked.
Dismiss closes any of them (`promise_kept` by `dismissed`). The machine's own
keeps (a price went out) don't: a price isn't a call.

**The default words** (no setting; the live config's saved instructions are
separate and get the same rewrite by hand). A new fixed `PROMISE_RULE` rides
on every agent draft: promise only what will actually happen, and say when
("I'll text you the number by 3"); never invent a team or a partner; anything
only Matt settles goes on a quick call, with needsHuman. FACTS, COMMITMENTS
and MATH (conversation-prompt.js), the starter rules, examples, PRICING,
REALM CHECK and mayCommit (shared/conversation-ai.js), AGENT_PAPER_RULE and
AGENT_GOAL_RULE, the come-down line in the offer book, and the number-first
reply ("…I'll text you where we'd be once they're done") all lost their
"underwriting team / my partner / back to you today". "I'll text you the
number" and "text you where we'd land" still read as a promised number.

**Check:** a sent "I'll give you a call tomorrow" puts `promise_made {what:
"call"}` on the timeline; a day on, Today's calls shows "Owed: a call to …"
until a call is logged or tried.

#### Booked calls, the check-in wait, the morning count and buyer calls (2026-11-09)

**Why.** The 11-09 audit: 221 threads with a call, visit or paper promise
nobody kept, and nothing read a booking's time. A call booked for 8am was
never made, and the next text from us asked the agent for fixers. Offer to
contract ran 11.3% with a call and 0.9% without.

- **A booked call nobody made** (`bookedCallsMissed`,
  shared/promise-owed.js): a `call_booked` whose `startTime` is more than 2
  hours past, with no call of ours tried and none that connected from 30
  minutes before it on. A later call still pays it; a newer booking is the
  call instead; 60 days on it's history. It is a `call_owed` row ("Owed: the
  call booked with Pat for Tue 8:00am on 12 Elm St", why "booked call
  missed"), score 110, urgent for GHL's Manual Actions like a promised call.
  One row per person: a promised call already up speaks for both. No
  Dismiss button of its own (there's no promise to settle); the row's
  ordinary dismiss hides it.
- **The check-ins wait for the call** (`callOwedWait`; `callOwedHolds` in
  shared/agent-focus.js): while we owe someone a call (booked and coming
  up, booked and missed, or promised and not tried) the agent check-in
  (`agent_pulse`, its listing pings included) and the cold ladder's
  `outreach_nudge` rungs wait `CALL_OWED_WAIT_DAYS` (3) from when the call
  was owed. A call of ours tried or connected since ends the wait. The
  planner says so ("we missed the call booked with them: the call goes
  first"), the morning sweep holds the rung unclaimed so it goes after the
  wait, and `startProactive` asks the same at every other door. The live
  offer's nudge, the push to paper, a counter's check-in and a first text
  never wait for it. The missed-call text-back is read as a promise by the
  promises branch, not this one.
- **The morning post** (`renderMorning`): "Calls we owe: N", the people with
  a `call_owed` row in Today's read, when there are any. Never a name.
- **Buyer calls** (`call_buyer_live_deal`, shared/call-list.js
  `buyersWaitingOnLiveDeals`): a buyer on a deal's list (not one who passed)
  on a deal under contract or with a buyer found, whose newest text on it
  names a price (a third to three times the deal's price), a walk-through, a
  partner or lender check, or "let you know", with nothing from us (a sent
  text, a hand reply, a call) for one working day. Keyed on the buyer, never
  the listing agent. The brief is the street, their number and its date
  ("40 Juniper Ct: their 285K (Oct 1), nothing back from us"), never their
  words. Score 98, urgent for GHL. **Off by default**:
  `saved.desk.buyerCalls` (normalised by `normalizeDesk`), Settings → Alerts →
  Today's calls in GoHighLevel → "Buyers on a live deal are calls too".

**Check:** a booking whose time passed with no call shows on
`GET /api/dashboard/pipeline` as a `call_owed` row with `why: "booked call
missed"`; `GET /api/outreach/pulse?agents=1` lists that agent as
`not_due`, "…: the call goes first", until the wait's date; the 7am #daily
post has the "Calls we owe" line.

### Answers the bot didn't have (2026-09-17)

**Why.** Three of Today's "we owe them an answer" rows were the bot saying "let
me check with my partner" about things only Matt knows: the inspection window,
how we handle referrals, when a full PSA goes out. The row offered Dismiss. The
agent never got the answer, and the next agent to ask got the same deflection.

**The row.** An owed answer the resolver can't close (`move: "yours"`, `kind:
"partner_answer"`) shows the question they asked — the inbound of the reply
that deflected, via `questionIn` (shared/follow-up.js) — with a box. `isDeflection`
is the same read as a predicate, for anything that wants to count them.

**What typing an answer does** (`ghl-broker/partner-answer.js`,
`POST /api/dashboard/answers`):

1. Drafts it to that agent in the bot's voice: the `partner_answer` outbound
   kind, whose prompt is "say exactly this, add nothing". The figures typed
   are the only ones it may say. It is **not** in `OUTBOUND_INTENTS`, so it is
   never on the auto-send grid, and it is in `RELEASE_QUIET`, so the nightly
   audit never releases it. The owner's words leave on the owner's Send.
2. Keeps it as a standing answer in `conversationAi.answers` (`{ id, party,
   question, answer, at, draftId }`, 40 kept, oldest dropped), unless "Save for
   next time" is unticked. The system prompt carries them as **ANSWERS THE
   OWNER HAS ALREADY GIVEN** — facts, answer it yourself, don't say you'll check
   with a partner — filtered by party, the newest 20. An answer carrying a
   phone number, an email or a street address still goes to them but is never
   kept. The box offers Undo; Automation → Bot replies → How the bot writes has the full list
   ("Answers you've given") to edit, add to, or prune.
3. Settles the promise (`promise_kept`, `by: "answered"`) and writes
   `partner_answered`, so the row leaves Today. If the draft can't start
   (the bot is off), nothing is saved and the row stays.

**Money.** A dollar amount in a standing answer is not added to the money
guard's allowed amounts. The bot will draft it next time and the guard will
hold the draft for a person, every time. The box warns before Send. Day counts
and percentages pass.

**The coach** is shown the answers as current guidance so it doesn't propose
them again. It never writes one: its validator refuses fees, earnest money and
amounts, which is exactly what these answers contain.

### Today — only what needs you (2026-10-13)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

Matt: "get rid of the call section … Today should ONLY be for urgent, crucial
tasks only I should do." Today is one list, **Needs you** (`TODAY_SECTIONS`,
`urgentReasons` in shared/desk.js, applied before the fold so a person whose
strongest reason was a call still shows for the decision under it). On it:
a reply waiting on him (the bot couldn't place it or may not send it), a text
nobody answered, a number or answer we owe, a counter above our number (the
CallCard's Hold / Meet / Walk away), paper to sign, a hand-off, a buyer's
agreed price, a held deal blast, a closing that's due. Off it: the call list
(first replies, gaps, houses they brought, hot offers, missed calls), the
machine's own work, held underwrites and priced-not-sent offers (Offers →
Not sent yet), texts the machine started (check-ins, first texts, buyer pulses,
floats — the Conversation outbox), deal housekeeping not yet due. The call
list only ever fed this screen, so nothing about who gets texted changed. The
Settings section for the call list is gone. Live snapshot: 85 rows → 18.

**Today's calls (2026-10-15).** The funnel review: all 8 contracts from
outreach agents came after a phone call; agents who talked brought houses
54% of the time against 8%; and only 15% of the agents who answered us
ever talked. So the call list is back on Today as a second section, **Today's
calls**, under Needs you: the best `desk.dailyCalls` (default **10**, 0–30, 0 =
none) call list rows still in Call, best score first (`urgentReasons`). A
counter above ours and partner terms stay under Needs you as before. A missed
call only makes it with a live house on it. A person with a decision and a
call shows once, led by the call, with the decision under "Also on".
Scores now carry boosts (`CALL_BOOSTS`, shared/call-list.js), shown on the
call card as "Up the list: …": +15 an agent we've done business with or
who brought us a house (`agentSegment` partner/source), +10 one who talks
like an investor (`investor_minded` in the last 90 days), +10 a seller going
through a life event or an estate in their words (last 60 days), +10 a
counter within `counterHold.callWithinPct` of ours. Setting: `saved.desk.dailyCalls`
(PUT the settings doc; there's no Settings field). Check: `GET
/api/dashboard/pipeline` → `desk.sections` has `call`, and at most
`dailyCalls` rows have `section: "call"`. With calls going to GHL (below),
these go to GHL's Manual Actions instead and leave Today.

**GHL stage beside the name.** The work pane's name line (Today and the
Offers split, `GhlStagePill` in PaneParts.jsx) shows the agent's Acquisitions
card — "GHL: Tier 2", "GHL: Offer Out", "GHL: no card" — from
`GET /api/dashboard/ghl/card?contact_id=` (one GHL read, cached two minutes in
the page). Buyers don't get one.

### The Desk — one row per person, Call · Decide · Machine (2026-10-02)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

Matt's day ran across three places (Today, GHL's Tier 1 stage, the Offers
tab) and Today listed the same agent up to three times for one house. The
Desk is Today's "Desk" tab (it was "Needs you"): the same rows, folded.

- **Reasons fold into people.** Every row `buildPipeline` and last night's
  audit produce is a reason; `foldDesk` (`shared/desk.js`) folds the reasons
  about one contact into one row, led by the strongest (`KIND_STRENGTH`). Rows
  about a deal (`closing_*`, `deal_*`, `showing_*`, `stage_lag`,
  `blast_no_opens`) fold by deal, not under the listing agent. The others ride
  along as `also`, each with its own buttons in the pane's **Also on …**
  block. A reason that only repeats a stronger one (`quiet`: last night's
  "still owed a number" beside the promise row) isn't shown, but Dismiss
  takes it too, so it can't bring the person back on its own.
- **Sections** (`sectionFor`). **Call**: a counter (a draft whose band
  refused it), a wants-a-call / scheduling / walkthrough draft, `hot_stalled`,
  `deal_interest_stalled`, last night's `counter_stalled`, a buyer the bot
  stays out of on a live deal, and the call list's own rows. **Machine**: the
  pipeline's machine group (timers, driven promises, scheduled drafts),
  `gone_quiet`, `showing_soon`, `blast_no_opens`, `underwrite_failed`, a
  closing next week, the audit's `float_unanswered`/`offer_no_followup`, and a
  held underwrite last night's triage is asking about, re-running, dropping
  or retiring (`heldVerdicts`). Everything else is **Decide**.
- **Names.** `nameRows` fills a missing name off the contact record and GHL
  (`namesFor`, ≤25 lookups a load, cached) on every row, not only the audit's,
  and keeps the old "An agent…" title as `dismissedAs` so an earlier dismissal
  still holds.
- **The strip** (`deskKpis`): calls placed and talked today, written offers
  sent today against `lineTargets.offersPerDay` (+ floats), the Hot lane, and
  contracts this month against `lineTargets.dealsPerMonth`. Pacific days.
- **Wire.** `GET /api/dashboard/pipeline` adds `desk: { sections, rows,
  counts, kpis }` after dismissals; `actions` is unchanged for the board and
  for a console that predates the Desk (which then shows the old groups). A
  `?row=` link to any folded reason opens its person.

### The call list — who to call today, and why (2026-10-02)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

The phone is Matt's job; everything else is the machine's. `callList`
(`shared/call-list.js`) builds the Desk's Call rows from the book — before it,
a hot offer reached Today only after two failed pushes, and GHL's Tier 1 stage
was the call list he walked by hand. One reason per person, the strongest:

| kind | when | score |
|---|---|---|
| `call_missed` | they called in the last 3 days and nobody picked up (an inbound `call_attempt`) | 105 |
| `call_hot` | a current offer is Hot and not a deal — "get it written up" when the price is agreed (`pushesToPaper`), else "hear where the seller is" | 100 |
| `call_counter` | a countered offer whose `counter.amount` is above ours — ours, theirs, the gap, and the band draft's ceiling | 90 |
| `call_first_reply` | an outreach agent's first-ever reply that names a house (or is open to investors), within `firstReplyDays` | 70 |
| `call_quiet` | `ladder_exhausted` / `gone_quiet` on an agent who has replied before (engaged or partner) | 60 |
| `call_phone_only` | unsubscribed from texts with a house still open | 55 |
| `call_partner` | an agent we've done business with, quiet `relationshipDays` (at most `relationshipPerDay`) | 30 |

Rows the pipeline already put in Call (a wants-a-call draft, `hot_stalled`,
`deal_interest_stalled`, last night's counters) get a brief from `briefFor`.
Score drops a point a day as their last word ages (≤30) and 15 for each call
that didn't connect. Anyone whose recent texts read as annoyed (or opted out,
except `call_phone_only`) is never listed.

**Every Call row** carries `call: { why, goal, opener, houses, tries, … }`. The
opener is a template, never the model, and numbers are said the way Matt says
them — `kText`, never rounded up past what we sent ("197.5K", not "198K").
The pane shows it as the call card: **Call in GHL** (the dialer records it),
the number, and three chips for a call that didn't connect.

**What clears a row.** A connected call after the row's `since` (call-intake's
transcript, or one logged by hand). A `call_attempt` lowers it for the day;
`call_back` with a date hides it until then; after `triesBeforeMachine` calls
with no answer it goes to the machine ("back to texting") and the person's
other Call reasons become decisions. Rows past `callCap` wait behind "N more
to call". The five numbers behind it are `saved.desk`
(`normalizeDesk`); they have no boxes in Settings since the Desk went. Nothing on the list sends anything.

**Answering a counter from the Desk.** A `call_counter` row carries
`counter: { ours, theirs, gap, ceiling, overCeiling, basis, draftId }` (the
ceiling from the newest band draft on the offer, never off a lean row) and
four answers under the call card, each a person's tap — the band and
`NEVER_AUTO` are untouched:
- **Hold our number** — `GET /api/offers/:id/hold` reads the thread and
  returns `holdNumber` (`shared/current-offer.js`): the lowest number we've
  put to them on the house (the book as it last went out — a re-quote nobody
  sent yet doesn't count, `sentNumber` — a lower number we texted since —
  `ourComeDown` — or the last quote that named it), in words that name only
  that number. They land in the reply box (`COMPOSE_EVENT`); Send is yours.
- **Meet at $X** — between ours and theirs; a warning past the ceiling.
  `POST /:id/requote` (refuses an agreed price), then the usual Send window
  for the letter; the counter draft is dismissed once it's sent.
- **Call them** — the card's Call in GHL.
- **Walk away** — confirm, then the offer is `we_passed` (machine texts about
  it stop) and the counter draft is dismissed.

### Today's calls in GHL's Manual Actions (2026-10-15)

Matt dials from his computer in GHL's Manual Actions queue, not from Today.
Matt's decisions: calls live in GHL **only** (once a call is in GHL it leaves
Today), the day's list goes in at **8:30am Pacific** on workdays, and the
urgent ones go in as they turn up until **5pm**.

**What goes, and when** (`ghl-broker/ghl-calls.js`, the `ghl-calls` tick job;
which rows in `shared/desk.js` `ghlCallRows`):
- **8:30, the morning list:** Today's calls (the best `desk.dailyCalls`, not
  the ones behind "N more to call") plus every urgent one.
- **Every tick after it until 5pm, the urgent ones:** a call we promised
  (`call_owed`), an agent asking to talk (a held reply whose intent is
  `wants_call` / `scheduling` / `wants_walkthrough`), a counter above ours
  (`call_counter`), partner terms (`call_partner_terms`), a missed call on a
  live house (`call_missed`). Other call rows that show up after 8:30 stay
  on Today until the next morning's list.
- For each person (once per Pacific day): the app fills two contact fields,
  **App call why** (`contact.app_call_why`: what the call is about and what
  it's for, ≤300 characters — e.g. "Countered 315K on 12 Elm St against our
  300K — 5% apart, a call lands it. Land a number. …") and **App call say**
  (`contact.app_call_say`: the call card's opener), adds the contact to the
  workflow below, and leaves a **contact note** with the same words ("App
  call today / Why: … / Say: …"). GHL's newer **Manual call** step has no
  instructions box (2026-10-16), so the note — shown beside the call in
  Manual Actions — is where Matt reads them. The note is best-effort: one
  that doesn't save never takes the call back. Nothing is texted, ever.

**Today with it on** (`withoutQueuedCalls`): a call that's in GHL (queued
today, or since its reason began) leaves Today, and the counts follow. A
counter above ours and partner terms **stay** — their Hold / Meet / Walk
buttons are decisions — and say "In GHL Manual Actions". Today's calls,
empty, reads "Today's calls are in GHL's Manual Actions." A call GHL records
(call-intake reads it, as before) clears the row by itself.

**The ledger** (each person's timeline): `ghl_call_queued` is the day's claim,
written before anything goes to GHL (key `ghl_call:<contactId>:<day>`, so
two ticks or brokers never put someone in twice); `ghl_call_failed` when a
GHL write failed; `ghl_call_withdrawn` when a call was taken back out.
- **No phone in GHL:** never claimed; the row stays on Today.
- **A GHL write failed:** a durable error (area `ghl-calls`) and
  `ghl_call_failed`; the row stays on Today for the rest of the day.
- **Taken back:** a call still in GHL whose reason is gone from Today (not
  just pushed down the list) with no call since it went in is removed from
  the workflow. At most ten a run, and never off a read that came back empty.
- **Next workday:** a call still due goes back in once, with that day's
  words; the app takes the contact out of the workflow first, so GHL holds
  one action for them.

**The GHL workflow Matt builds once** (the GHL API can't create a Manual
Action; only a workflow step can):
1. Automation → Workflows → Create Workflow → Start from scratch. Name it
   **App: call today** (any name works).
2. No trigger: the app adds contacts itself. (If GHL won't publish without
   one, use Contact Tag Added → `app-call-today`; the app never sets it.)
3. Workflow **Settings** tab: **Allow re-entry ON** (the same person can
   come back on another day).
4. Add action → **Manual call**. Action name: anything (e.g. "App call").
   Under **Advanced settings**, assign it to Matt if there's a user field.
   There's no instructions box — the app's contact note carries the words.
5. **Save action**, flip **Draft → Publish**.
6. Copy the workflow's link from the browser (…/workflow/<id>) → the app's
   Settings → Alerts → **Today's calls in GoHighLevel** → paste it in "GoHighLevel workflow link",
   tick **Calls go to GHL Manual Actions**, Save.

The two contact fields (**App call why**, **App call say**) are made by the
app on its first run; nothing to set up for them.

No new Private Integration scopes: contact updates, custom fields and adding
to a workflow are what outreach already uses (`contacts.write`,
`locations/customFields.write`).

**The switch** (`saved.desk.ghlCalls`, normalised by `normalizeDesk`, so
Settings' whole-blob save keeps it): `{ enabled: false, workflowId: "",
hour: 8, minute: 30, until: "17:00", weekdaysOnly: true }`. **Off by
default**; it runs only with `enabled` and a `workflowId` (a pasted builder
link is read down to the id). Settings has the switch and the link; the
times are PUT-only. Turning it off leaves what's already in GHL's queue
there and puts every call back on Today.

**Check:**
- `GET /api/dashboard/ghl-calls` — the setting, today's calls in GHL (`inGhl`,
  `ended`), the failures and take-backs, and the job cursor (`last` = the
  morning, `urgent.last`, `hand.last`).
- `POST /api/dashboard/ghl-calls/run` `{"mode":"morning"}` — a dry run (the
  default): who would go in and who would be taken back; writes nothing.
  `{"mode":"morning","dryRun":false}` runs it for real (switch on only).
- GHL → Contacts → Manual Actions → the phone calls are there with the why
  and the words; Today's calls is empty; a counter row says "In GHL Manual
  Actions".
- Errors: app_errors area `ghl-calls` (Automation → On & off → Background jobs lists the week's errors).

**Known limits.** Completing or skipping a Manual Action in GHL without a
call isn't seen by the app: the row stays off Today the rest of the day, and
goes back in the next workday if it's still due. One call per person a day,
in the words of the first reason that sent it: a counter that arrives at 2pm
for someone already in GHL for a hot offer doesn't change the GHL words (the
counter row stays on Today with its buttons, marked as in GHL). A call that
failed to go waits on Today until the next morning.

#### The queue stays current, and a busy outbox can't empty it (2026-11-09)

**Why.** The 11-09 audit (FUP-08, FUP-02): the live set was built from a
7-day ledger, so a call queued once, pushed down the list and never worked
stayed in GHL after its reason ended (on 10/29 Matt cleared 105 by hand). And
Today's read took the open drafts as one newest-500 list, so a 520-text deal
blast pushed an older held yes out of it: Needs Matt took the card out as
done, its 72-hour clock restarted when it came back, and the call queue took
the call back.

- **The whole ledger** (`ghl-broker/ghl-calls.js`): the live set is every
  `ghl_call_queued` with no `ghl_call_failed` or `ghl_call_withdrawn` after
  it, read a page at a time over the queue's whole life (`allEventsSince`).
  A call queued ten days ago is taken back once its reason ends. Still at
  most ten take-backs a run (`MAX_WITHDRAW_PER_RUN`), so the first runs
  after this deploy spread the old backlog over the morning; a contact GHL
  says isn't in the workflow any more is written down as taken back. At
  most twenty tries a run, refused ones included
  (`MAX_WITHDRAW_TRIES_PER_RUN`), so a GHL that refuses every take-back
  isn't asked about the whole backlog on every tick.
- **Held drafts read on their own** (`routes/dashboard.js` `pipelineFor`,
  and `today-timers.js`): `status: draft` up to 5,000, `status: scheduled`
  up to 500, merged newest first. The read says when either list filled
  (`capped: { held, scheduled }`, not in the route's body).
- **A capped read is unknown, not done.** With the held list full,
  `runNeedsMatt` keeps every card it had (same clock, never passed off the
  stage that run; the cursor's `last.unknown` counts them) and `runGhlCalls`
  takes nothing back that run. The next whole read decides.
- **Buyer calls** (`desk.buyerCalls`, see the promises section): a
  `call_buyer_live_deal` row is urgent here, so it goes in as it turns up.

**Check:** `POST /api/dashboard/ghl-calls/run {"mode":"urgent"}` (a dry run)
lists old calls as "would take back" once their reason is gone; GHL's
Manual Actions stop growing with calls nobody can explain.

### The pipeline — GHL follows the offers (2026-10-13)

Matt's diagram: GHL's Acquisitions board is the source of truth for where an
agent is, in four stages, and the stage of their offers drives it.

| GHL stage | Means | Set when, across the agent's current offers |
|---|---|---|
| Tier 2 | replied, nothing live — the app's check-in is the nurture | every offer passed (they passed, we passed, gone, no reply, deal fell through) |
| Tier 1 | a property identified | a draft: priced and not out, or a held underwrite — while live (something on the offer in the last `staleTier1Days`, 10) |
| Offer Out | our number is out | Sent (written offer, or a number texted), Countered or Hot |
| Contract | under contract | Accepted / a live deal. A closed deal marks the card **won** |

The offers' own stages are Draft · Sent · Responded (Passed · Countered · Hot ·
Accepted) — see the Offers tabs. The highest card stage across the agent's
houses wins, so a pass on one house never drops an agent whose other house is
out. Rules: `shared/ghl-stages.js` (`targetStage`, `planCard`, `planStageMoves`).

- **Newest wins.** A card moves only when the agent's newest offer event
  (`offerStageAt`: status, send, float, heat, deal stage) is later than the
  card's `lastStageChangeAt`. A card you drag in GHL after that stays put and
  is reported as "moved by hand". A move the app made — this planner, the
  migration, the Tier 1 list (`ghl_stage_moved`, within 10 minutes of the
  card's move, `APP_MOVE_SLACK_MS`) — is never read as yours (2026-10-14:
  the migration's own move into Tier 1 pinned Eric B. and Korey P. there).
  A move by a GHL TIER workflow the bot enrolled them in stands like yours:
  it was the conversation's read at the time ("she's listing next week" →
  TIER 2), and an unsent number mustn't drag the card back up.
- **A number we never sent goes stale (2026-10-14).** A `new` row or a held
  draft is Tier 1 only while live: an offer event on it (a re-run, a float,
  a send, a status) in the last `staleTier1Days` (10) — their texts about
  something else don't count. After that the agent is Tier 2
  ("priced but never sent…"). Eric B. had sat in Tier 1 55 days on an
  August row; Cheryl P. on a duplicate of a house we'd passed.
- **Never:** two open cards (a person's call), a won card (a new house makes a
  new card), a card still in a stage that's going away (the migration), or a
  move into Tier 2 while a published "nurture" workflow would text them
  (`allowNurtureTrigger` overrides). A card is made for an agent with
  something live and no card. A lost or abandoned card is reopened instead.
  With `tier2Repliers` (below), a conversation gets a Tier 2 card too.
- **Who moves it** (`ghl-broker/tier-check.js`):
  - `syncAgentCard`, one agent, right after your status change, promote, hot
    flag, send, Tier 1 Pass/Kick, or the conversation's status change;
  - `syncChangedCards`, every 15 minutes (`cardSync` cursor), for every
    agent whose offers moved since the last run — the sweeps, timers and
    triage that write statuses elsewhere;
  - `runStagePlan`, every morning at 7am PT, the whole board, capped at
    `maxMovesPerRun`.
- **Tags follow the card** when it's on: the 7am check sets tier-1 for Tier 1,
  Offer Out and Contract and tier-2 for Tier 2, and a tag the bot adds no
  longer moves a card. The bot's tier tags and TIER 1/2/3 enrollments all
  stand down (reply-agent 4e°, `isLowerTierAction`, `isTierOneCardAction`,
  2026-10-14). TIER 1 had moved the card into Tier 1 on the model's intent
  alone, including on replies that passed (Dana F., Loren K.,
  Lan N.). The rule's `start_underwrite` still runs; the offer it makes
  moves the card. The TIER 1/2/3 workflows in GHL can go to Draft.
- **Our reply passes → not Tier 1 (2026-10-14).** The model tagged "probably
  not enough meat for us" as `deal_available`. `ourReplyPasses`
  (`shared/flip-read.js`) reads our own reply: a pass that isn't also chasing
  a house ("pass on 184th, keep me posted on Mount Vernon" still runs) files
  as `investor_open`, strips the underwrite and the tier-1 rule, stamps the
  draft `qualify: {stage: "pass", why: "our reply passed on it"}` (so
  `threadPassed` stops a racing underwrite, and the app's Tier 1 skips the
  house), and `retire_unsent_offer` closes a number we priced on that house
  and never sent (`we_passed`, `retired.by: "conversation"`). An offer that
  went out — floated or sent — is never touched.
- **"Did you look at the photos?" → our pass (2026-10-26).** Albert C.,
  3932 S Angeline St: asked what work it needed, he sent us to the photos;
  the bot answered with 647K fixed up, floated 455K and sent a letter on new
  construction. When our last text asked about the work (project / turnkey /
  the one question / "the work it needs") and their answer points at the
  photos, pics or listing and names no work, `pointsToThePhotos`
  (`shared/flip-read.js`) replaces the reply with a `QUALIFY_PASSES` line
  (the call-ask one only while the call ask was on, before 2026-11-10), which asks for their other
  houses on or off-market, and files it through the same pass above, with
  `why: "they pointed us to the photos"`. Not once a number on the house
  went out.
- **Their no on a house we never sent → not Tier 1 (2026-10-16).** Brent S.:
  the underwrite on 4203 E Congress stopped early, so the row stayed a held
  draft. Matt texted a number by hand, the agent said "not at this time", and
  `mark_offer_passed` found "no open offer on that address"; the draft kept
  the card in Tier 1. The conversation's `passed` or `unavailable` now lands
  on the held draft for the house it names, ahead of a guess at another
  house's open offer. With no house named, it lands on the only draft from
  the last 21 days, never one of several. A counter never lands on a draft:
  we sent no number to counter.
- **A pass that leaves the card says why (2026-10-16).** Toril S.: Matt passed
  one house by hand and the card stayed in Tier 1, because her other house
  was a held draft. That's the rule working, but nothing said so. The status
  route now answers with `card: { to, label, offerId, address, text }`
  (`cardHeldBy`), and the work pane and the Offers table show the text: "The
  GHL card stays in Tier 1: 29308 158th Ave E is still being priced. Pass
  that house too and it goes to Tier 2."
- **A conversation gets a Tier 2 card (2026-10-16).** Deanna W. wrote back
  "no fixers right now, I'll call when I have one". There was nothing to
  price, so no offer and no card, and since the bot's TIER 2 enrollment stood
  down (10-14) nothing else made one. Matt: "should have an opp in tier 2 so
  we know to follow up with her". With Settings → Alerts → "Give every agent we've
  talked with a Tier 2 card" (`ghlStages.tier2Repliers`, **off**), an agent
  whose last word to us is on record (a call, or a text of theirs) and who
  has nothing live and no open card gets one in Tier 2 (`repliedCard` in
  `shared/ghl-stages.js`, `agentRepliers` in `ghl-broker/tier-check.js`).
  Buyers are left out, and so are agents who opted out (an `unsubscribed`
  event, or a last word with `opt_out`). Only a contact tagged as an agent
  by the Conversation AI routing (`agent`, `agent-*`) qualifies. The plan
  knows an agent by profile tags, a `tag_added` agent tag on their timeline
  (the outreach import; most profiles carry no tags), our outreach opener, or
  an offer row. GHL's live tags are checked again right before a card is
  made or reopened ("not tagged as an agent in GHL"). The first
  preview had planned a card for a homeowner from the June seller texts,
  whose replies had been filed as an agent's. The rules for the card:
  - A closed card reopens in Tier 2 only when they wrote after it closed.
    A lost card stays lost. A won card stays won, and a word since makes a
    new card.
  - When the app made a card for them before and it's gone, someone deleted
    it, and it stays deleted. This also stops GHL's search lag from making a
    card twice.
  - The 7am sweep makes them, after the offers' own moves and under the same
    `maxMovesPerRun`. The 15-minute tick makes one for an agent who wrote
    since its last run; that path never moves a card they already have.
  - The nurture guard holds them too.
  - Preview before switching on: `GET /api/dashboard/ghl/pipeline?repliers=1`
    (`plan.counts.tier2Repliers`, `plan.creates`).
  - **GHL's thread counts too (2026-10-19).** Matt: "all agents who HAVE
    responded (not negatively like stop, etc)". The app's record of a reply
    was the bot's summary, so 153 agents who wrote back had no card: the
    July/August lists the bot never answered, threads it was stopped on,
    texts it held. The 7am sweep now reads every GHL thread that moved since
    its last read (cursor `ghlWords` in `job_cursors`, oldest first, 1,000
    threads a run) for agents by GHL tag with no open card, and
    `theirWordInGhl` (`shared/ghl-stages.js`) finds their newest real word:
    a text, an email, or a call that connected. A tapback or an office's
    auto-reply isn't one; any stop / remove / wrong number, or GHL's "DnD
    enabled", is an opt-out. A buyer (investor tag), a `dnc` tag and an
    `unsubscribed` event stay out. One found but not carded that run (the
    cap, a guard) waits in the cursor's `pending` and is tried each morning
    for 30 days. A dry run (the preview) reads no thread. The first run reads
    every thread.
- **A house the conversation raised is Tier 1, with nothing priced
  (2026-10-16).** An agent answered our first text with "It needs a lot of
  work". The bot rightly asked its one question first, so no underwrite ran,
  no row was made, and the card stayed out of Tier 1. Matt: "Tier 1 should be
  allowed even if there is no draft or offer. As long as they've offered a
  valid address or have indicated it's an actual flip opportunity."
  `raisedHouses` (`shared/ghl-stages.js`) reads their timeline
  (`HOUSE_EVENT_TYPES`):
  - **Raised:** a `house_mentioned` with a full address (a house number, a
    street, and a town or ZIP; not `needsAddress`). Or their words about a
    house read as a candidate (`saysRealWork` in `shared/flip-read.js`):
    their own framing ("needs a lot of work", "a bit of a project", "a
    fixer"), real trouble (flipRead's strong list: foundation, estate, tear
    down…), or a rehab budget of their own of 50K+. A list of rooms ("kitchen
    and baths original") is not their word that it's a flip. Neither is "not
    a fixer", new construction, a remodel already done, or an unfinished
    basement. Since 2026-10-29 (drafts are neutral) a full address the
    conversation moves the thread onto (`subject_property_set`, source
    `conversation`) raises it too ("they gave us …"). That excludes the
    underwriter's own aim, our icebreaker while it's being qualified
    (`qualifying`), and **the house our first text named** (`data.ours`,
    2026-11-03). An agent said that house had sold and was never distressed.
    The subject moved back onto it because the bot had asked, and the 7am
    sweep read that as "they gave us" it. Only their word that it needs real
    work raises the house we texted them about. Once it's raised, the thread
    being on it keeps it live: a "tear down or fixer" the agent was still
    working with the sellers stays in Tier 1. The `ours` stamp isn't the
    only check (2026-11-09). An agent's only answers to our first text were
    about when she could take a call. Twelve days later the daily redraft
    of that text moved her empty GHL subject onto our listing, with no
    stamp, and the 7am sweep put her in Tier 1. Every reader of
    `raisedHouses` now also reads our texts that named a house of theirs
    (`OUR_TEXT_EVENT_TYPES`: `outreach_sent`, `outreach_enrolled`, and a
    fresh-listing `agent_pulse_texted`), however old. A move onto a house a
    text of ours named first counts as ours, stamped or not. The readers
    are the 7am sweep, the 15-minute sync, and the pass routes.
  - **Streets with a direction after them (2026-11-03).** `streetKey`
    (`shared/mentioned-houses.js`) used to read "9th St E" or "5th Ave NE" as
    no street at all. So a call or text that named our first-text house by
    its bare street ("9th Street") filed it as a new house of theirs with no
    number, and the bot asked them for its address. Keys now keep the
    direction, and `sameStreetKey` treats a bare street as that street. Two
    directions are still two streets: 5th Ave NE is not 5th Ave S.
  - **Closed:** a later `house_closed`. The reply agent files one when our
    reply or the qualify step passes, they say it's turnkey, they pass, or it
    sold. Also closed by: a later read of their words as turnkey or light, a
    `subject_property_set` marked notOurKind, Tier 1 Pass or Kick (that house,
    or every house before it when the pass named none), or an opt-out.
  - **The rule:**
    - an open house is Tier 1 for `staleTier1Days` (10), like an unsent row;
    - a closed one sends the card to Tier 2 when nothing else is live;
    - a house with an offer row is the row's to say;
    - it never pulls a card down from Offer Out or Contract;
    - newest wins as before: the raise or the close is the event, and a card
      you drag after it stands.
  - **Homeowners:** the plan carries `conversation: true`. As with a
    conversation's Tier 2 card, it's planned only for a known agent, and GHL's
    live tags are checked before the card is made or moved, so a homeowner
    from the seller texts is never an agent's lead.
  - **Who moves it:** the 15-minute tick syncs an agent whose house events
    arrived since its last run. The 7am sweep plans the rest.
  - **Check it:** `GET /api/dashboard/ghl/pipeline?fresh=1`. Look at
    `plan.counts.conversation`, and the rows with `conversation: true`. The
    work pane's pass note names a raised house that keeps the card in Tier 1.
  - **Talked-to agents in Tier 2 (2026-10-22).** Matt: "people we've talked
    to and had conversations with are getting put into the tier 2 category."
    Three fixes:
    - **A remodel still to do is real work.** "Needs a full kitchen and bath
      remodel" reopens a house an earlier "cosmetic flip" closed
      (`saysRealWork`, REMODEL_TO_DO_RX).
    - **Their yes on a house is Tier 1, row or not.** The reply agent files
      `house_agreed` on an acceptance with a full address (Matt quoted
      1128 N Jackson by text, and the only row was a passed one elsewhere).
    - **An unsent row stays live while they're writing about its house.**
      `lastWordOnHouses` is their newest house event per house. A priced
      row older than `staleTier1Days` stays Tier 1 while that house's last
      word is fresh. Their words about another house still don't count
      (Eric B.).
- **Tier 2 is the agent nurture** (Matt): everyone with nothing live,
  former Tier 3s included, replied or not. The app's agent check-in is the
  nurture. A card that still lands in Tier 3 (a workflow, a drag) is moved on
  to Tier 2 or wherever the offers put it.
- **The nurture guard** only stops on an agent nurture — a published workflow
  whose name says both "tier" and "nurture" ("Tier 2+3 nurture"). "Not Now
  Nurture" is a seller drip and doesn't count.
- **Tier 1 Pass / Kick out** set the offer and hand the card to the rule.
- **Report:** `GET /api/dashboard/ghl/pipeline` (no page shows it since
  2026-12-16): GHL counts per stage, offer counts per stage, and what would move. Read-only.
  A card on Needs Matt counts as `needsMatt` (2026-12-05; it used to read as
  "in old stages"). `old` is only the stages that go away.
- **Switch:** Settings → Alerts → "GoHighLevel pipeline follows the offers"
  (`ghlStages.mode`, **off**). The old 7am report is the same plan.
- The board finder (`acquisitionsPipeline`) needs only Tier 1 and Tier 2, so
  deleting Tier 3 in GHL breaks nothing.

**Tier 1 → Draft by itself** (Settings → Advanced → Automatic pricing → "Price Tier 1 houses
too", `tierOne.autoUnderwrite`, **off**; `underwriteMax` 10 a day).
Hourly 8am–5pm Pacific (`maybeUnderwriteTierOne`, ghl-broker/tier-one.js,
cursor `tierOneUnderwrite`, written before the run, a run left running over
30 minutes retried, 12 tries a day): a clean Tier 1 card with a house address
(named in their words, or the card's name) and nothing priced or held starts
the conversation's own `startUnderwrite` — so `AUTO_UNDERWRITE_ENABLED`, the
daily underwrite cap and the 24h dedupe all hold. A `tier1_underwrite` event
goes on the contact. The Tier 1 tab's Underwrite button is unchanged.

**The move off the old stages (once).** Settings → Alerts → "GoHighLevel pipeline follows the
offers" → Check / Move (`POST /api/dashboard/ghl/pipeline/migrate {apply}`,
`ghl-broker/acq-migrate.js`, plan `planMigration`). Every card in New Lead,
Contacted, Tier 3, Negotiations, Passed on Offer, Not a Good Deal, Contract
Sent (when Contract Signed is kept) or Lost lands by the facts: live offers
where `targetStage` puts them; no offers but they've written to us → Tier 2;
**every Tier 3 card with nothing live → Tier 2, open, replied or not** (Matt:
"Tier 2 should combine all the previous tier 3's"); any other old stage,
never replied → Tier 2 with the card closed `abandoned` (they stay in
outreach). Closed cards keep their status and go to Tier 2 (won → Contract),
so the old stages empty. Two open cards are listed, not moved. Nothing opens
into Tier 2 while a nurture workflow is published. 300 a press; the summary
is on the `pipelineMigrate` cursor. Order:
1. In GHL, set "Tier 2+3 nurture" and the TIER 2/3 workflows to Draft, and
   check no workflow is triggered by a stage change on the stages going away.
2. Check, read the counts, then Move until nothing is left.
3. Delete the empty stages in GHL by hand.
4. Switch "GHL pipeline follows the offers" on.

### Tier 1 — GHL's stage, screened (2026-10-07)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

Matt: "where does the tier 1 come from in our today? It doesn't match up with
the tier 1 in our opportunities pipeline, and that's my source of truth."
In play (below) counted any open offer of any age as Tier 1 — 96 agents
against GHL's 28 cards. Today's second tab is now **Tier 1**: the cards in
GHL's Acquisitions "Tier 1" stage, read live, each with the house it's about,
our numbers and the machine's first look. `?view=inplay` opens it;
`?view=board` is still the lane board.

- **Read:** `GET /api/dashboard/tier1` (`loadTierOne`,
  `ghl-broker/tier-one.js`; five minutes' cache, `?fresh=1` skips it). One
  read of the Acquisitions board; per card, the contact's events and their
  current offer (the full doc for `priceWatch` / hold reasons). Flagged cards
  sort first, then the longest in Tier 1. `belongs` lists agents `agentTier`
  reads as Tier 1, clean on the screen and not stale, with no card at Tier 1
  or later. `tier2` is the roster's Tier 2 rows.
- **The house** (`pickHouse`, `shared/tier-one.js`): their current open
  offer, else a house they named in the last 21 days if it's newer, else a
  held draft, else the card's name when it reads like a street address.
  A named house carries its held draft as its row (`source: "held"`), so
  Pass closes the draft and the card can leave Tier 1. A closed offer counts
  from when it came in, not from its status change, so passing an old house
  doesn't make it outrank the house they named since (Toril S., 2026-10-16).
- **The screen** (`screenTierOne`). Red = sure, amber = their words only,
  grey = soft:

  | flag | when |
  |---|---|
  | Sold or off the market | offer `unavailable`; `priceWatch.offMarketAt` / an unresolved `listing_off_market`; Zillow status pending/sold/contingent — sure. `houseGone` in their last text — amber |
  | Not a flip | the named house carries `notOurKind` — sure. `isTurnkeyReply` on their last text (14 days) — amber |
  | Not single-family | asset type outside `focusKinds`, or a `not our kind of house` hold — sure |
  | Rural (2+ acres) | a `rural` hold, or the offer's `subjectInfo.lotSqft` is 2 acres or more — sure |
  | No house named | no house, or no house number — sure |
  | Already passed | `passedOnHouse` (we passed / no longer available, or a `tier1_passed`/`tier1_kicked` event) — sure; they passed on our offer — amber |
  | Quiet 3+ weeks | nothing from them and nothing priced in 21 days — grey, never a fail |

- **Pass** (`POST /api/dashboard/tier1/:contactId/pass`): the house's open or
  held offer → `we_passed` through the offers router's `applyOperatorStatus`
  (ledger line, tag sync, promise settled, machine texts stopped); a
  `tier1_passed` event with the address — so a house never priced counts too;
  an open `address_pending` closed; the card → **Passed on Offer**, read back
  by id; the `tier-1` tag removed. **tier-2 is never added** — GHL's "Tier
  2+3 nurture" would text them. A deal refuses (409).
- **Kick out** (`…/kick`, `reason`): the same, but `unavailable` when it's
  gone (else `we_passed`), a `tier1_kicked` event, and the card → **Not a
  Good Deal**.
- **Add** (`…/add`): the card → Tier 1 (reopening a passed/lost one; never
  from Offer Out or later), or a new card; a `tier1_added` event. No tag
  write — the 7am tier check adds tier-1 to a Tier 1 card, which can start
  the TIER 1 workflow.
- **Offer →** opens the offer in the split pane. A written offer **you** send
  (`POST /api/offers/:id/send`, live and sent) moves the card to **Offer
  Out**, only from New Lead / Contacted / Tier 1-3, never with two open
  cards, with a `ghl_stage_moved` event. The machine's sends do the same
  only with `settings.tierOne.followMachineSends` (off).
- **Nothing moves** while the GHL mirror is enabled (it owns the board).
  Log lines carry ids and counts only.
- **After a pass, the nurture is the agent check-in.** `housesFrom` counts
  Tier 1 passes as walked away (never raised as a fresh listing for six
  months); `agentPulseSubject` skips passed houses for `lastHouse` and lists
  them in `avoid`, and the prompt says "Never bring up X — we passed on it."
  The ask stays "anything coming up that needs work?", with the off-market
  version at most monthly. `agentTier` drops a named house that was passed
  or that the agent said isn't a flip.
- **The bot doesn't put them back.** A not-a-flip reply that names the house
  no longer runs the new-property rule (no tier-1 tag, no TIER 1 workflow,
  no card move), and an agent re-pitching a house we passed on has the
  tier-1 rule's tag/workflow actions skipped ("we passed on this house"). A
  different house still runs it.
- **Morning clear-out — off** (`settings.tierOne.autoKick`, Settings → Advanced → Tier 1
  (GHL)). The 7am tier check reuses its board read and plans
  (`autoKickPlan`): sure misses only — gone, not a flip, not single-family, rural,
  already passed, or no house after 7 days in Tier 1 with no open address
  chase — never a card added by hand in the last 7 days. The plan is always
  kept on the `tierCheck` cursor as `last.tierOne` (ids and reasons). With the
  switch on it kicks at most `autoKickMax` (10) a morning, `by: "machine"`.

### In play — every agent with something live (2026-10-02)

> Superseded 2026-10-07 by **Tier 1** (above); `InPlayView.jsx` is gone and
> `?view=inplay` opens Tier 1. `shared/in-play.js` is unused by the console.

Today's second tab (it replaced "Board"; the lane board is its **By house**
toggle, and `?view=board` still opens it). One row per agent from the Offers
list's lean rows (`listOffers` with `activity` and `next`), built by
`buildInPlay` (`shared/in-play.js`): their best house's stage (Deal · Hot ·
Countered · Offer out · Floated · Not sent · Held underwrite · Passed
lately), every current house with ours / theirs, the last touch either way,
the machine's next move (`shared/next-follow-up.js`), and a flag from
`offerLeaks` (`shared/line.js`): **nothing scheduled** or **a follow-up is
late** sort first, **waiting on you** next. Only each house's current offer
counts; a house passed more than 30 days ago isn't in play. Clicking a row
opens the agent's lead offer in the Offers split's pane (`OfferPane`), the
list shrunk to a rail (J/K, Esc). Loads on open and on Refresh — no poll.

This is the daily walk through GHL's Tier 1 stage and the Offers tab, done
from the app's own record.

### "It's signed" → Promote, one tap (2026-10-02)

An agent's "we're mutual!" used to change nothing: the offer stayed "sent"
until someone promoted it in the offers console. `signedContractIn`
(`shared/contract-signed.js`) reads their words — mutual, fully executed,
seller signed, DocuSign complete, counter-signed, under contract — sentence by
sentence, and not the future, the negative or a question ("once it's signed",
"hasn't signed yet", "is it mutual?"), nor someone else's contract, a
counter, or the listing's own paperwork ("signed another offer", "under
contract with someone else", "signed the counter", "the disclosures"). On a
call only the THEM lines count. The reply agent adds the existing ask-only
`promote_to_deal` hand-off (Today: Decide, "Do it") only when the agent has an
open offer, the intent isn't a counter or a rejection, the text isn't a "gone"
text (`houseGone`), and either they said it about ours ("your offer", "our
contract") or our offer is already hot (`pushesToPaper`): a bare "we're under
contract" on an offer that was only sent is often the other buyer.
`ASK_ONLY_ACTIONS` is unchanged, so a person still promotes. A real, future
closing date in the same message ("closing 10/24") rides on the action. The
deal's price is what `promoteToDeal` always read — the PSA's, else the
offer's — never an "agreed" on record, which can sit above the book.

### Before you sign: the pre-contract check (2026-10-15)

The funnel review: 7 of 8 listed-house contracts fell through, against 1 of 5
off-market. The dead ones had rehab low or ARV high, two were mobile homes
signed and backed out of, one was signed with no buyer. `preContractChecks`
(`shared/pre-contract.js`) reads eight things off the offer, each `ok`,
`warn` (the record says something's wrong) or `unknown` (nobody looked):

- **Listing remarks read**: `snapshot.rehab.listing.remarks` through
  `remarkSignals` (a defect, low ceilings, rooms, contents left behind).
- **Kind of house and title**: a mobile home (`assetOf`), or a land lease,
  55+, HOA, easement, right-of-way or unpermitted work in the remarks or the
  buyer-view flags.
- **Eyes on the house**: 8+ listing photos scanned, or a video on the offer.
- **Rehab at or above the light floor**: repairs vs `rehabBand(sqft).light[0]`.
- **ARV under today's listings**: the buyer-view listings cap
  (`snapshot.checks.cap` / `arv.capped`).
- **At or under our number and the buyer ceiling**: the agreed (or contract)
  price vs `cashAmount` and `buyerCeiling().withFee`. A hand-priced offer has
  no calc: its ARV and rehab are what was typed on the draft ("600,000"), read
  as money since 2026-12-10 (audit DD-3: they read as zero, and two signed
  contracts had no ceiling). The draft is read only when there is no calc, and
  never on land or a lot. The Deals readout then says "off the ARV you typed,
  not an underwrite". The rehab-floor and listings checks still need a size
  and a listings check the hand-priced draft doesn't have.
- **An extension, not their deadline**: ticked by hand only.
- **Pre-sold to 3 buyers** (listed houses; none for off-market).

Where it shows, all advisory (nothing blocks, no switch):

- **Today**: a `pre_contract` row (Needs you) on an offer about to be signed
  (`needsPreContract`: `pushesToPaper`, or the agent is writing it up; no
  deal yet) while anything is open. Only within 14 days of the yes, the
  write-up or your Hot flag (`PRE_CONTRACT_FRESH_DAYS`): the first live read
  had six rows for agreements weeks old. "now" when they're writing it up. The pane
  lists the items with a **Checked** button each (`POST
  /api/offers/:id/precontract { key, done, note }`, kept at
  `offer.preContract.ticks`; `GET` reads them). Buttons: **Pre-sell to 3
  buyers** (listed houses), **Open the offer**, **It's signed — promote**.
- **Promote**: open items are added to the promote's warnings ("before
  signing, not checked: …") and the whole list is kept at
  `deal.preContractAtPromote { at, open, checks }` for the post-mortem.
- **Pre-sell** (`POST /api/dispo/presell { offerId, count = 3, dryRun }`):
  the top `count` from `matchForDeal` (everyone who buys where it is, best fit first), never
  one it already went to, as **drafts only** — never scheduled, `needsHuman`,
  reason `needs a person: a pre-sell waits for your Send…`, so no audit or
  sweep releases them. `presellMessage` (shared/blast-text.js) never says
  "under contract" and carries no link; the price is our number plus the
  default fee. Saves `offer.presell { at, contactIds }`. At promote, buyers
  whose pre-sell text was sent join the deal as `evaluating`
  (`source: "presell"`); an unsent pre-sell draft is superseded so the first send can
  give them the deal itself. A buyer who answers a pre-sell text before the
  promote is answered by the investor bot, which has no deal to read yet —
  work those by hand.

Check: `GET /api/dashboard/pipeline` → `actions[]` with `kind: "pre_contract"`
and its `checks`; a promoted deal's `deal.preContractAtPromote`.

### Tier 1 / Tier 2 — kept by the app, not GHL (2026-10-02)

> 2026-10-07: GHL's Tier 1 stage is the list again (Matt: "that's my source
> of truth"), screened by the app — see **Tier 1 — GHL's stage, screened**.
> `agentTier` still feeds the `belongs` list and Tier 2.

Matt: track the tiers in the app rather than in GHL's pipeline stages, for
agents and for buyers. GHL's tiers were tags and card stages the bot and the
workflows wrote, and they drifted; these are derived on every read
(`shared/tiers.js`), never stored, so there is nothing to drift.

| | Tier 1 | Tier 2 | the rest |
|---|---|---|---|
| **Agents** (`agentTier`) | a property in hand that could be a flip: a live deal, an offer out (sent, countered, hot, priced not sent), an underwrite held in the last 21 days, or a house they named (`subject_property_set`) / an open `address_pending` in the last 21 days that we haven't priced | wrote back to us (their last word, or an offer only their answer moved: a counter, a yes, a pass, a deal), nothing in hand | **Cold**: never wrote back. **Opted out** |
| **Buyers** (`buyerTier`) | on a live deal now (`onLiveDeal`: evaluating, soft-committed, committed) | talking to us or replied (`relationshipOf`) | not talking yet (no reply / never messaged). Opted out |

- **Agents — Today → In play.** The Tier 1 chip is the offer table plus
  "Sent us a house · not priced yet"; the Tier 2 chip lists every agent who
  wrote back with nothing in hand, when they last wrote, and **what keeps them
  warm** — the clock that owns them, the next check-in, a stop, or (in amber)
  "the agent check-in is off — nothing keeps them warm". Read from
  `GET /api/dashboard/agents/tiers` (`agentRoster` in
  `ghl-broker/agent-pulse.js`, which reads the agent check-in's own load and
  verdicts, `evaluateAgent`; cached five minutes, `?fresh=1`). The roster also
  counts agents we made an offer to who have no contact profile; the check-in's
  own audience is unchanged. Since 2026-12-10 (audit LX-7) it leaves out every
  contact on the lot finder's owner list (`listLotOwnerContactIds`): the reply agent
  files an owner's texts as an agent's (the owner playbook), and 22 of 105
  Tier 1 rows were owners who had sent us their own lot. They stay on the
  Luxury page ("Owners who answered"), and so the GHL Tier 1 list's "belongs"
  has none either. The check-in's own plan is not changed by this.
- **Buyers — Dispositions.** The tabs are **Tier 1 · on a deal**, **Tier 2 ·
  talking**, **Not talking yet**, Everyone, Opted out. It opens on Tier 1 when
  somebody is on a deal, else Tier 2. The old `?who=talking|replied|no_reply|never`
  links still filter by relationship. (The VIP / Active / Cold dropdown is a
  different thing: how actively a buyer buys.)
- GHL's TIER 1/2/3 tags and workflows keep running as the playbook sets them;
  nothing here writes them. GHL's board is optional (next section).

### Only what needs you — the machine's rows, and hold then pass (2026-10-04)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

Matt, 2026-10-04: "today should only be for urgent things only a human should
do and i expect the app to do everything else". The live Desk had 15 Call and
25 Decide rows; about 35 needed nothing from him. What changed:

- **The machine's rows** (`machineDrives` in `shared/desk.js` → `callList({ machine })`).
  - While the hot push ladder is on, a hot offer is a Machine row
    (`hot_machine`: "waiting on their write-up" / "the next push to paper").
    It is a call only when they hand the write-up to someone else
    (`handsWriteUpBack`, with the number they gave). A warm offer (nothing
    agreed) sits with the machine only while the offer nudge is on. A yes
    you re-priced below by hand is not a "settle the number" call, but
    `priceAgreed` keeps it, so no paper goes out at the lower number. It is a Decide row,
    `paper_to_sign`, when they say the paper is on its way to sign.
  - While `counterHold` is on, a counter we held our number on is a Machine
    row (`counter_held`) with its next check-in or the day it passes. A
    counter with no hold yet stays a call.
  - While `offer_nudge` repeats, there is no `call_quiet`.
  - Each switch off puts its rows back the way they were.
- **Hold, then pass** (`parties.agent.counterHold { enabled, checkIns: 2 }`,
  off; Full on the dial).
  - The reply: a counter above our number, or an ask for us to come up with
    no number, gets our number back once (by text only, never off a call, and
    only with the follow-up clock on). The reply agent writes it from
    `holdNumber`'s amount: the lowest we've put to them, never more, and no
    dollar sign. It sends itself only when the counter's NEVER_AUTO lock is
    the one thing holding it. `offer.counterHold = { at, ours, theirs, nudges,
    replies }`.
  - The clock: `ghl-broker/counter-hold.js` runs at the end of the morning
    follow-up sweep. It sends a `counter_nudge` (held wording) at the
    follow-up spacing. After `checkIns` nudges or unmoved replies with
    nothing new from them, it sets `we_passed` (`passHeldCounter` → the
    status menu's own path, which stops the queued texts).
  - Exceptions: a lower number from them starts a new hold. An agreed, hot
    or deal offer is never passed.
  - A counter with no number that asks nothing of us is reclassified
    `status_check`, gated by the same switch. Matt authorised this narrowing
    of NEVER_AUTO.
  - Preview: `GET …/follow-ups?preview=1` → `counterHolds.rows`, even with
    the switch off.
  - **A counter close to ours is a call, not the hold (2026-10-15).** The
    funnel review: counters within 5% of our number agreed 13 times in 25;
    past 25%, none of 95. A counter within
    `parties.agent.counterHold.callWithinPct` (default **10**, 0–30, 0 = off)
    of our number gets no hold text and is never passed by text (the soft
    round, the pass line and the firm-floor pass all stand aside). It stays a
    person's `counter` draft carrying `callCounter { offerId, ours, theirs,
    pct }`, the offer is marked countered as before, and the Desk's
    `call_counter` row says "N% apart, a call lands it". A close counter that
    comes in after an earlier hold takes the house off the hold's clock (no
    check-in, no pass) and back onto the call list (`callsInstead`,
    shared/counter-hold.js). The counter band and `never_above_sent` are
    unchanged. Check: the counter's draft in the outbox shows "N% over our
    $X — call them"; the Desk shows the `call_counter` row.
- **Your texts in GHL count** (`ghl-broker/hand-reply-sweep.js`, every tick).
  - It reads the moved conversations and picks out the outbound texts with a
    GHL `userId` (a person). The app's own sends come as source `app` with no
    userId.
  - Each one gets a `hand_reply {via: "ghl"}` and sets aside the open drafts
    written before it. It sends nothing.
  - The audit's `stillOwed` and the call list read `hand_reply` and connected
    calls as answers.
  - One-time look back: `POST /api/dashboard/hand-replies/sweep { days, dryRun }`.
- **Your "no" is a pass** (`passOnOurNo`, routes/offers.js).
  - A text a person sent ("can't get there", "too far apart", "we'll pass" —
    `weDecline`) on a contact whose current offer is countered above ours
    sets `we_passed`.
  - It covers texts typed in GHL, the composer, and a draft you edited and
    sent, as long as all of these hold:
    - SMS only;
    - the counter is no more than 21 days old;
    - nothing is agreed and the offer isn't hot;
    - the text names that house, or it is the only live counter.
  - A hold, a showing time or a hand-off doesn't count.
  - **A house nothing went out on (2026-10-22).** "A little too rural for
    flips", "too nice for us", "not enough work in it", or "we'll pass"
    (`weWalkAway`) passes the drafts, and the priced rows never sent or
    floated, made in the last 30 days, with the reason given (rural,
    turnkey). It applies to the house the text names by number or street
    name, the only one, or all of them for "these", "both" or "them". No pass
    note goes, because he told them. The card and Needs Matt follow.
  - Look back: `POST /api/offers/passes/our-no { dryRun }` (both kinds).
- **A check-in never goes over a reply we owe.** When the "unanswered" clock
  fires and the held reply never went out, their text goes back through
  `startReply(fromCheckIn: true)` instead. A second hold books no new clock.
  The offer book says "price is done" only on an agreed number.
- **Heat** comes only from real warmth. Never on a counter, a price push,
  "come up", or second thoughts, and those cool heat the conversation set.
  Our own letter echoed back (`isOurEcho`) is no draft and no heat.
- **The hot push after its ladder**: with `hot_push.repeatEvery` (live: 0 →
  set 7 to turn it on) it sends a weekly "any word from the seller?". Second
  thoughts switch to that cadence at once. `hot_stalled` is then a Machine
  row.
- **The machine's own leftovers.**
  - A machine-started text that fails a gate is drafted once more with
    `outbound.fix`, else dropped with a timeline note. It never waits on you.
    The exceptions (`KEEP_FOR_A_PERSON`) still wait: floats, a promised
    number, a price drop, the first text.
  - Held underwrites:
    - Not single-family: passed after 24h, unless someone priced it first in the offer form (no screen offers Underwrite anyway now).
    - Rural (2 acres or more): passed at the next check, with no 24h wait.
    - A town we've never priced in and that isn't on the map
      (`knownCitiesFrom`; the city comes from `parseUsAddress`): passed,
      but only after anything their numbers could clear has been asked.
    - Each gets one `kind_pass` text, which says why: not single-family, rural or out of area.
    - An address the map couldn't place: finished from what we hold first
      (their RentCast listings, our outreach text, the book), and re-run on
      that; only a street we can't place gets one ask to confirm it.
    - `heldOnTheMachine` shows the plain ones as Machine rows tonight.
  - A held reply the 7pm check will send (`releasableHeld`) is a Machine row
    with its time. Only a reply to their text: a text the machine started
    (a blast, an emailed deal, a pulse) is never sent by the check, so one
    held by a Settings switch is a Decide row with that reason (2026-10-05,
    14 emails on 9311 12th Pl SE).
  - A held underwrite's ask is made once (2026-10-05). After it: they wrote
    back without the number → `held_call`, a Call row with why; silence, or
    an ask that was held and never went → `held_waiting`, a Machine row with
    `passAt` (a week from the ask), then retired as we_passed with a
    `kind_pass` text (why `numbers`). Never "claimed" night after night.
  - A hot offer the machine is nudging shows the nudge's real time, or why it
    stood down ("you have the thread"), from `nextFollowUp`.
  - Hand-made `offer_ready` rows last 7 days.
  - "Fully executed" on a live deal ticks `psa_signed`.
- **Calls that reach voicemail** (`voicemailGreeting`, outbound calls only)
  are a `call_attempt`, never a draft.
- **Nightly audit**: wider closers. "You have the thread" is retried the
  next night. Three empty tries on a text that asks nothing, with no digits,
  are settled (`reply_not_needed`).

### GHL's Acquisitions board following the app — optional, off (2026-10-02)

The app's own tiers are the record (Today → In play); GHL's board is a
digest nobody has to tend. For anyone who still wants GHL's cards to match,
the daily tier check (7am PT) also plans the moves `planStageMoves`
(`shared/ghl-stages.js`) would make — Offer Out when our number went out,
Negotiations on a counter or a hot offer, Passed on Offer / Not a Good Deal
when every house is over, and a Tier 1 card with nothing open for
`staleTier1Days` (10) → Tier 2 — and keeps the plan on the `tierCheck`
cursor as `last.stageMoves` (ids and stage names only). Read it at
`GET /api/dashboard/ghl/stage-report`. Nothing moves unless
`settings.ghlStages.mode` is `"on"` (default `"off"`); then at most
`maxMovesPerRun` (100) a morning, each a `ghl_stage_moved` event. Never a
contract stage, a lost card, a live deal's card, or an agent with two open
cards; and never into Tier 2/3 while a published nurture workflow would text
them on the move (`allowNurtureTrigger` overrides; an unreadable workflow
list counts as published).

Separately of this plan (2026-10-07): a written offer you send moves the
card to Offer Out, and Tier 1's Pass / Kick out / Add move cards on your
press — see **Tier 1 — GHL's stage, screened**.

### Today's three groups, and the brake (2026-09-17)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

> Since 2026-10-02 the Desk (above) shows these rows folded by person in
> Call · Decide · Machine; the pipeline still tags every row with the group
> below, the Desk's sections are read from it (`sectionFor`), and the brake is
> unchanged — except that a connected phone call now stops it for 48 hours.

**The groups.** Every action `buildPipeline` emits carries `group` (`groupFor`,
shared/pipeline.js), and Today shows three sections instead of one list:

- **Your call** — decisions only a person makes: drafts waiting, one-click
  hand-offs, closings, deals with no buyers, a priced offer nobody floated, a
  question for the answer box, last night's audit rows. Open, first.
- **Stuck** — the machine would normally handle it and couldn't, with why: a
  held or failed underwrite, a float that was skipped (`proactive.skipped`), a
  ladder that ran out, a thread gone quiet, a promised number behind a hold
  nobody's numbers clear. Usually a phone call or a fix to the data.
- **The machine is on it** — already moving: texts sending themselves (with
  when), a promise waiting on an underwrite or on their answer, and, with
  `driver.promises` on, the move the driver makes on its next pass. Collapsed;
  each row says `Next: …`. A driven promise row has **Stop**.

The KPI row reads Your call / Stuck / Machine is on it (`counts.actions.byGroup`).

**The brake.** `shared/thread-health.js` `threadHealth({ offer, drafts, events,
now }) → { drive, reason, detail, since }`. Every driver asks it before it
claims anything. It stops on, strongest first: they opted out · you pressed
Stop · it is a deal now · they passed (a rejection as their newest word, or a
dead status) · the house is pending or sold (`OVER_PLAIN`, the strict one:
"a few went pending nearby" and "sold as is" do not trip it) · they sound
annoyed (`IRRITATED_RX`, words only, read from their newest three messages) ·
you answered by hand in the last 3 days · two texts we started are sitting
unanswered. There is no tone field on the classifier; the regex is the first
version on purpose, and the coach's dismissal reasons will show what it misses.

The existing ladders keep their own rules. The brake is for what the machine
starts by itself between rungs.

**When they hand the write-up back, or we're talking past each other (2026-10-03).**
"Write up whatever you like!" means the agent thinks we'll write our own
offer. `AGENT_PAPER_RULE` now says to clear that up first: we're not agents,
so ask them, or the person they named, to write it up on NWMLS forms. A reply
that doesn't is held (`handsWriteUpBack` / `clearsWriteUp`, reply gate).
`CLARIFY_RULE` (agents and buyers): when they've misread us, clear it up in
one line before the next step. A yes to a higher number than the book's
(`agreedAboveOurNumber`: a realm yes at 289,750, then a hand drop to 226K) is
no longer an agreement at the book's number. The push to paper doesn't run,
the call list already flags it, and the bot's offer book says plainly that
they haven't agreed to ours.

**A deal that fell through (2026-10-03).** Every text the machine starts goes
through `startProactive` (ghl-broker/reply-agent.js). If its house is a deal
marked fell through, it is not drafted, whoever it is to (the listing agent,
their TC, a buyer) and whatever kind it is: a check-in, a nudge, a promise,
a pulse. A text already counting down is dismissed at the send instead
(`sendReplyDraft`, auto path). The house is matched loosely
(`fellThroughOn` → `sameStreetLoose`), so the thread's "5232 S Yakima" is the
deal's "5232 South Yakima Avenue". A re-contract on the same house is a live
deal, and texts about the house go again. A person pressing Send or Float is
not stopped. Agent pulse no longer picks a fell-through house as the one it
mentions. Replies to something the person texted still go.

**Stop / Resume.** `POST /api/dashboard/drive/stop` and `/drive/resume` write
`drive_stopped` / `drive_resumed`. A stop from Today is the whole thread with
that agent, until Resume; a stopped promise row moves back to Your call. Since
2026-10-01 a stop holds every sender, not only the drivers — see "Stop,
pause and pace — one person".

### Stop, pause and pace — one person (2026-10-01)

Matt: Stop on a thread means nothing goes to that person by itself. Until
this date the stop was read by the promise driver, the hot push and a few
daytime moves; the reply agent drafted and auto-sent, scheduled texts went,
the nightly audit released held replies, the first offer-nudge ladder, passed
check-ins and price drops ran, and a clean underwrite could send the letter.
The toast said "It is yours until you press Resume" all the same.

**What a stop means now.** While it holds, nothing reaches them unless a
person presses Send (or a suggestion's button):

- Their texts still get a draft. It waits on Today with "you stopped the bot
  on them — it waits for you" (`decideAutoSend` code `bot_stopped`, checked
  first). It is not a person's call on the words, so it starts no check-in
  clock, keeps no older reply scheduled, and neither the audit nor the
  counter band can release it.
- Nothing the machine starts is drafted (`startProactive`, before any model
  call; jobs already on the lane stand down in `runProactive`). A Float a
  person presses still drafts, and waits.
- On a draft, the actions that reach them become suggestions: the letter,
  a dataroom invite, a GHL drip, a booking, a re-quote, a counter, an agreed
  investor price (`HELD_WHILE_STOPPED`). Tags and statuses still run. A reply
  rewritten to say "sent our letter over" goes back to the model's words.
- The send-time backstop (`sendReplyDraft`, auto path): a machine text that
  was counting down is binned ("… — not sent"); a reply goes back to wait.
  The draft is written before the skip returns, so the scheduler never
  leaves it "sending".
- The letter never sends itself (`sendOfferDocs({ unattended })` on a clean
  underwrite and the retry tick); the offer stays "priced, not floated" so it
  floats after Resume. A blast to a stopped buyer is queued as a draft.
- The nightly audit leaves them alone: a held reply is not released, no
  clock is booked, and nudge / re-quote / letter actions are dropped from
  the row (`STOPPED_REFUSES`). A redraft still runs — its draft waits.

**Before a claim, not after.** The scheduled jobs claim before they draft
(a rung, a check-in, an ask, a pulse seat), so a stop read only at the door
would spend the claim and lose the text. Each asks first and claims nothing
while you hold the thread; it goes after Resume. `waitingReason`
(outbox-guard.js) asks the hold by default — the promise driver, held
underwrites, the audit's nudges, the price watch (kept as `dropOwed`), the
check-in sweep and the address chase all use it. The follow-up sweep, the
outreach follow-up and both pulses read everyone's stops once per run; the
timers hold the float and "gone quiet → no response"; the showing sweep asks
per buyer. A paused offer is never marked "no response" while the pause
holds. The promise sweep is the one that still claims: `promise_owed` is
what puts "we owe them a number" on Today; the text after it is refused.

**Pressing Stop** (`POST /api/dashboard/drive/stop { contactId, party?,
preset?: "1w" | "2w" | "1m", until?, reason? }`) also stands down what is
already waiting (`standDownForHold`): open machine texts are binned, a
scheduled reply goes back to draft, a row already sending is left alone.
A pause is a stop with an end date, at most five weeks out; it ends by
itself, with no event. `party` is written only when given (it used to be
forced to "agent", which would have turned a buyer into an agent). Resume
re-sends nothing: what was held waits for Send.

**One reading.** `shared/bot-hold.js` `botHold` is the only reader of the
toggle (thread health, the column, the agent pulse and Today's promise rows
all ask it). `ghl-broker/bot-hold.js` reads the events with no time window,
so a stop pressed months ago still holds; a read that fails holds rather
than sends. Skip lines and flags carry `holdLine` ("you stopped the bot on
them", "paused until Oct 15"), never the reason a person typed.

**Check in less / normal / more** (`POST /api/dashboard/drive/pace
{ contactId, pace }`, a `cadence_set` event, newest wins). Per person. It
scales the time between our own unprompted texts: the offer nudge, the
passed check-in, the hot push, the outreach / blast / dataroom nudges and
both pulses. "Less" doubles the time to each rung (the agent pulse's three
weeks become six); "more" halves it. The rungs keep their numbers — a rung's
day is its dedupe key — so changing pace mid-ladder never re-sends one.
"More" never shrinks a floor (the 40 hours between texts, the hot push's 20,
the pulses' quiet days); "less" stretches those too. Untouched: their own
asks, promises, price drops, timers, showing texts, every count cap, the
two-unanswered brake. Pace never switches on a ladder that is off. The
Offers column and the follow-up preview show the paced dates.

**What it can't stop.** GHL workflows that fire on tags the app sets can
still text a stopped person; only GHL's DND or the stop-bot tag stops those.
The app never writes the stop-bot tag for a Stop: that tag stops drafting
too, and a stop keeps the drafts.

#### Weekends and days off (2026-11)

The rule is Monday to Friday for anything the machine starts (the
`autoSend.weekends` setting; live is "replies_only"). Until this change only
the spread kinds (nudges, cold opens, pulses, blast nudges) rolled past the
weekend. Pass notes, address chases, promise follow-ups, floats and the rest
of `MACHINE_STARTED_KINDS` went out on Saturday and Sunday, many at 8:01am:
49 texts that weren't answers, to agents, over two weekends. The ticker
only checked the hour, so a text queued before the setting changed still
went. There was also no way to name a holiday short of the `machineUntil`
08:02 lever (see the 10/12 pause).

**Days off.** `conversationAi.autoSend.offDays` is a list of Pacific dates
("2026-11-26"). The default is empty, and an empty list changes nothing.
`normalizeConversationAi` keeps real dates only, once each, sorted, at most
60 (the newest stay). Edit it on Bot replies → What it may send → "When it
sends on its own" → "Days off (no automatic texts; replies still go)": one
date per line, 2026-11-26 or 11/26/2026, saved with the page. A line that
isn't a date shows under the box and is dropped.

**What waits** (`machineWorkday` in `shared/follow-up-engine.js`: a day
`weekends` works that isn't on `offDays`):

- `scheduleFor` (reply-agent.js): a kind in `MACHINE_STARTED_KINDS`, not a
  `SERVICE_KINDS` showing text and not `answering`, whose time lands on a
  day the machine doesn't work goes to the next working morning, spread
  like the nudges. The spread kinds skip days off as well as weekends. A
  pass note's "wait for Matt's minutes" time is rolled the same way.
- The ticker (`sendDueDrafts`, `waitsForAWorkday`): a machine-started text
  or a deal text due on such a day is re-spread to the next working morning
  (`out.offDay`). It catches what was queued before a settings change and a
  deal wave that ran past Friday's close. The wave itself now carries on
  Monday morning in order (`queueBlastDrafts`).
- `spreadAcrossDay` takes `offDays` everywhere it is called (deal waves, the
  buyer's week, intro and check-in emails, misread releases, dial releases,
  gatekeepers).
- The agent check-in and the buyer pulse don't run, so no seats are claimed
  (`isWorkday(now, tz, days, offDays)`). Neither does the GHL follow-up
  workflow enrolment, whose texts come from GHL past our clock, nor the
  audit's daytime pass (`maybeRunDaytimeDriver`), which skips a day off as
  it skips a weekend. The written offer the machine sends by itself waits
  for the next working day: after a quiet float (`sendPaperAfterSilence`),
  after a clean underwrite (marked pending, "a weekend or a day off"), and
  the pending retry on the tick (`retryPendingOfferSends`, which also
  carries the nightly audit's send after a yes).

**What still goes.** Answers to their texts (a reply draft, or any draft
that carries their text), on a weekend or a day off. A buyer's showing
reminder and follow-up. A person's own text: your answer to a question the
bot couldn't field, a check-in you wrote, the walkthrough ask, anything you
press Send on.

**Left alone.** The outreach sweep and the gatekeeper sweep still run on a
day off (their daily gates belong to the listing-check branch); every first
text they write rolls through the scheduler to the next working day.

**Monday.** A weekend's and a holiday's machine texts all come due Monday
morning. `MACHINE_BURST` lets five go per tick and re-spreads the rest
across the day.

**The 08:01 trap is gone.** `windowCloseAfter` read a one-minute window as
having no close, so a spread ran past it and a text rolled two days. With
under two minutes left the text now goes in what's left, the next morning
when the window is 08:00 to 08:01.

**How to check.** On a weekend or a day off, the outbox
(`GET /api/offers/automations/conversation`) shows no machine text with a
`sendAt` that day, and the broker log has no `scheduler: auto-sent` line
for a machine kind.

### Rows that were never a decision (2026-09-18)

Read off Today the day before a week away; three kinds of row the machine made
for itself:

- **A check-in that re-quoted an old price.** The `passed_checkin` prompt said
  "you may mention the number we offered (it's in the offer book)". A passed
  offer's number is not in the book, so the gate held every one, five in a
  day. The prompt now names no number at all ("where we were"): an August
  price said again in September recommits us to it.
  **2026-10-08:** it no longer asks about the house at all. An agent got
  seven texts in a month asking whether 163rd had closed, but his seller had
  taken another offer in August. Matt: "we don't know what happened to
  specific properties and often they get sold. When we check in, just ask
  about any other distressed properties, off market or not, in a personable,
  professional, even slightly funny way."
  - **The ask.** The prompt says the old house is NOT the subject. It asks
    whether other houses that need work, on the market or off, have come
    across their desk. `CHECKIN_PERSONALITY` covers the passed check-in and
    `agent_pulse`.
  - **The gate.** `namesHouse` checks for the house number (3+ digits) or
    the street word. A draft that names it fails the gate, is redrafted once
    with the reason, and is dropped with a timeline note if it still names
    it. A relisted house is exempt, because there the house is the news.
  - **The aside.** A passed house's line on a live offer's nudge now says
    "if anything else that needs work crosses your desk, on or off market,
    we'd love a look" and names no house.
- **Nothing to say back.** "That was an auto dial" is small talk with an empty
  reply. With no actions no draft is saved; with a routing tag stamped on the
  way a row was saved and waited. Now it closes itself (`dismissed`, flag
  "nothing to say back — not sent", which the coach reads as the machine's and
  not a person's). A suggested action still keeps the row.
- **A check-in on a house WE walked from.** Two ways an offer dies by a
  decision (`shared/offer-status.js`): `passed` is theirs and keeps its
  check-in ladder (every ten days: would the seller come closer?). `we_passed`
  is ours, and it ends the chasing — Matt, 2026-09-22, the Medina thread:
  the ladder had asked whether the seller moved, the agent asked for best and
  final, and the bot promised a number. Now marking `we_passed` (single or
  bulk) dismisses every open text the machine started about that house
  (`stopMachineTextsForOffer`, flag "we passed on … — not sent"; replies to
  something they said are left alone), the auto-send path refuses one that
  slipped through, and the offer book marks the house "WE WALKED AWAY" with a
  `WE PASSED` rule in the agent prompt: no chasing, no number, a new number
  from them is `needsHuman`. The passed-offer ladder and the price watch never
  read `we_passed` to begin with.
- **A ladder drafting someone who had asked off.** An agent wrote "take me off
  your list" on 8/18, before the bot, and carried no tag. `optOutInTranscript`
  (shared/conversation-ai.js) reads THEIR lines of the thread; anything the
  machine starts (`startProactive`) stands down before the model is called:
  "they asked to be left alone on <date> — nothing is drafted". It reads the
  same footers and exemptions as `detectOptOut` ("Stop by the open house" is
  not an opt-out; since 2026-11-09). It tags nobody: a false positive costs
  one nudge, not a contact. An answer to
  something they send is not this path.

### The nightly coach (2026-09-17)

The bot used to get better only when Matt noticed a bad reply and said so in a coding session. The coach closes that loop. An hour after the audit (8pm Pacific by default) it reads what a person did with the day's drafts and **proposes** what the bot should learn. It never applies anything; Today's "Learned last night" card is where a person answers.

- **What it reads** (`shared/coach.js` `gatherSignals`): drafts sent edited (the bot's words beside yours), drafts a person dismissed or held, threads you answered yourself, gate reasons seen twice or more, intents you keep rewriting (under 70% as written over the graduation window), the audit's errors, and the night's `app_errors`. A draft the machine binned (dead deal, unsubscribed, you got there first) is not a verdict on the words and is left out.
- **The why**: Dismiss, and Send on an edited draft, take an optional one-tap reason (`DRAFT_FEEDBACK` in `shared/conversation-ai.js`), kept on the draft as `feedback { code, note, at }`.
- **One model call a night, none on a quiet one.** Nothing edited, dismissed or broken means no call.
- **Four kinds of proposal**: a voice `example` (your edit, verbatim), a house `rule`, a standing `instruction` for one party, or a `code_gap`.
- **What it may not touch** (`validateProposal`, enforced in code, not asked of the model): anything naming an amount or a percentage, fees, assignment, earnest money, what the bot may commit to, auto-send, the counter band. Also dropped: a proposal with no draft of yours behind it, one citing draft ids it wasn't shown, one carrying a phone, email or street address, one the prompt already says, one that would overflow a cap. Six a night at most. A rejected lesson is not proposed again for 30 days.
- **Apply / Revert**: Apply writes through `saveConversationConfig` (the same save the config page uses) and keeps an `undo` on the proposal. Revert removes exactly what Apply added, so a rule you wrote by hand in between survives.
- **Try it first**: drafts the evidence messages with and without the proposal, beside what you sent. Drafted cold (no contact, no thread, no deal book) because the live thread now holds your answer. Voice, not numbers. Up to 3 drafts, two model calls each, only on a press.
- **Did it help**: each applied proposal carries a scorecard, as-written % for its party and intent over the 14 days before and since. It reports "worth a look"; it never reverts on its own.
- **Code gaps** are filed, not applied: "File for a fix" opens a GitHub issue labelled `coach` (Settings → Connections → GitHub: `githubRepo`, `githubToken`, fine-grained, Issues read/write on this repo only). `issueFor` cuts names to first names and removes phones, emails and street addresses; the issue carries draft ids, not thread text. The scheduled coding agent (`.claude/coach-agent.md`) takes one issue a run, writes a failing test, fixes it and opens a PR. It never merges. It has repo access and no app secrets.

Switch: Automation → Bot replies → Advanced → Nightly coach (`conversationAi.coach { enabled, hour }`). **Off by default.** The autonomy dial does not touch it, since it sends nothing. Routes: `GET /api/dashboard/coach`, `POST /api/dashboard/coach/run { dryRun }`, `POST /api/dashboard/coach/:id/{apply,reject,revert,file,preview}`. State: table `coach_proposals`; run state on `job_cursors` name `coach` (the audit's gate: cursor written before the run, stale run retried, 3 tries a night). `coachedThrough` on the cursor is the bookmark, so a missed night is read the next one (72h at most).

### Reviewed lessons in the next draft (2026-12-12)

The coach was the only way a correction reached a later reply, and it was
never run. Automation → Bot replies → Advanced → **Learn from your corrections**
(`conversationAi.learnFromReviews.enabled`, **off** by default) puts up to 3
past corrections in the prompt when someone writes the same kind of text. It
makes no model call of its own.

- **What counts as reviewed** (`shared/reviewed-lessons.js`): a draft Matt
  edited and sent, a note on a draft's wording, and saved examples past the 12
  every prompt already carries. The last 180 days. A text he typed in GHL is
  not one: it is kept on the draft it answered (`answeredWith`) for the
  coach, which proposes, and he applies.
- **What never becomes a lesson**: amounts, clock times, addresses, contact
  details, links, fees, promises and commitments. A lesson shows how he said
  it, not what to offer. The gates read the new draft exactly as before.
- **Four lanes that never mix** (`shared/draft-lane.js`): agents, investors,
  homeowners on a luxury lot, and builders. A draft whose lane can't be told
  teaches nobody. The coach can't move a lesson across lanes either, and for
  owners and builders it may propose only examples and code gaps.
- Each draft keeps `lane` and `learnedFrom` (the lesson ids), so what a lesson
  did can be counted.

### Teaching the bot from Today (2026-09-22)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

Every row on Today is a place the bot stopped and a person had to act. Matt
asked to say, on each one, what the bot should have done instead, and to
have that feed the coach. **Teach it** on every row — drafts, "From last
night", held underwrites, owed numbers, timers, pulse checks — opens four
chips and a note (300 chars): *Should have replied itself · Should have
taken an action · Wrong read of the message · Right to hand it to me*. It is
separate from resolving the row: saving changes nothing about the row, and
the draft chips ("What was wrong with it?") stay where they were. The row then
reads "noted · <category>"; a second save is a newer verdict.

- **Where it lives.** One `contact_events` row of type `row_feedback` per
  save (`shared/row-feedback.js`; the write is `ghl-broker/row-feedback.js`
  `recordRowFeedback`). `data` carries the row id and kind, the category and
  note, and — read from the draft on the broker, never from the client —
  what they said, what the bot wrote, the party and the intent. Newest per
  row wins (`latestRowFeedback`). A row with no contact (a blast) is filed
  under the sentinel contact `_today`, so no profile is made up. Draft rows
  are keyed `draft:<draftId>`; every other row by its pipeline id.
- **Routes.** `POST /api/dashboard/feedback` writes it; `GET
  /api/dashboard/pipeline` returns `rowFeedback` by row id and sets
  `feedback` on each action.
- **What the coach does with it.** `gatherSignals` shows the model
  `rowFeedback` (the three learnable categories, each with an `fb:<eventId>`
  it may cite, plus the draft id behind it) and `counterEvidence` ("Right to
  hand it to me", no id: nothing may be built on it). Per category: should
  have replied → an instruction or rule, unless a gate or a person's-call rule
  held it, which is a `code_gap`; should have acted → a `code_gap` naming the
  action; wrong read → an example or a rule. A night with only feedback is not
  a quiet night. `HANDS_OFF` was tightened at the same time: a rule naming
  never-auto, guarded-auto, the gates, "bypass" or "without review" is dropped
  — the bot is never talked around its own gates by a rule.
- **What is never done.** Nothing is applied on its own (Apply on the Learned
  card, Matt's 2026-09-17 decision); no new send or spend switch; the note is
  never logged and never leaves the app unscrubbed (issues carry ids and a
  scrubbed `why`); the row's title (a name and a street) is kept in `data`
  and not shown to the model.

### Today's work pane (2026-09-23)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

> The pane is the same on the Desk (2026-10-02), with two additions: a Call
> row's **call card** under the heading (goal, ours vs theirs, the opener,
> Call in GHL, the no-answer chips, and on a counter Hold / Meet / Walk away),
> and **Also on …** — the person's other reasons, each with its own buttons.

Today used to be a long list with a different look per row kind: drafts had
the outbox row, promises had op buttons, questions had the answer box,
"Teach it" hid behind a link, and the offer, the thread and the coach's
lessons were each somewhere else. Matt asked for one surface per row with
all of that visible at once, and an easy way to go to the next row.

**The layout** (`messaging-app/src/WorkView.jsx`, an inbox split):

- **The rail** (left, `WorkRail.jsx`): the queue in work order, which is Your call,
  Stuck, then The machine is on it (folded unless you are in it), and kind by
  kind inside each (`orderRows`, `messaging-app/src/work-queue.js`). It has a
  filter box. A tick marks a row you've taught.
- **The header**: what the row is, the person and the house, why it's here
  (`detail`, "Stuck because", "Next:"), and its own buttons. These are the same
  ops, confirms and toasts as before, now in `RowOps.jsx`. Since 2026-10-01
  (`PaneParts.jsx`, shared with the Offers split):
  - The person's **name opens their record** (the contact drawer). The Record
    button is gone — Matt didn't know what it was.
  - Under the name, **the strip** (`MomentStrip.jsx`): the house's last six
    moments, oldest first — priced, sent, nudges that went, their texts,
    counters, re-quotes, agreed, hot, calls, stop / pause / pace — each with a
    dot for who (them slate, us blue, the machine violet), then the next move
    ("next: nudge Thu", violet when it goes by itself, amber when it waits on
    you) and **History**. `GET /api/contacts/:id/timeline` (Contact record).
  - **Bot ▾** (`BotMenu.jsx`): its label is the state — Bot on (· less / more
    often), Bot stopped, Paused until Oct 15, and read-only Bot off in GHL
    (the stop-bot tag), Unsubscribed. Stop the bot on them, Pause 1 week /
    2 weeks / 1 month, Resume; Check in less / Normal pace / Check in more.
    See "Stop, pause and pace — one person". A stopped person's draft says
    "The bot is stopped on them — this waits for your Send."
  - **⋯**: Feedback for the bot (T), their record, Open in GHL.
- **Offer** (left, `OfferPanel.jsx`):
  - Our offer, asking, their counter, the agreed price, ARV and repairs.
  - The **all-in % of ARV**: (price + repairs) / ARV, green up to 70, amber up
    to 74, red above. That is the buyer ceiling from the 2026-09-10 post-mortem.
    It is shown at our number and at their counter.
  - What happened (sends, status changes), the offer PDF, how the machine
    priced it, the rehab scope, and their other offers.
  - A row with no offer says so and offers **Start one**.
- **Conversation** (right, `ConversationPanel.jsx`): the whole GHL thread
  (100 messages), refreshed every 30s. Under it is the reply box:
  - When the bot has an open draft for this person, the box is that draft
    (`DraftComposer`). Edits, Dismiss and Hold work as they do everywhere, so
    the coach still sees them.
  - A question the bot couldn't answer gets the answer box instead.
  - Otherwise it is a plain box (the hand reply, below).
  - **Feedback** (`PaneFeedback`, tucked): nothing shows until T or ⋯ opens
    it; a verdict saved before reads "noted · …" on one quiet line. Matt never
    used it (2026-10-01); the coach still learns from edits and dismissals.
- **Coach ideas**: a "Coach · N ideas" header button (`CoachIdeas.jsx`) when
  the nightly coach has open or applied proposals from this person's drafts
  or feedback. Apply and Reject work as on the Learned card; nothing applies
  itself.

**Keys:**

| Key | Does |
|---|---|
| J / ↓ | next row |
| K / ↑ | previous row |
| R | the reply box |
| T | feedback for the bot (opens the tucked control) |
| O | open the offer in the editor |
| D | dismiss the row |
| ⌘↵ | send (in the reply box) or save (in the feedback note) |
| ? | show the list |

Keys are ignored while typing, in a menu, or while the contact record is open.
The open row is kept in `?row=<id>`. When the row you're on is resolved, the
pane moves to the one after it ("Done — next: …"). The next row's offer,
thread, lessons and timeline are read ahead (`work-data.js`).

**Below laptop width:**

- The rail becomes a picker in the header.
- Offer and Conversation become two tabs.
- The KPI tiles are now a one-line strip; the group counts are on the rail.

**The same pane on Offers (2026-10-01).** Matt: getting context on an offer
took two or three pages — the offer window had no conversation, and its agent
name went out to GHL. Now a click on an offer row (not a draft — drafts still
open the editor, except one somebody is waiting on, which opens the split so the
thread sits beside the number; `opensInSplit`, 2026-12-10) opens **the split** (`OffersHistory.jsx`, `OfferRail.jsx`,
`OfferPane.jsx`, `offers-split.js`):

- The list shrinks to a **rail** of the rows it was showing, in its order:
  street, agent, our number, status, next step. The rail is frozen when it
  opens, so recording an outcome doesn't renumber it.
- Above it is one thin row, "‹ Back to list · Needs you · offer 3 of 21",
  with the ‹ › arrows at its end: the one way to step, at every width. The page's title, tabs, search and amber notice step aside (a red one stays),
  and the pane fills the window so the reply box is on screen
  (`offers-list.css`, 2026-12-16).
- The **pane** is Today's (`PaneParts.jsx`): the person and the house with
  the strip, Status · Bot · Edit offer · Call · Coach · ⋯, the offer on the
  left, the conversation and a reply box on the right (their open draft comes
  from `GET /automations/conversation?contact_id=`). Its own buttons:
  **Details** (the full offer window: documents,
  PSA, contract, assignment, net sheet) and **Send**.
- Keys: J/K walk the rail, R the reply box, T feedback, O the editor, Esc back
  to the list. Nothing fires while a window or menu is open over the page.
- The open offer is kept in `?offer=<id>` (not `?offer_id=`, the editor's
  deep link). Opened from a link, it opens on that offer's own tab. Back in the
  list, the row is scrolled into view.
- A status, a send or a Bot press re-reads that person's rows (with their next
  follow-up) rather than the whole book; a deal opens in the Deals view.

**The open offer's pane (2026-12-16 simplification).** What it leads with, and
the sentences before something starts, are pure rules in
`messaging-app/src/pane-model.js`:

- Under the name is **why it needs you**, the row's own `needsMatt` (the GHL
  card's read when the row has none), and when it passes by itself. One line,
  said once.
- **One main button.** A draft's is "Price this house", "Check the price" (a
  number worked out automatically) or "Review and send"; each opens the form,
  the only place a draft is priced and sent. A draft has no Edit offer and no
  number to type in the pane: it shows its saved ARV, repairs and asking, and
  "Not priced yet" or the price, "not sent". Anything else has "Send offer", or "Send
  terms" when they're waiting on the paper (`needsMatt.reason` writing_up,
  quotes_terms, paper_ask).
- **Mark under contract** is a button once they've said yes (the price is
  agreed, or the row needs you as a yes), and always in the status menu (it
  was "Accepted"). A yes on a house that went quiet or they passed on counts
  (No reply, They passed); one we passed on or that's gone never does
  (`saidYes` in `pane-model.js`). Everywhere it is (the pane, Details, the offer form, the
  bot's suggestion above the reply box) it asks first and says what starts
  (`UnderContract.jsx`): the deal,
  the buyers' texts (`dispoAutopilot.autoBlastOnPromote`), the agent's
  walkthrough text.
- **⋯** has Details, AI enrichment and, last and in red, **Delete this
  offer…**, which asks in the page. A draft's is in its form's header too,
  only while the row the form is on is still a bare draft (no letter, sends
  or deal): once Send makes it the offer, the header stops offering it. The
  broker deletes anything past a draft only when the caller says it means the
  offer (`DELETE /api/offers/:id?kind=offer`, which **Delete this offer…**
  sends); a draft's delete that reaches an offer gets a 409 (2026-12-16). A
  delete tells every open list and form (`offer-sync.js` `deleted`): the row
  leaves, and an open form stops saving so it can't write the draft back.
- The conversation scrolls in its own box and the **reply box stays at the
  bottom of the pane**, on a phone too. The page never jumps to the newest
  message.
- **A bot draft naming a number we've since changed** (a Re-quote, a hand
  re-price: the house's `revisions[].from` / `requotes[].from`) says so above
  Send: "This says $300,000, an old number of ours. Our offer is now
  $322,000." The first press of Send only shows that; the second sends the
  words as they are ("Send as written"). Text that also names our number
  now is left alone. Display only: the bot's draft, its gates and its own
  sends are unchanged (`replyGate` in `pane-model.js`).
- Send with sending switched off says "Sending is turned off, so nothing went
  out.", the send window's words.
- Their other houses: the first three and the open one, then "+N more".

**The hand reply** (`POST /api/contacts/:id/reply`, `ghl-broker/hand-reply.js`).
This is the one new send, for a person typing when the bot has nothing open.

- **Dry run unless `CARD_SENDS_ENABLED`**, like every send. SMS only, 1600
  characters at most.
- **The bot stands aside.** It dismisses the person's open drafts
  (`answeredBy: "you"`, "you answered it yourself") and writes a `hand_reply`
  event.
- **The brake.** `threadHealth` reads that event as `person_has_it` for three
  days, so the drivers, timers and audit leave the thread alone.
  `humanHasThread` already read a text that matches no sent draft as a person.
- **No words stored.** The event carries the GHL message id and a character
  count, never the words; nothing about the contact is logged. A failed GHL
  send writes nothing.

**Per-contact lessons.** `GET /api/dashboard/coach/contact/:contactId` returns
`{ canFile, proposals, taught }`. It uses `proposalsForContact` (shared/coach.js),
which matches draft ids and `fb:<eventId>`; only open and applied proposals
are returned, and applied ones carry their scorecard.

Also: a promise row is named after the agent (from their offer or their
drafts). It used to fall back to "An agent", because the name lookup only
knew buyers.

### Dismiss on any Today row (2026-09-28)

> **The screen is gone** (2026-10-20, "No Today: who owns what" below). The rules still run: they decide
> what reaches Offers → Needs you, GHL's calls and Slack. Read the screen parts as history.

Matt, on the 1415 2nd St closing row: some panes had nowhere to dismiss. Every
row's header now has **Dismiss** (key **D**), except drafts (the composer's
Dismiss bins the draft) and owed promises (their Dismiss asks why, for the coach).

- The row leaves the queue at once and the pane moves to the next row. The toast says
  "Dismissed — next: …" and has **Undo** for six seconds.
- The broker remembers it on the `todayDismissed` job cursor, keyed by row id with a
  fingerprint of kind, severity, title and detail, digits dropped
  (`shared/today-dismiss.js`). A row stays off Today until it says something new:
  "closes in 2d" becoming "in 1d" stays hidden, but "was due to close" or a new stage
  brings it back. Entries are forgotten after 30 days.
- Routes: `POST /api/dashboard/rows/dismiss { rowId, kind, severity, title, detail }`
  and `POST /api/dashboard/rows/restore { rowId }`. `/pipeline` drops dismissed rows,
  lowers the counts, and returns `dismissedCount`.
- Dismiss changes nothing about the deal, the offer or the thread. It only hides the row.

### Durable errors (2026-09-17)

Failures in the reply agent, proactive drafts, the underwriter, the 15-minute sweep and the coach used to live in Render's log or on an in-memory job a redeploy forgets. `recordError` (`ghl-broker/app-errors.js`) keeps them in `app_errors`, one row per distinct failure (fingerprint of area + message with ids and numbers flattened), counted. The message has phones and emails knocked out and the context is ids only. It never throws. The coach reads the night's rows; a repeated one becomes a `code_gap`.

Since 2026-11-09 two boot failures are durable too. A schema migration that fails (`ghl-broker/db.js` `migrate()` now returns `{ ok, error }`) is recorded under `db:migrate` for each location, so #machine hears it, and `GET /` shows `schema=failed` until a boot applies it. A broker that started again on the same commit (a crash, or a restart by hand) is on the `brokerBoot` cursor and posts once to #machine through the job-failed line; see "The tick" above. A boot pass that throws is recorded under `boot-pass`.

**2026-11-09.** GHL's error text carries the lookup URL, so an email arrived as `name%40host` and a number as `%2B1…`, which the scrubbers didn't see. Both scrubbers (`scrubMessage` here, `scrubForSlack` in `shared/slack-notify.js`) now decode `%40` and `%2B` and drop a URL's query string before they look for emails and phones. The console paths log the scrubbed text too: the tick (`tick.js`), the offers router's `fail()`, and the scheduler's auto-send failure (its log line and the draft's flag). Outreach warnings name no agent: an agent's key is their email or phone, so per-agent failures are counted ("workflow enrollment failed for 3 agents: …", `routes/outreach.js failureTally`), and the sweep scrubs the warning and error it keeps on its cursor. A row that comes back after three quiet days gets `reopened_at` (schema: `alter table app_errors add column if not exists reopened_at`), and Slack's `#machine` tells it again. A Gmail link that stops working is a row in area `gmail`.

### No longer available — a house that sold isn't anyone's pass (2026-10-02)

**Why.** "We passed" means we chose to walk away. "They passed" means the
seller said no, and it gets a check-in every ten days, because a house still
for sale can come back. A house the agent says sold or went pending is
neither. It was filed as one or the other. 4621 S Sheridan Ave ("That one is
already sold", 9/15) was read as a first no: the bot asked what the seller
would take, and the offer stayed open until the 9/29 cleanup. 2617 Cottage
Rd E's "already pending" was filed as their pass and got a check-in claimed
on 9/27. Matt: "we passed is like we intentionally said no".

**The status.** `unavailable`, shown as "No longer available"
(shared/offer-status.js). It counts as dead and is never open, revivable or
chased. It ranks lowest and carries no GHL tag, so a sold house never puts
the agent in a "they passed" workflow. The funnel counts it on its own
(`unavailable`, in "dead of sent"). The Offers column reads "No longer
available — no follow-up". The status menu sets it, one offer at a time (the bulk bar went with the table on 2026-12-16). The
agent check-in may name it as how a house ended ("it sold").

**Who sets it.**
- The nightly held-underwrite sweep, on `GONE_TEXT` (above).
- The reply agent, when the agent says the house is gone (`houseGone` in
  shared/held-underwrites.js). On a no it reads the loose words (pending,
  sold, under contract, off the market, no longer available, accepted another
  offer, withdrawn). Otherwise it needs the strict `OVER_PLAIN` wording that
  names the house. "Sold as is" and "a few went pending nearby" don't count.
  Calls never set it.
- When it fires, it injects `mark_offer_unavailable` and drops what a no
  wires (they passed, Tier 3). It never makes the first-no ask.
  `setOfferStatus` accepts `unavailable` from a reply because it's a fact the
  agent told us, not a decision. It lands on the live offer, or on a house
  they passed on whose check-in they're answering, never on a house we passed
  on. It stops whatever the machine had queued about the house. `we_passed`
  still can't be set by a reply.
- A person, from the status menu. That also stops queued
  machine texts. (The bulk bar that set several at once went on 2026-12-16.)

**Not changed.** The price watch's own "went pending/sold" read still writes
`listing_off_market` and stops check-ins; it doesn't set the status.

### The first text is an icebreaker — qualify before underwriting (2026-10-08)

Switch: `conversationAi.parties.agent.qualifyFirst.enabled` (default **off**).
Rules: `shared/flip-read.js`. Gate: `qualifyIcebreaker` in `ghl-broker/reply-agent.js`.

The house our first text opened with (the newest `outreach_sent`, the
workflow cohort's `outreach_enrolled`, or — since 2026-10-14 — a check-in
about a fresh listing of theirs, `agent_pulse_texted` with its `listingKey`)
is a way to start talking, not a lead. Matched by number and street, so a
check-in event that held the street alone still counts.
With the switch on, a reply about that house, before we have any offer on it, goes:

1. **Their words name real trouble → underwrite now**, as before. That covers
   foundation/structural, water/mold, fire, a hoarder, estate/probate,
   foreclosure, unlivable/gut, unfinished, or can't-finance. Two big-ticket
   items (roof, kitchen, baths, heating, electrical, plumbing,
   windows/siding) count too, as does one big item plus a reason to sell, or a
   rehab budget of their own of 50k or more. Negated or already-done items don't count.
2. **Anything vaguer → one text**, our question: big-ticket work or a refresh,
   and what's the seller's situation. There's no underwrite, no Tier 1 tag or
   workflow, and the subject event carries `qualifying: "ask"` so the app's
   Tier 1 leaves it out.
3. **Their answer to that still doesn't qualify → a polite pass** that asks
   for anything distressed on or off market (intent `investor_open`, Tier 2).
   Once we've passed, a later reply that still doesn't qualify gets a one-line
   close.

Their words are every line they've sent since the first text. A showing offer
("come take a look") on the icebreaker house gets the question, not "number
first". A house the agent brings up themselves underwrites right away, and so
does any house we already priced. The draft row carries `qualify: {stage, address, why}`.

**Houses the agent brings, screened too (2026-10-16).** Switch: `parties.agent.qualifyFirst.brought`, off by default.

Of 132 houses agents raised, 47 were real flips, but 51 the agent had already called cosmetic or turnkey. `qualifyBrought` (reply-agent.js) applies `broughtStep` (shared/flip-read.js) to a house that isn't the first-text one and that we have no offer or draft on:
- **Real trouble or their own work budget of 50k or more** → it runs (or is drafted in draft-only mode).
- **Off-market with the seller's number** → it runs, even if cosmetic (7034 S K St was an off-market cosmetic fixer at $250K and became a contract).
- **Cosmetic or turnkey in their words** (`saysCosmeticOnly`: light words and no big-ticket item named) → the pass, plus the ask for others.
- **Unclear** → our one question. Still unclear after it → it runs anyway: their own house is worth Matt's look.

Backtest on the 132 graded houses: no real flip or live house was passed. Most got the question first.

### Their first answer asks for a call (2026-10-15) — retired 2026-11-10

**Retired (Matt, 2026-11-10).** The bot never asks for a call now (see
"The bot never books, asks for or promises a call" below). The normaliser
keeps `parties.agent.callAsk.enabled` false whatever is saved
(`CALL_ASK_RETIRED`, `shared/call-words.js`), so a saved `true` can't bring
it back, and the reply agent never adds `CALL_ASK_LINE` or `withCallAsk`.
The first answer closes on the other-fixers ask alone, as it did with the
switch off. The call-ask texts (`FIXERS_CALL_ASKS`, `QUALIFY_ASKS_CALL`,
`QUALIFY_PASSES_CALL`) stay in the code for the record and are never picked;
the call gate holds a text that carries one anyway. What follows is how it
worked.

**Why.** The funnel review (485 threads): all 8 contracts from outreach
agents came after a phone call; agents who talked brought us houses 54% of
the time against 8%; only 15% of repliers ever talked.

**What it does** (`parties.agent.callAsk { enabled }`, **off** by default). An
agent's first answer to our first text (no text or call of ours since the
`outreach_sent`/`outreach_enrolled`), turnkey answers included, closes with
ONE question that asks for both other fixers and a quick call: "If you've got
other fixers on your radar, I'd love a quick 5-minute call this week, what
time works?" (`FIXERS_CALL_ASKS`, shared/flip-read.js). No day or time is
offered: no calendar is connected, so they pick. The model is told to (a
FIRST ANSWER line in the context); `withCallAsk` is the backstop when it
didn't, taking over a closing "anything else that needs work?" so the text
still asks one thing. The canned qualify question and pass have call
variants (`QUALIFY_ASKS_CALL`, `QUALIFY_PASSES_CALL`). Never on a call, never
when they brought a house of their own (that house is the lead), never on a
counter, yes, no, opt-out, or a reply asking for a call or a time, never to
someone who sounds annoyed, and only once: the send records `call_asked`
(and `fixers_asked` when the text asks for other houses).

**With the switch off,** the first answer still closes on the other-fixers
ask alone (`FIXERS_ASKS`, `withFixersAsk`), because the first text no longer
carries that line. Same rules: first answer only, not when they brought a
house of their own, not on a counter, yes, no or opt-out.

**A turnkey reply is a small call (`call_turnkey_week`).** The call list
dropped turnkey first replies on 2026-10-08. They're back for 7 days at score
50 (below a lead's 70): "what else are you working on?". Today's calls shows
them only when the day has room.

**Check:** with the switch on, a first answer's draft ends with the call ask;
the contact's timeline has `call_asked` once it's sent; when they answer with
a time it's a `scheduling` heads-up for you.

### Every house an agent names is kept, and a missing address is asked for (2026-10-13)

Rules: `shared/mentioned-houses.js`. Wiring: `runReply` in `ghl-broker/reply-agent.js`.
No switch. It sends only through the reply's existing auto-send rules.

An agent we'd passed on (the first-text house) wrote back with two more of
theirs: one on a street in town and a triplex, each with
an asking price. Neither had a house number. The
empty `propertyAddress` was read as the first-text house, the qualify step
had already passed on it, and the canned "keep me in mind" line went out.
Neither house was kept, and nothing asked where they were.

Now, on an agent text that reads as a lead (`HOUSE_LEAD_INTENTS`: deal_available,
new_property, investor_open, media, wants_call, scheduling):

- The draft lists every house they named in `houses` (`{address, sellerAsk, note}`).
  Streets the model missed are caught from their words (`streetMentions`).
  The first-text house and office addresses in a signature are left out.
- Each house becomes a `house_mentioned` event (`data.sellerAsk`, `data.note`,
  `data.needsAddress`), shown on the timeline as "they named a house".
- If they named any house that isn't the first-text one, the qualify step
  leaves the message alone.
- A house with no number:
  - **No underwrite.** That holds even when the model put the bare street in
    `propertyAddress`.
  - **The reply asks for the exact address of each one.** If the model's
    reply forgot to, the ask is added to the end.
  - **The address chase starts**, with a hint that names each house and its
    ask (`address_pending.data.houses`). The chase text asks for each house by name.
- The agent context lists "HOUSES THEY NAMED THAT WE DON'T HAVE AN ADDRESS
  FOR YET" (last 60 days) until the number or an offer on that street shows up.
- When several numbered houses come in one text, each house the model listed
  that has its street line in their own words gets its own `start_underwrite`
  (an `address` and `askingPrice` on the action). This happens only when the
  rule already starts one, and never for a house already in the offer book.

Still one chase per contact: an address landing for one house closes the
chase for the rest. The context block keeps the others in front of the bot.

#### Calls, houses with no street, and referrals (2026-10-14)

Reading 2,014 threads turned up three more leaks: a house named on a call was
never kept; a house named by town only ("some Stanwood houses", "I got one in
Medina, 2 in Stanwood") or by what it is ("two more parcels next to" a
listing, "he wants to sell his flips") was never asked about; and an agent who
pointed us at someone else ("contact <name> at John L Scott, she has one coming
up") got a thank-you and nothing more. Still no switch.

- **Calls.** The same capture runs on a call transcript. When GHL labels the
  sides (`THEM:` / `US:`), only their lines are read (`callWords`). A house in
  the model's `houses` counts only if their lines name its street or town
  (`saidIn`). A call's
  intent doesn't gate it, and houses already in their offer book are left out.
  The text after the call gets the address ask, and the address chase starts.
  `house_mentioned.data.heard` is `them`, `unlabelled` or `text`. With no
  speaker labels, our own words are mixed in. Those houses are kept and asked
  about, but **never underwritten**. On a labelled call, a numbered house
  in their lines can still get its own `start_underwrite`, as in a text.
- **No street at all** (`areaMentions`). The house is kept as a
  `house_mentioned` with `address: ""` and these fields:
  - `data.label`: how the ask names it ("the Stanwood houses").
  - `data.area`: the town, or "next to 5206 W Werner Rd".
  - `data.town`: the town when one was said.

  Two kinds count:
  - A town we know (the buyer-map list plus a few) after a "have / got /
    there's / listed" with "one", "another", a number or a house noun.
  - "a/some <Town> <house noun>" with a lead word nearby.

  The first-text house's town counts only with "another" or "more". A
  copula ("it's a Lacey rambler") never counts. Neither does a tapback
  quoting our text. Such a house stays on the context list until a numbered
  house in that town comes in from them. With no town ("his flips"), any
  numbered house closes it. "Federal Way" with no number is the town, not a
  street.
- **Referrals** (`referralMention`). These count:
  - "contact / call / text / reach out to / go through <Name> (at <Brokerage>)"
  - "<Name> at <Brokerage> has one"
  - "my partner/colleague <Name>" with a lead cue
  - "my husband's client wants to sell"
  - "my wholesale partner is looking for you"

  Each writes one `referral_mentioned` event per person named (`data.name`,
  `brokerage`, `relation`, `phone`, `phrase`). Only the agent's own words
  count: a text, or their side of a labelled call. That event raises a
  **`referral` row on Today** (`shared/call-list.js`): "Referral: <Name>
  (<brokerage>) — <agent> says they have one". The row shows their words, the
  phone if they gave one, and "mention <agent>". It lasts 21 days, or until
  you Dismiss it. **Nothing ever texts the person they named.** Reaching
  out is Matt's call.

Replay on the saved threads (5,210 agent texts, 362 call transcripts):

| Detector | Agent texts | Calls | False positives |
| --- | --- | --- | --- |
| `referralMention` | 7 | 0 | none clear; 2 are a partner holding details on a house already in play |
| `areaMentions` | 43 | 6 | 1, on a call: an agent's own project |

About four of the 43 texts gave the number in the next sentence. The model's
`houses` usually carries it, and a numbered house in the same town drops the
town-only one. Still missed on calls: "I'll have one up there", with the
town said by the other speaker, and a bare "he'll email other properties".

### Held underwrites — the nightly triage (2026-09-16)

"Underwrites that need a look" held 49 rows and Matt wasn't going to get to
them. Read against the conversations and the GHL stage, most weren't
decisions: test rows and dry runs; houses that had gone pending or turned out
turnkey; two-week-old holds the agent never wrote back on; and a dozen held
on thin comps or too few photos — things the agent could have told us, and in
three cases already had.

**What it is.** `shared/held-underwrites.js` `triageHeldUnderwrite` is the
verdict, pure, one held draft in. `ghl-broker/held-underwrites.js`
`sweepHeldUnderwrites` reads what it needs (the contact's offers, timeline,
drafts, GHL tags, opportunity stage) and carries it out. It rides on the
nightly audit — same run, same result, same card — and by hand from the
card's Run now (dry run first). `nightlyAudit.heldSweep: false` turns it off.

The verdicts, in order:

- **drop** (deleted): no address, a test address, a dry run; a newer draft or
  a priced offer already on the same house.
- **retire** (a status, a reason on the row, an `offer_*` event, a GHL note):
  they unsubscribed / bot-off tag / GHL opportunity lost or in a cold stage
  (Tier 3, passed on offer) → `we_passed`; the agent said the house is gone —
  pending, sold, under contract, off the market, no longer available,
  accepted another offer, withdrawn (`GONE_TEXT`) → `unavailable` (2026-10-02:
  2617 Cottage Rd E's "already pending" was filed as their pass, and a passed
  house gets a check-in every ten days); the seller said no, not interested,
  won't sell, or has other offers → `passed`, still for sale, so the check-in
  may bring it back; turnkey per the agent → `we_passed`;
  we told them we're passing on it — our sent reply on the house passes
  (`ourReplyPasses`) or the thread's qualify stamp says pass → `we_passed`
  (2026-10-14, Welfare Ave: a pass, then an underwrite held on the map, then
  "can you confirm the full address?" at 7pm);
  held **14 days** with no word → `we_passed`; we asked for their read
  **7 days** ago and heard nothing → `we_passed`. The `uw-needs-review` tag
  comes off once nothing of theirs is held.
  **Promised (2026-10-14).** Sometimes the sweep closes a house out by itself
  (stale, no answer, turnkey; `QUIET_PASS`) while we still owe that agent a
  number or the offer on it (`owedOnHouse`, shared/promise-owed.js), or while
  their last text about it was never answered. Then the verdict carries
  `passNote: "promised"`, and a `kind_pass` is drafted with `why: "promised"`.
  It owns that we owe them, says we're out with one honest reason
  (`passReasonInWords`, never the sweep's own "held 15 days"), and asks for
  the next fixer. It names no number. **Switch:
  `conversationAi.heldTriage.passOnRetire`, off by default.** When it's off,
  the draft is held for you. It shows on Today as a draft beside the
  `number_owed` row, and the audit never releases it. When it's on, it goes
  the way the other pass notes go (released by the audit). Retires that
  already tell them, or that we may not text (unsubscribed, bot-off, a GHL
  stage, "we told them we're passing"), get no second note.
  **Not a flip, in their words (2026-10-05).** Ryan Bowen texted "move in
  ready… certainly not a fix n flip", then "You should come take a look!",
  and "number first" underwrote 13814 214th St E anyway. `isTurnkeyReply` now
  reads everything they've said since our last text (`theirLatestWords`),
  and "not a fixer / fix n flip / flip / project" counts. On such a house
  no path starts an underwrite (number first, the rule's own, a new subject
  property). A showing offer on it gets "that one sounds more finished than
  what we buy… if something rough crosses your desk, I'd love a first look",
  filed investor_open. This reverses 9/14's "number first" for a house the
  agent calls finished; anything that might need work still gets the number.
  The sweep's `TURNKEY_TEXT` reads "move in ready" with a space and "not a
  fix n flip" too.
  2026-10-07: such a reply that names the house no longer runs the
  new-property rule (no tier-1 tag, no TIER 1 workflow), and the named house
  carries `notOurKind` — see **Tier 1 — GHL's stage, screened**.
  Their numbers are read by house, not by the full address key: Shelley
  Elenbaas' 100k (2026-09-21) was filed under the thread's "161st Court NE,
  Redmond, WA", the rerun looked under the listing's "161st Ct NE, Redmond,
  WA 98052", and the underwriter held again on the photo rule with our 16.5k
  scope. `propertyDossier` and the photo gate's `describedWork` match by
  `sameHouse` (street and city, ZIP optional).
- **rerun**: the holds are all ones the agent's numbers answer (value: thin or
  no comps, unknown sqft; work: too few photos, scope past the band) and the
  timeline has their ARV / rehab dated after the hold → `startUnderwrite`
  with `replaceOfferId` (the retry button's path); `agentNumbersRescue`
  prices it on their figures, bounded (value ≤125% of any list price we
  know — the listing's, the seller's ask on the timeline, or the message's;
  the cap used to read only the listing, so a park home with no live
  listing never rescued). Their value with no list price at all → yours.
  **Also a rerun (2026-10-14): a street the map couldn't place** ("couldn't
  locate 5413 Welfare Ave NE") that matches, by number and street, a full
  address we already hold for this agent (`knownAddressesFor` in
  auto-underwrite.js: their RentCast listings — `store.listContactListingAddresses`
  — our outreach hook, timeline events with a city, the book) re-runs on that
  address, and nobody is asked. The underwriter reads the same list before it
  ever holds. Agent check-ins now carry the listing's full address, so a reply
  to one starts with its city.
- **ask**: rescuable holds, the missing number(s) not on the timeline, the
  thread alive (they wrote within 21 days, or the hold is under 3 days) →
  one `take_ask` text asking for exactly the missing piece — "what's it worth
  fixed up" and/or "what would the work run" — no number of ours. Released by
  the audit like a nudge, sent at the next open minute. Never while a
  `promise_due` text from the last 3 days already asked. Their answer lands
  as an `agent_estimate`, the reply agent's own re-run rule
  (`rerunHeld`) or the next night's **rerun** finishes it.
  **One ask per agent at a time (2026-12-05 audit).** On 12-02 one agent
  got two asks about two houses two minutes apart, and twelve sibling asks
  were drafted and superseded. The sweep goes newest house first; once an
  ask about one of their houses is claimed, queued or sent, an ask about
  another of their houses waits, unclaimed, until they write back (or a week
  passes): "one ask at a time — we asked about … and are waiting on their
  answer" (`askOutElsewhere`, checked in `carryOutHeldVerdict`, so the
  promise driver's asks wait the same way).
- **wait**: asked under a week ago — nothing.
- **yours**: a structural flag, an address we couldn't place, a run that
  stopped early, their numbers that didn't clear it either.

Every ask and rerun is claimed first (`audit_action`, keyed on the hold or on
their newest number) so nothing starts twice. Dry run reports and touches
nothing. **A held draft a person published is not "needs a look"** any more
— the queue row is only for an unpublished draft (Erin Twedt's 20531 S
Danvers sat there a day after its number had been floated).

**Numbers we never sent, closed out (2026-10-16, ON at 10 days).** The audit
found six priced offers whose number never went out, some since August: the
Offers column said "Our number never went out — float or send it" ("the
float timer didn't send it") and they sat on Today for Matt for good. The
same nightly pass now closes them (`retireStaleUnsent`,
`ghl-broker/held-underwrites.js`; the verdict is `staleUnsent`,
`shared/stale-unsent.js`):
- **Which.** The house's current row, status new, a number on it, and nothing
  of ours ever in front of them: no letter that went, no `floatSentAt` (a
  number texted in a plain reply), no realm or take check, no nudge. It is
  `retireUnsentDays` past the day it was due out (the float timer's hours
  after it was priced, or a day for one made by hand; a re-quote restarts
  it). Not a deal, a held draft (the triage above has those), or a yes.
- **Never** while a person has the thread (a hand reply or a call), while a
  float you pressed is still waiting in the outbox, or within 14 days of a
  person's own work on the row: made by hand, revised, pinned, approved or
  published.
- **What it does.** `we_passed`, `statusNote` "never sent: closed after N
  days", `retired: {by: "stale-unsent", at, reason}` (the held sweep's own
  shape), an `offer_we_passed` timeline line, and any machine text still
  queued about it dismissed, as the status menu's "we passed" does. Nothing is
  texted and no GHL note is written. The agent is then nobody's offer and goes
  to the agent check-in (`offerOwner` reads a pass of ours as nothing coming).
  A second look never revives one (`numbersPass` skips sweep-retired rows).
- **Switch:** `conversationAi.parties.agent.followUp.retireUnsentDays`,
  default **10** — this one ships on, because it only closes our own stale
  rows and sends nothing. 0 turns it off; so does `nightlyAudit.heldSweep:
  false`.
- **Check:** the audit's Run now as a dry run lists them as "Numbers we never
  sent, closed out" (kind `stale_unsent`, `counts.byKind.stale_unsent`) with
  the days; a real run shows each under "Done on its own" as `close unsent
  (closed: never sent: closed after N days)`.

### Sounding like a person (the send layer)

Automation → Bot replies → What it may send → "When it sends on its own". Three things beyond the
delay band and the hours:

- **Intent-aware delay.** Quick intents (a question, a check-in, "send me
  details", a time) go in the quick band (45–180s default); slow ones (a
  new deal, a counter, a pass, "we want to buy") in the slow band
  (10–40 min); everything else in the default band. Whatever the band, a
  reply never leaves faster than it takes to type at four characters a
  second (`conversation-scheduler.js`).
- **Spread, not bursts.** What the machine *starts* — follow-up nudges, cold
  opens, blasts — lands somewhere in the first N hours of the day
  (`nudgeSpreadHours`, default 8), not all at the opening bell. The ticker
  also paces: at most 20 sends a tick, a couple of seconds apart with
  jitter, so two texts never leave in the same second and a 200-buyer
  blast takes the morning.
- **Weekends.** `replies_only` (default) answers what comes in and starts
  nothing until Monday; `all` treats Saturday like Tuesday; `none` sends
  nothing at all until Monday.

**One voice check on every machine text (2026-11-09).** Matt: check-ins have
to read like him, not like AI. The fixed templates said "desk" or "radar" in
40% of texts (Matt 0.9%), "on or off market" in 31%, "circling back" in 16%,
and preceded 47 of 61 agent opt-outs after a check-in; until now only two
outputs were checked after they were written. `shared/voice.js` is now the
one check, and the later check-in branches import its words (`VOICE_RULE`,
`TELLS`, `repeatsUs`, `openerKey`, `AI_COMPLAINT_RX`, `SENSITIVE_RX`).

- **What it holds (hard).** A dash (em, en or " - "), "!", an emoji; in a
  text a dollar sign, a link or a sign-off ("Thanks, Matt"); "hope you're
  doing well", "reach out", "touch base", "checking in", "following up",
  "circling back" (allowed once, in the one day-2 text that names their
  house), "I'd love", "happy to help", "keep me in mind", "I'm here if",
  "send it my way", "I'm all ears", "don't hesitate", "feel free", "quick
  question", "just wanted to", "value-add", "TLC", "I'm local", "always
  looking", "I'm an assistant", "my partner will", "our team will"; a
  stock opener (Got it, Understood, Perfect, Appreciate it, Good to know,
  Sounds good, Noted); "Hi," with no name after it in a text we start; a
  blank nobody filled; two questions in a text we start (the qualify ask
  is one); a check-in text over 200 characters, a text to someone who never
  wrote back over 160, a check-in email body over 120; and a repeat of one
  of our last 6 texts (the same text, a sentence sharing 70% of its words,
  or the same first three words as either of our last two; names and towns
  don't count). A phrase Matt uses once is spent when one of our last 3
  texts this month used the same group: desk/radar/plate, on or off
  market, off-market, ugly/rough, fixers, rather not fix, estates/rentals,
  retail buyers, the buyer-pulse apology. Soft (counted, never blocking):
  "came across your listing", corporate words, their name opening two texts
  running.
- **Where it runs.** (a) Drafting a text the machine starts
  (`evaluateReplyGates` `voice`, against the thread's last 6 lines of ours):
  a fixed text walks to the next variant along (`walkStandard`, no model
  call); a model draft is written once more, told the flags and "OUR LAST
  TEXT TO THEM SAID: …", then dropped with a timeline note (floats and first
  texts are kept for a person, as before). (b) A reply: a hard flag earns the
  one `redraftOnGate` rewrite; still tripping, it doesn't send itself and
  waits on the Desk. (c) The last look in `sendReplyDraft`: every machine
  text or email leaving by itself is read again against the live thread
  (texts) or the agent emails we sent (emails); a check-in that sat queued
  while another text of ours went and now repeats it waits for you with
  "held: reads like a machine: …". A refreshed deal text is held only for a
  blank left empty. A draft queued before the check existed answers only for
  a repeat. (d) The agent emails at queue (`ghl-broker/outreach-email.js`):
  one that repeats an email we sent them walks to the next; what still trips
  waits as a draft; the draft carries `voiceFlags`. (e) The nightly coach
  rejects an example or a rule that teaches a tell. (f) Automation → Agent texts and
  Bot replies show what it sees beside Matt's saved first
  texts, follow-ups, check-ins, emails, examples, rules and instructions.
- **Never blocking a person.** Matt pressing Send is Matt deciding. Matt's
  own saved texts (anything not equal to a shipped default, and the v1 texts
  a rollback restores) are flagged, never held or rewritten.
- **Settings.** `conversationAi.checkIns = { lint: true, pools: "v2" }`
  (Automation → Bot replies → How the bot writes → Texting rules). `lint` off stops the check everywhere.
  `pools` `"v1"` puts the Oct 17 check-ins, follow-ups and emails back in one
  field (`LEGACY_*` in `shared/standard-texts.js`, `shared/outreach-opener.js`,
  `shared/outreach-email.js`). Both only hold or reword, so they ship on.
- **The v2 texts.** Engaged check-in (10), cold check-in (10, their town
  when we know it), the fresh-listing check-ins (8 + 8, the listing named in
  passing, never judged), day 2 (8, each naming the house, one per agent by
  the contact id, `DAY_TWO_TEXTS`; follow-up 1 left as it ships is the pool,
  an edit sends his own to everyone), the recent-lister first text without
  "buy houses". The canned replies (the counter pass, the qualify asks and
  passes, the "closed" lines in turn, "Sounds too finished for me", the desk
  first line, "Thanks for the pics.", the package invite) are Matt's voice
  and end on the next-one question where a house closes. Our question and our
  pass on a house go in turn, the next wording for each one already sent
  them, so a second house never gets the first one's words (which the check
  would hold as a repeat). The counter hold's short line for a second counter
  is "We're still at N on <street> if anything changes on the seller's side."
  Follow-up 2 says nothing any day-2 text says, since it has no next one to
  walk to. A buyer's deal text has no dash in it. No first name: the greeting and ", {first}" come out
  ("Saw…", "…lately?"); a GHL name that is a role ("Agent", "Realtor") is no
  name; an ALL CAPS name reads as a name.
- **The emails.** Intro (8 bodies) and check-in (8 bodies, lowercase
  subjects), 50 to 85 characters, picked per agent, never "a couple of days
  ago". Both end "If you'd rather I didn't email, just reply and say so." and,
  when `outreachAutopilot.postalAddress` is set (it was beside the
  intro email; default empty), the address on its own line under it. Matt
  took the opt-out line off the check-ins on 10-20; this puts it back on
  both (CAN-SPAM), one line to drop if he says so. A stored copy of the 10-20
  emails reads as never changed.
- **The prompts.** Every machine-started text carries `VOICE_RULE` in place of
  each kind's own list. "We'd love a look" and the call offer stapled onto a
  check-in are gone. HUMAN's "never ask again whether anything else needs
  work" is for answers; a check-in exists to ask it, in new words.
- **The first reply.** When our first text already asked for their other
  fixers (`fixers_asked` at the send, or the thread for a GHL workflow's
  text), the first reply doesn't ask again; the fixers line is never stapled
  onto a reply that already asks something.
- **Watch in week one.** A false positive drops a machine text with a
  timeline note ("dropped, not sent: reads like a machine: …") or holds it on
  the Desk ("held: reads like a machine: …"); count them.

### Replies that read like a form (the 2026-12-28 voice audit)

Matt: the bot "needs to sound human, have some personality, humor", whoever it
is talking to. Read against 243 replies it sent in ten days: 4% carried a light
line, a third opened on a worn acknowledgement ("no worries", "makes sense",
"appreciate"), and the pair "what's the seller looking to get, and how soon do
they need to close?" is what one agent answered with "you are either 100%
committed to your script or you are good AI".

- **The scripted line gives way** (`keepsOwnWords`, `shared/flip-read.js`).
  The qualify step swapped in a fixed question or pass whatever the model
  wrote. The model's words now go when they already do that job: ask how rough
  the house is, or pass and ask for the next one, with no number promised. The
  stage, the underwrite hold and the gates are the same.
- **Stock openers come off** (`trimStockOpener`, `shared/voice.js`). "Sounds
  good, whenever you get to it" goes as "Whenever you get to it". The voice
  check then reads what is left, unchanged. More replies pass, so more go by
  themselves: 38 of 109 replies it caught in the audit window.
- **New tells, replies only:** their answer filed back ("485k noted", "Got the
  address"), the seller's price and timing asked in one text, and a claim to be
  a real person ("still real"). Each earns the one rewrite, then waits.
- **"You sound like AI" is heard in more words** (`AI_COMPLAINT_RX`): three out
  of three real ones went by it and the bot answered them. They wait for Matt.
- **Asked and answered** (`shared/asked-already.js`): "375k purchase" is a
  price, "close this coming week" is a timing, and something they said in the
  last 3 days counts even when we had never asked.
- **The prompt:** answer this text and not its category; no checklist; a
  holiday, an illness or a joke gets answered without a pitch behind it. The
  "more" personality level covers buyers and builders as well as agents. A
  homeowner gets warmth, and a joke only if they made one first.
- **How it sounded** (`shared/voice-score.js`): a line per party on Automation
  → Bot replies → History, counted on load from the drafts in the window. Counts
  only. The light-touch count is a word list, so read it as a trend.

### Phone calls as an inbound

A finished call runs the same pipeline a text does. Wiring, in GHL:

1. Turn on **call recording and transcription** for the numbers you use
   (Settings → Phone Numbers → the number → call recording + transcription).
   Without it there is nothing to read; the broker leaves a bare
   `call_summary` event saying so.
2. Nothing else. The broker **polls**: every 15 minutes it asks GHL for
   conversations that moved since its last look (`job_cursors` row `calls`)
   and reads every new call message through the intake — no workflow
   trigger needed. (The "Call Status" workflow trigger exists only for LC
   Phone numbers; if you have it, a workflow posting to
   `POST /api/offers/automations/call` with `x-underwrite-secret`,
   `location_id`, `contact_id` reads the call a few minutes sooner, and the
   per-call key makes the poller's second arrival a no-op.) Switch:
   `conversationAi.callIntake.enabled`, on with the bot.
3. The Private Integration needs `conversations/message.readonly` for the
   transcription endpoint (it already has it for call transcripts in the
   nightly sweep).

What happens (`ghl-broker/call-intake.js`): the broker answers 202, waits for
GHL's transcript (30s polls, up to ~10 minutes), then hands the transcript to
the reply pipeline as `inboundKind: "call"`. Party, record book, intent and
numbers are read from what THEY said; the actions fire as on a text (tier
tags → pipeline, an underwrite on an address they named, offer marks, a
booking under the calendar guard); profile facts are learned; a
`call_summary` event with the one-line summary lands on the timeline (key
`call:<messageId>`, so a workflow that fires twice reads the call once). The
draft is the text a person sends right after hanging up. It sends itself only
when **text after a call** (`call_followup`) is ticked on that party's
auto-send list *and* the intent read from the call is allowed — a counter
named on the phone still parks. "Stop" said in a call is a word, not an
opt-out. Calls under 40 transcript characters are recorded and skipped.
`GET /api/offers/automations/call` lists recent intake jobs.

**A call that didn't connect is an attempt (2026-10-02).** Before, a call that
rang out was a bare `call_summary`, and every reader took that as "they
answered": the nudge ladder re-anchored, the "they replied" chip lit, Reports
counted a reply. Now `connectedCall` (`shared/talked-to.js`) decides: a
status that says nobody picked up, or under 30 seconds with no transcript, or
a voicemail greeting under 40 characters, is a **`call_attempt`** event
(`data: { outcome: "no_answer" | "voicemail", direction, durationSec }`, key
`call:<messageId>`, no words). A long call GHL couldn't transcribe is still a
`call_summary`. The Desk's chips write the same event by hand through
`POST /api/contacts/:id/events {type: "call_attempt", outcome, callBackAt?}`
(`outcome` is `no_answer`, `voicemail` or `call_back`; a call back needs a date
inside 60 days). Expect Reports' "replied" counts to drop a little: our
missed calls no longer count. **Their** missed call (inbound) is both: a
`call_attempt` (key `call_attempt:<messageId>`, the Desk's "they called you")
and, as before, a bare `call_summary` so the ladders and the check-in still
see them reaching out — never read as a conversation. With no transcript the
call is read once more before deciding, in case its length landed late.

**A voicemail they leave is a missed call (2026-10-15).** Their inbound call
that nobody picked up, with a voicemail long enough to read (40+ characters),
used to go to the reply agent as if we'd talked: its `call_summary` read as a
conversation, so "they called you" never showed. Now call-intake writes the
inbound `call_attempt` first (`outcome: "voicemail"`, `leftMessage: true`, key
`call_attempt:<messageId>`), then hands the words to the reply agent with
`call.missed`. The reply agent's `call_summary` carries `missed: true`, which
`callEventConnected` never counts as talking (so it doesn't clear the call
row, and the 48-hour brake below doesn't fire). For an agent with a live
house, the text after it waits for you ("they called about … and left a
voicemail — call them back") and the Desk's `call_missed` row is one of
Today's calls. No switch: it only holds a text back. Check: the contact's
timeline shows the attempt with `leftMessage`, and the outbox row's reason
says to call them back.

**After a real call the machine stays off the thread for 48 hours**
(`CALL_HAS_IT_HOURS`, `shared/thread-health.js`): a connected `call_summary`
(transcribed, or logged by hand) makes the brake read `person_has_it` —
"you spoke on the phone" — so no nudge, float or push lands on top of the
conversation. The call's own follow-up text comes from the reply agent, not a
driver, and is not held by it; and a number promised **on** that call is still
sent by the promise driver (`via: "call"`, a promise made at or after the call).

### The bot never books, asks for or promises a call (Matt, 2026-11-10)

**Why.** Matt, 2026-11-10: "I think the bot actually booking calls has not
been helpful. It's up to me to really call the agent so let's not have those
scheduled calls." The audit behind it: since 10/23 the bot promised 27 calls
and 1 connected; since 10/15 it offered or confirmed 24 call slots and 4
connected. Matt picked the audit's option (a): the bot stops promising or
booking calls, says "call me whenever, or text here", and Matt gets a Slack
ping so he decides whether and when to call.

**What happens now** (`shared/call-words.js`, every party, no switch):

- **No booking.** The calendar is never read, no time is offered, nothing is
  booked (`BOOKING_RETIRED`). The normaliser saves
  `conversationAi.booking.enabled` as false whatever was saved, so prod's
  saved switch can't bring it back; the calendar id, name and other fields
  are kept as they were. `prepareBooking` returns nothing,
  `releaseUnderGuard` never releases under a calendar verdict, the autonomy
  dial's Full no longer switches booking on, and `bookAppointment` refuses
  ("booking calls is retired"). Appointments already on the GHL calendar are
  left alone. Nothing on the Bot replies page offers it.
- **No call ask.** `parties.agent.callAsk` is retired the same way (above).
- **The words.** Every prompt that told the bot to "say you'll go over it on
  a quick call", "Let me give you a quick call on that", "let me call you on
  that", "ask for a quick call today", "offer to walk them through it on a
  quick call" or "ask whether it's worth a quick call" now says to answer what
  it can and, where talking would help, "Call me whenever, or text here."
  (`CALL_INVITE`). `NO_CALL_RULE` is fixed beside the saved playbook in every
  reply prompt, so a saved playbook line can't bring a promise back.
  `needsHuman` is still set wherever it was: those still go to Matt. The
  second look asks whether the seller would take a look at our same number,
  not whether it's worth a call. A saved playbook is never rewritten: only
  the shipped starter changed (rule "Terms go on a call", the "two time
  slots" rule, example st-9 "Let me give you a quick call on that", and the
  HANDOFF line "give you a call if it makes sense"). If Matt saved any of
  those, his saved copy still says it, and the gate below holds what it
  produces until he edits it.
- **The gate behind the prompt.** A prompt-only rule has failed before.
  `callWordsFlags` (read by `evaluateReplyGates`, `callCheck`) holds a
  machine draft that promises a call ("I'll call you", "let me give you a
  quick call", "I'll give you a ring", "I'll call you back"), asks for or
  sets one up ("let's hop on a call", "worth a quick call?", "what time works
  for a call"), or offers a time to talk ("talk at 3", "does Thursday at 2
  work"). It never flags "call me whenever", "feel free to call", "call or
  text anytime", "talk soon", or their words in quotes. A buyer may still be
  invited to a deal's walkthrough window: for an investor a bare time only
  holds beside a call. The walkthrough reminder and follow-up name a time
  already set and skip the check. A held draft gets the usual one redraft
  told why, and since the prompt sets `needsHuman` exactly where it used to
  promise a call, that one redraft also runs on a `needsHuman` draft whose
  only flag is the call (`needsHuman` stays on it). Still promising after the
  redraft: the first draft waits for Matt. The flag only ever adds a hold.
- **When they ask for a call, or name a time, Matt gets one ping.** An agent
  or a buyer whose text reads as `wants_call`, `scheduling` or
  `wants_walkthrough`, or whose own words ask for a call ("call me", "can we
  talk", "give me a ring"; never "don't call me"), records a `call_wanted`
  event (data `{ intent, wants, when? }`, `when` being only the day or time
  words they used, `namedTime`). A voicemail counts; a call that connected
  doesn't (Matt was on it). One per person per Pacific day for each time
  named; a redraft of the same text is the same event. Slack's event sweep
  posts it to `#needs-matt` (stream `needsMatt`) as a post of its own with an
  @-mention: "@Matt Bryn wants a call about *77 Quillon Ct*. They named
  Thursday at 2. The bot didn't book or promise one: call when you choose,
  or text." First name only, the house, the time words: never a phone, an
  email or their message. A walkthrough reads "wants to see …".
- **The call list.** Unchanged, and still the path: a held reply whose
  intent is `wants_call` / `scheduling` / `wants_walkthrough` is an urgent
  call (`shared/desk.js`), so with `desk.ghlCalls` on it goes into GHL's
  Manual Actions within the tick, until 5pm. With the heads-up on for those
  intents (`notifyOnly`, the default) no reply is drafted; the nightly audit
  files the text as owed (`audit_owed` with the intent), which is an urgent
  call on the next list. The Slack ping is the same-moment signal either
  way.
- A call or scheduling reply that only the calendar used to release now
  follows the normal rules: `wants_call` and `scheduling` stay in
  `NEVER_AUTO`, so it waits for Matt. `GUARDED_AUTO` and the release rules
  are unchanged.

**Check:** text the bot "can you call me Thursday at 2?" as an agent: no
reply goes, the row reads "a wants call is yours to answer", the contact's
timeline has `call_wanted` with `when: "Thursday at 2"`, and `#needs-matt`
gets one post. A draft that says "let me give you a quick call" shows a
redraft (`redraftedFor` names the call) or waits with "needs a person: the
draft promises, asks for or sets a time for a call".

### Booking calls (the calendar as a guard) — retired 2026-11-10

Retired: see above, and its card is gone from the page. What follows is how it worked.

The "Booking calls" card. Pick a calendar (needs
`calendars.readonly` and `calendars/events.write` on the Private
Integration; a calendar id can be pasted without the list). When a message
sounds like scheduling — or we recently offered times — the broker reads the
calendar's free slots for the next N days, hands the model two or three of
them with exact labels ("Fri Sep 11 at 10:00am"), and the reply may name
ONLY those. The guard (`shared/booking.js`) checks every time the model says
it offered is on that list and appears verbatim in the text; when they pick
one, it checks it was one we offered and is still free, then `book_call`
runs and the appointment lands on the calendar with a `call_booked` event
and a note. A reply that confirms a booking the calendar refused is held.

"Wants a call", "scheduling" and "wants to walk it" stay locked on the
auto-send list; this is the one door through that lock, and it opens per
message, exactly like the counter band. Both guards now actually release:
the gate used to trip "a counter is a person's call" before the release
code ran, so the band could never open in production — fixed alongside
this (`evaluateReplyGates` now names the lock apart from the other gates).

### The offer sends itself

Two doors, both shut by default.

**On realm-yes.** The starter's `realm_yes` rule now carries a `send_offer`
action beside the tag and the note. It has its own mode: **ask** (the row
shows "Send the formal offer" as a one-click action, and it also appears in
the Pipeline queue under "One click from you") or **send it on its own**
(the documents go the moment the intent is read with confidence). Channels
and documents are set on the action (text with the letter image + PDF by
default). The rule's mode is a ceiling — an action can never run inside an
ask rule. Behind it is the same function the Send button uses, so the
lifecycle, the `sends` record and the status advance are identical; an offer
that already went out is reported, not re-sent.

**Right away.** Automation → Bot replies → What it may send → Playbooks → Listing
agents → "Send the written offer right away" ("Send the offer after a clean
underwrite" until 2026-12-16; `sendOffer.onClearUnderwrite`). With automatic
pricing off it only applies to a house you priced and handed over with **Let the
bot send it**; the grade A and B letters wait for automatic pricing, and the page
says so. With it on: when an auto-underwrite finishes with status `new` (every gate
passed — a gate-held DRAFT never qualifies), the agent has replied to us at
least once, and the clock is inside the auto-send hours, the documents go by
the playbook's channels with no realm check. Otherwise the usual float
drafts. Needs `CARD_SENDS_ENABLED`; a note is left on the contact.

Both write an `offer_sent` event with `data.by` = `conversation` or
`underwrite`, so the funnel can tell a machine send from a person's.

**The agent page rides along.** An unattended send has no operator to tick
"include the link", so the send builds the agent-facing offer page itself (the
modal's defaults — breakdown off, note prefilled) if the offer has none, and
puts its `/o/<token>` link at the end of the text and in the email body. A page
the operator *revoked* is left switched off and no link goes out; a page that
won't build never blocks the paper. A send that carries the operator's own
message is untouched — SendModal already appends the link there, and unticking
that box is a decision the server must not undo.

### Texts the carriers block (Error 30007, 2026-10-02)

Matt's screenshot: "Jeff, noticed your listing at 1515 Lombard Ave has been
sitting a while. I'm a local investor buying houses as-is, no repairs needed.
Would the seller consider a cash offer?" — Error 30007, "Message blocked due
to carrier policies". Fourteen days of outbound SMS (2,776, one number) read
from GHL, by what they said:

- check-ins and openers that pitched "as-is cash offer / I buy houses / local
  investor": blocked 53% to agents who had never written back, 26% to ones who
  had ("no repairs" 60%, "cash" 38%, "as-is" 24%, "investor" 21%);
- deal texts with the package link: 32% cold, 9% warm; the same texts
  without a link, 0 of 121. Blocks started 9/29, the day after the package
  link went into deal texts;
- buyer check-ins saying "a Seattle investor who wholesales…": 13% cold;
- everything else the app sent (replies, floats, nudges): 0.6%; the GHL
  workflow's own opener (a plain question about the listing): 0.1%.

It is wording and links, not the number's registration. What changed:

- **The prompts** for the four texts that introduce us
  (`CARRIER_CHECKED_KINDS`: outreach_open, outreach_nudge, agent_pulse,
  buyer_pulse) ask about the house in plain words ("is it a bit of a
  project?") and say who we are without "investor" or "wholesale", and carry
  `CARRIER_RULE` (shared/carrier-words.js): never cash, cash offer, as-is,
  investor, buy houses, no repairs, quick close, wholesale or a link.
- **One rewrite, then a hold.** A draft of those kinds that still says any of
  them (`carrierFlags`) is drafted once more with the words named
  (`writeAgainWithoutCarrierWords`, `outbound.avoid`); the rewrite is kept
  only if it says fewer. `evaluateReplyGates({ carrierCheck })` flags what's
  left, so it waits for a person instead of going. Floats and replies to
  someone mid-conversation are not checked — they went through.
- **The letter's text** says neither "cash" nor "as-is" (the attached letter
  carries the terms) and carries no link when the email is going too: the
  comps page link rides in the email, and the text says "The comps and
  numbers are in your email."
- **Deal texts** (`dispoAutopilot.blastLink`, Automation → Buyer texts → Setup → "The
  package link in a deal text"): `"on_reply"` sends the deal without the link
  — ending "Happy to send photos and numbers." or "Want the details?" — and no
  invite is minted (the draft carries `blastWithoutLink`). When the buyer
  answers that text with interest, a question, a walkthrough ask, a status
  check or price pushback, within 30 days and before any link has gone, the
  reply agent sends the package link for THAT deal (`linkOwed`,
  `send_dataroom_invite` with `addressHint`), whatever the buy-box guard
  says; a pass gets nothing. Emailed deals always carry the link. Default
  `"always"`.
- `OUR_OFFER_TEXT_RX` also knows the for-the-record letter ("sending our
  written offer on …"), so the thread reader never takes it for a person.

**Buyer texts (2026-10-15).** October's buyer texts: 74 of 678 blocked
(10.9%), all of them cold deal texts ("it's Matt, a local investor… under
contract…") and walkthrough invites with a price; buyer check-ins went
through. What changed, no switch (these only hold more):

- `CARRIER_CHECKED_KINDS` also covers the buyer follow-ups and walkthrough
  texts: `blast_nudge`, `dataroom_nudge`, `deal_followup`, `showing_reminder`,
  `showing_followup`. Same rule, one rewrite, then the gate holds it.
- The county-records intro (dispo-autopilot.js `countyIntro`) says "I'm
  Matt, I fix up houses locally", not "a local investor".
- The operator's line in a deal text (`blastNote`, from the package headline
  or the wave's own line) is left out whole when it says a carrier word
  ("cash only, sold as-is").
- **Send-time backstop** (`sendReplyDraft`, `BUYER_CARRIER_KINDS`): a deal,
  walkthrough or buyer follow-up text going by itself that still says a
  carrier word after the send-time rewrite goes back to Draft with
  `held: carriers block texts like this — it says "…" — not sent`. A link
  only counts to a buyer who has never written back (`investors.doc.lastRepliedAt`),
  so with `blastLink: "always"` a cold buyer's deal text waits for your Send
  (the minted invite is revoked; your Send mints a fresh one). Live is
  `"on_reply"`, so a deal text carries no link and goes. Your Send is never held.
- Check: the Outbox's Draft rows with that flag; or `carrierFlags(text)` on a
  blast preview's rows (`POST /api/dispo/blast` with `dryRun`, the default).

To re-run the measurement: page `searchConversations` for the window, read
each conversation's messages, and group outbound `TYPE_SMS` by the `Error
NNNNN` in `error` — read gently (two at a time, back off on 429), the broker
shares GHL's rate limit.

#### The offer text, one set of words (2026-11-09)

The server dropped "cash, as-is" on 10-02, but the app's Send box kept
"$525,000 cash, as-is" with an em dash. From 9-20 to 11-03, 13 of the 67
offer texts that said it were blocked (19%), so those agents never got our
number. Of the 9 without "cash", 1 was blocked.

- **One module.** `shared/offer-send-text.js` `offerSendText` writes the
  Send box's starting text (`SendModal.jsx` `defaultSendMessage`) and the
  server's fallback when nothing is handed in (`sendOfferDocs`). It reads:
  "Hi Dana, here's our letter of intent on 4417 Somerset Ln: 525k, close on
  your timeline. Letter's attached. If the seller's open to it, could you
  write it up on NWMLS forms and represent us?" With no first name it opens
  "Here's our letter of intent on…". An Oregon house says OREF forms. The
  rules: no "cash", no "as-is", no dash, no "$", the street not the full
  address, and money as "525k" (round thousands under a million) or
  "451,750" (anything else; "1.25M" doesn't read back as our number). How we
  got the number rides after "Letter's attached." when it's on. A number
  nobody approved (`numberApproved`) ends "Let me know what the seller
  thinks." instead of the write-up ask, as before.
- **For the record.** `forRecordText` is the letter after a quiet float or
  with the reply to a no: "Hi Dana, sending our written offer on 12 Elm St
  over so you have it on file: 300k, close on your timeline. Letter's
  attached." It ends "Happy to answer any questions." when nobody approved
  the number.
- **The readers still know it.** Both keep "here's our letter of intent on"
  and "sending our written offer on", so `OUR_OFFER_TEXT_RX` (our own echo,
  the thread reader) and `OFFER_DOC_TEXT_RX` (the current-offer readers)
  match. `shared/offer-send-text.test.mjs` pins both and `carrierFlags`.
- **Text you type is yours.** The Send box starts from these words and
  sends what you leave there.
- **Two prompts.** `price_drop` and a relisted `passed_checkin` ask whether
  the seller would look at "an offer closer to where we were", not "a cash,
  as-is offer".
- **The all-cash gate** (`claimsAllCash`, `evaluateReplyGates`) also holds a
  draft that says "with cash" within 30 characters of a close window ("we buy
  with cash, 10-14 day closes"), or that promises a close sooner than
  `writeUp.closeDaysMin` days (10 by default), as in "we can close in 7
  days" or "within a week". A question, or a sentence with no "we" or "I" in
  it, promises nothing. This only adds holds.

Waits for Matt, not built: the email subject "Cash offer — {address}", the
email body's "Please find … attached —", the letter's financing row "Funded
with cash or private loan", and the net sheet's "Our cash offer". The
memory says the letters are his call.

The seller's net, on the agent page ("What the seller nets",
`ghl-broker/offer-page.js`) and in the Net sheet's draft message
(`NetSheetModal.jsx`), now says it is before excise tax and closing costs.
Nothing in the math takes off WA excise tax yet, so the net runs about 6k
high on a 300k offer (audit UWM-16). The wording changed and the math did
not. That draft message is pasted to the agent, often as a text, so it now
opens the way the offer text does ("Hi Dana, here's our letter of intent on
27 Wrenfield Ct: 412k, close on your timeline. Letter's attached."), with no
"as-is" and no dash.

### Texts that never arrived (2026-11, off until switched on)

The 11-09 audit: nothing read a send's status back. Since 10-01, 22 of our
answers to someone who had just written never arrived (two on 11-09, both to
someone asking who we were), and 160 machine texts went to 104 numbers that had already
come back dead. `ghl-broker/delivery-watch.js` reads it back. Pure rules:
`shared/delivery.js`.

- **Switch:** `conversationAi.deliveryWatch.enabled` (Automation → Bot
  replies → Advanced → Delivery check). Ships off. Off, nothing is read and
  nothing below happens. It reads GHL and the store; it never sends.
- **When:** on the 15-minute tick, a run every two hours (cursor
  `deliveryWatch` in `job_cursors`, written before the run; a run a deploy
  killed is retried once it is 30 minutes stale; a failed run after 20
  minutes; at most 12 tries a Pacific day). The switchboard lists it as
  "Delivery check (only while on)".
- **What it reads:** sent drafts with a `ghlMessageId`, sent 2 to 26 hours ago,
  with no verdict yet (`store.listSentDraftsBetween`, both backends), at most
  100 a run, 300 ms apart, one `GET /conversations/messages/{id}` each
  (`ghl.js getMessage`). A message still pending, or a read that failed, is
  looked at again next run; one GHL has no record of (404) is marked
  `unknown` and left.
- **What it writes:** the verdict on the draft as `delivery { status, code,
  checkedAt }`. A failure is a `send_failed` contact event (deduped on the
  message id) with `code`, `class` (`carrier_block` 30007, `dead_number`
  30005/30006, `unreachable` 30003, `limit` 30022/30023, `email_policy`,
  `other`), `kind`, `channel`, `draftId`, `answer`. Codes and ids only.
- **A failed answer** (a reply to their own text, `answersInbound`): one Slack
  `#machine` line a contact a day, first name and street only ("Our answer to
  Robin on 12 Alder Ln never arrived (the carrier blocked it). Call or
  email."), and for an agent a Needs Matt card (row kind `undelivered`, kind
  `paper`: "Your answer on <street> didn't reach them (<why>): call or
  email"). The card stays until a hand text, a call, an email or a new text
  from them (a text summary with their words in it; the one a check-in of
  ours writes doesn't count), or 7 days. Needs Matt reads it in two light
  steps: the week's `send_failed` events, then only those agents' timelines
  (at most 50 a run). The answer is never resent by the machine.
- **The nightly audit** (shared/conversation-audit.js) no longer counts a
  sent draft the check read back as failed (`deliveryFailed`) as our answer:
  the thread is a "Texts we never answered" row with no action ("our answer
  never arrived (the carrier blocked it): call or email"), and the morning's
  row stays until a reply that arrived, a hand text or a call (the sent
  draft is in the row's evidence as `sentDraftId`, not its `draftId`: a row
  naming a draft that is no longer open steps aside in `stillOwed`). It never
  redrafts or resends it.
- **A dead number** (`numberDead`: one 30005 or 30006, or two 30003s, because
  30003 is sometimes temporary): nothing the machine starts is texted to them.
  The agent check-in's plan counts them as stopped ("their number came back
  dead", since 2026-12-05), so they are no longer claimed every day.
  `startProactive` and `runProactive` stand down (`handsOffReason` with
  `deadNumber`), and a scheduled machine text or deal text is dismissed at
  send with "their number came back dead — not sent" (a float you pressed
  that was set to go by itself is one too, as with a bot stop: its kind is
  one the machine starts). Any other text going by itself (a walkthrough
  ask, say) goes back to the outbox to wait for your Send. Email still goes, and an answer to a new text
  from them still drafts and sends. A buyer's GHL record also gets the tag
  `phone-dead` (`BLOCK_TAG_RX` in shared/buyer-pulse.js), and so does their
  row in the buyer book straight away, so no pulse and no deal picks them.
  A text of ours that reaches a dead number after all (an answer, or a send
  of yours) writes `phone_ok`: the strikes before it stop counting and the
  tag comes off.
- **One retry of a blocked deal text** (`dispoAutopilot.retryBlocked`,
  Automation → Buyer texts → Setup; ships off, and does nothing while the delivery check
  is off): a `blast_open` or `blast_nudge` the
  carrier blocked (30007) is drafted once more, per buyer per deal (claim
  `send_retried`, dedupe `retry:<offerId>:<contactId>`), as the same text
  without its link (`outbound.noLink`, which the send-time rewrite in
  blast-refresh.js honours), or the cold deal text for a buyer who never
  wrote back once `dispoAutopilot.coldDealText` exists. It is scheduled only if
  the first one went by itself and the same switches (CARD_SENDS_ENABLED,
  DISPO_BLASTS_ENABLED, the investor auto-send list, and for a `blast_nudge`
  texts on the auto-send channels) still allow it; otherwise
  it waits for your Send. A retry that is blocked again is never retried.
- **Check:** `GET /api/dashboard/line` lists the job, when it last ran and
  whether that run failed; the run's counts (checked, delivered, failed by
  class, unknown, answers, dead, tagged, retried) are `last` on its `deliveryWatch`
  cursor; a contact's timeline shows "our message didn't arrive"; the Outbox's
  dismissed rows say "their number came back dead".
- `getUnansweredInbound` (ghl.js) skips an outbound GHL marked failed or
  undelivered, so when the audit redrafts a thread it reads every text under
  a blocked send (one of Matt's typed in GHL too), not only the newest.

### A lane that gets blocked pauses itself (2026-11-23, ON by default)

The 11-23 audit (AH-4): every machine lane texts from the one business
number, and nothing stopped a lane when the carrier started blocking it. The
first 49 lot-owner texts on 11-23 had 15 carrier blocks (30007) before the
wording changed, and the delivery check above only reads sends 2 to 26 hours
old, so on a 6-hour spread most of a day had gone before anyone saw it. A
number the carriers keep blocking, or a STOP rate that jumps, puts every lane
on that number at risk, agents' answers included.
`ghl-broker/lane-breaker.js` is the breaker. Pure rules:
`shared/lane-breaker.js`.

- **ON by default. This is a choice for Matt.** CLAUDE.md says new
  automation ships off. This ships on because it only stops sends: it turns
  queued texts back into drafts and never schedules or sends one, the same
  kind of carrier protection as the burst guard and the spread (memory
  no-caps keeps those). It is not a volume cap. To switch it off:
  `conversationAi.laneBreaker.enabled: false` (Automation → Bot replies →
  Advanced → "Stop texts that get blocked"). Off, nothing is read and nothing new is
  held; a trip that was standing still shows on the strip (with a note that
  the breaker is off) so its held texts aren't stranded. Switched back on, it
  starts every kind afresh (`offAt` on the cursor), so the gap is never judged.
- **It starts from its own first run.** On the first run, and for any kind
  added later, it stamps `since.<kind>` = now on the cursor before judging
  (`baselineDoc`), and counts only sends after `max(since, cleared)`. So the
  11-23 lot-owner 30007s and older STOPs (from wording since fixed) can't trip
  it on deploy day.
- **What it watches:** each kind on its own (`laneBreaker.kinds`, default all
  of them): `lot_owner_open`, `lot_owner_follow`, `outreach_open`,
  `outreach_nudge`, `agent_pulse`, `buyer_pulse`, `blast_open`,
  `blast_nudge`, `gatekeeper_text`. Sent texts only. An answer to their own
  text (`answersInbound`) and an email are never a lane send.
- **When:** every 15-minute tick (cursor `laneBreaker` in `job_cursors`,
  written before the run; a run a deploy killed is retried once it is 10
  minutes stale, a failed one after 5; at most 110 tries a Pacific day). The
  Line lists it as "Lane breaker".
- **What it reads:** for each kind, today's first 20 sends (Pacific day) and
  its last 50 (within 14 days), one light query each (`store.listLaneSends`,
  both backends, trimmed to id, contact, time, message id and verdict). A send
  with no verdict that is 5 minutes to 26 hours old is read from GHL the way
  the delivery check reads it (`getMessage`), at most 60 a run, 300 ms apart,
  today's first sends first. GHL's "sent" (handed to the carrier, no answer
  yet) is read again while the send is under an hour old. The verdict goes on the draft as `laneRead`, not
  `delivery` (`store.setLaneRead`, both backends: one merge that lands only
  while the draft is sent and has neither verdict, so it never writes over the
  delivery check's), so the delivery check still reads it later and does its own
  work (the `send_failed` event, the lot owner's one retry, a dead number).
  STOPs are the `unsubscribed` events in the window. A STOP counts against
  the newest guarded text we sent that person in the 72 hours before it: a
  STOP the day after a nudge is the nudge's, not the first text's. A STOP the
  opt-out backfill wrote, or an email unsubscribe, counts against nothing.
  Only 30007 counts as a block: a dead number or a landline is the list, not
  the carrier's view of us, and the delivery check already stops those.
- **When it trips** (settings in `conversationAi.laneBreaker`, defaults):
  - early, today's first 20 of a kind: 4 carrier-blocked (`earlyBlocked`),
    or 4 STOPs (`earlyStops`). It trips as soon as the count is reached,
    not after the 20th send. A send is read 5 to 20 minutes after it goes
    (the 5-minute wait, then the next tick), so at 11-23's rate (about 3 in
    10 blocked) and a 6-hour spread of 469 texts, about the first 30 to 50
    go before the lane stops, not all 469;
  - rolling, the last 50 of a kind once 20 have a verdict (`rollingMin`):
    10% of those read blocked (`rollingBlockedPct`), or a STOP within 72
    hours on 8% of those sent (`rollingStopPct`). STOPs are judged on the
    newest 50 sends that are at least `stopSettleHours` old (default 3,
    0–72), so a big day's STOPs are counted once they've had time to come
    (`store.listLaneSends` takes `untilIso`, both backends);
  - never on fewer than 4 of either (`minCount`).

  A STOP here is a carrier keyword or a typed opt-out. A plain "no" to the
  last word ("should I take you off my list", `via: "last_word_no"`,
  2026-12-11) still takes them off every list but does not count: the last
  word shares the day-2 kind, and those answers stood day 2 down from 12-01.

  Why these numbers: healthy agent texts run about 0.6% 30007 and 2.3% STOP
  (stats.json, Oct–Nov); the bad days ran 30% blocked (lot owners 11-23) and
  11% STOP (recent-lister first texts). By chance alone, a healthy lane shows
  4 blocks in 20 under 1 time in 100,000, 4 STOPs in 20 about 1 in 1,000, 4
  STOPs in 50 about 1 in 35, and 5 blocks in 50 about 1 in 75,000. A lane
  blocking 30% shows 4 in its first 20 about 9 times in 10, and an 11% STOP
  lane shows 4 in 50 about 8 in 10. The brief's 4% STOP over 50 would be 2
  STOPs, which a healthy 2.3% lane shows about 1 time in 3, so it would pause
  good lanes every week; the floor of 4 is why. These are guesses from one
  month of numbers. Matt's own rule for a lane's economics (memory
  pierce-volume: over 3% opt-outs, that part goes off) is measured over
  hundreds of texts and is still his to apply. The breaker doesn't replace it.
- **On a trip:** the trip goes on the cursor first (`trips.<kind>`: when,
  which rule, why in counts, how many held). From then:
  - every text of that kind still `scheduled` goes back to `draft`
    (`heldDraft`: no `sendAt`, `laneHold { kind, at, rule }`, the reason in
    `autoSend.reason`, and the flag "held: the lane breaker stopped lot owner
    first texts — 4 of the first 8 … were blocked by the carrier (30007).
    Nothing sent; let it go again on the Automation page…"). The write only lands while
    the row is still scheduled (`store.updateReplyDraftIf`, both backends),
    so a text the send loop already claimed is never touched. Nothing is
    deleted;
  - each later run holds anything of that kind scheduled since, and the send
    loop (`sendDueDrafts` `heldKindsFor`) turns one that comes due back into
    a draft instead of sending it. New texts of that kind may still be
    drafted by their lane; none goes by itself;
  - one Slack line @Matt to #needs-matt (or #machine if that's the only
    stream on), claimed on the cursor so it posts once: "Automatic texts
    stopped themselves: lot owner first texts. 4 of the first 8 … were blocked by the
    carrier (30007). 212 queued texts went back to drafts and nothing more
    of that kind sends by itself. Nothing was sent." Counts only, no one's
    name or number.
- **Clearing it:** Automation → On & off lists each stopped kind (the page it
  holds up links there, 2026-12-16) with **Let it send again** (`POST /api/lane-breaker/clear { kind,
  backOnClock }`, status at `GET /api/lane-breaker`). The kind may go by
  itself again and is judged afresh from that moment: the sends that tripped
  it no longer count. The strip's button passes `backOnClock: true`: each text
  it held in the last 4 days (`LANE_BACK_ON_CLOCK_MS`) goes back to scheduled
  at a time from `spreadAcrossDay` (the machine's hours, nudgeSpreadHours,
  weekends and days off, as the dial's release-held does), and the send loop
  runs its own checks when each comes due. Older held texts lose the flag and
  stay drafts (`laneCleared` says when). `includeStale: true` with
  `backOnClock: true` (2026-12-11) puts every held text back on its clock,
  old ones too; the strip's button does not pass it. The route defaults
  `backOnClock` and `includeStale` to false. The click itself sends nothing; the strip then says how many went
  back on the clock and how many wait for a hand Send. The lot finder's next
  run also rewrites an unsent owner first text in the current words and
  schedules it by itself.
  The cleared trip is kept on the cursor (`history`, last 20).
- **Starting again by itself (2026-12-31, OFF unless saved).**
  `conversationAi.laneBreaker.selfResume`, ticked under Automation → Bot
  replies → Stop texts that get blocked ("Start again by itself after three
  days"). Matt asked for a stopped kind to be handled in the background
  instead of waiting on him. With it on, the breaker's own run lets a kind
  back on exactly as the button does (`clearLane` with `backOnClock: true`
  and `by: "self"`), 72 hours after it stopped (`SELF_RESUME_REST_MS`): texts
  it held in the last 4 days go back on their clock, the kind is judged
  afresh, and the run itself sends nothing. `selfResumePlan`
  (`shared/lane-breaker.js`) decides, and a kind **still waits for Matt**
  when any of these is true:
  - it is not a text to agents or investors (`SELF_RESUME_KINDS`: first texts
    and follow-ups to new agents, agent and buyer check-ins, deal texts and
    their follow-ups). Homeowner and gatekeeper texts never restart
    themselves;
  - it stopped on a carrier block (30007), not on STOPs. A blocked text is
    blocked again until the wording changes;
  - it stopped again within 14 days of being let back on, by him or by
    itself (`SELF_RESUME_AGAIN_MS`). Two stops that close mean the text or
    who gets it needs a look, and a rest won't fix that.
  Slack: a stop that will mend itself posts to #machine with no @ and says
  the day ("They start again by themselves on Fri, Nov 27"); the restart
  posts one #machine line with how many held texts went back on the schedule.
  A stop that waits for Matt posts to #needs-matt with the @ as before. The
  strip on Automation says per kind "Starts again by itself on <day>" or
  "Waits for you: <why>", and keeps the button. `GET /api/lane-breaker` gives
  `selfResume` and each trip's `resumesAt` and `stays`; the cursor's
  `cleared[kind].by` and the history entry's `clearedBy` are `"self"` for a
  restart the run made. Off (how it ships), nothing above happens and every
  stopped kind waits for the click.
- **Held machine texts on the strip (2026-12-10 audit UX10-F2, ARC-04).** The
  same strip reads `GET /automations/conversation?counts=1` (counts, no rows;
  `store.heldDraftGroups` on both backends). Ten or more drafts the machine
  started (an `outbound` kind), held for one reason, are one "Held" line:
  "12 lot owner first texts held: sounds automated: a greeting with no
  name. 5 are over 4 days old." A stopped lane's line adds how many of its
  held texts are over 4 days old and stay drafts when it's let go; its own
  hold is not repeated as a Held line. At most three. Nothing to click:
  nothing is sent, closed or deleted. Automation → On & off's line splits
  held replies (to something they wrote) from held texts the machine started
  and names the biggest reason, and says what happens to each kind: the
  nightly check closes held replies with nothing to answer and may send a
  holding reply (loose), the rest wait for you; held machine texts wait for
  your Send unless their own run rewrites or reschedules them (the lot
  finder lifts a "reads like a machine" hold once the words read clean).
- **Not built, Matt's call:** whether to slow the lot lane's day-1 follow-up,
  or spread a big Monday (469 owner first texts) over two days.
- **Index:** `reply_drafts_lane_sends_idx` on `(location_id,
  outbound.kind, sentAt) where status = 'sent'` (schema.pg.sql, additive, built
  on boot without CONCURRENTLY, so it briefly blocks writes the first time).
- **Check:** `GET /api/lane-breaker`; the run's counts per kind (early and
  rolling sent, read, blocked, stops) are `last.kinds` on the `laneBreaker`
  cursor; the Outbox's Draft rows with the flag; `GET /api/dashboard/line`
  for when it last ran.

### Matt's contact card (2026-10-09)

Matt: share my contact card "when people ask or if an initial deal doesn't work,
saying to save my contact info and I'll be in touch." The card is a .vcf that goes
in **its own text, right behind the bot's reply**, as an MMS attachment
(`ghl-broker/contact-card.js` `followWithCard`, called at the end of
`sendReplyDraft`). It goes on both paths: an auto-send and your Send on the Desk.

The rules are in `shared/contact-card.js` `cardMoment`:

- **They asked** who we are or how to reach us ("what's your email", "who is this",
  "send me your info", "do you have a website"). Agent or buyer. On its own,
  "your number" is a price, so it doesn't count as an ask. A second ask within
  `askRepeatDays` (7) gets no second card.
- **The house didn't work**: an agent's `rejection`, our `kind_pass`, a
  "not our kind of house" reply (`draft.notOurKind`), or the icebreaker pass
  (`qualify.stage: "pass"`). **Once per agent, ever.** The text says "save it
  and I'll be in touch".
- **Never** on a cold first text (`outreach_open`, `blast_open`), because an attachment
  in a cold text is what the carriers block (30007). Never on email.

Each card that goes writes a `contact_card_sent` event on the contact record.
"Once ever" and "not twice in a week" are both read from those events. A card
that
fails to send is logged and leaves the reply's own send alone.

**Where the card lives:** `settings.conversationAi.contactCard` (`vcard`,
`fileName`, `onAsk`, `onPass`, `askText`, `passText`, `askRepeatDays`), set under
Automation → Bot replies → Advanced → Contact card. Matt's phone number stays out of the repo. The
first save mints `token`. The carrier fetches the card from
`GET /card/<token>` on the broker (`PUBLIC_BASE_URL`, outside the location gate,
because the token is the credential). That route serves `text/vcard` with a
`Content-Disposition` file name, so the phone shows "Matt Shepherd.vcf" instead of
`text_1.vcf`. The link works whether or not sending is switched on, so the card can be tried
first. A page saved from a bundle older than the card sends no `contactCard`
key, and `saveConversationConfig` keeps the saved card in that case.

**Ships off** (`contactCard.enabled: false`). The autonomy dial doesn't touch it.

### The written offer follows the float (2026-10-02)

Matt: "send them our offer in the official email text form so that they have
it in front of them … floating and actually sending the offer should be more
in line." In the 30 days to 10/2, 114 numbers were floated by text and 35 got
the written offer. The float stays — it asks the agent's read before paper —
but silence no longer leaves the offer unwritten.

Playbooks → Agents → "Send the written offer after a quiet float"
(`parties.agent.sendOffer.afterFloat`: `enabled` off by default,
`silenceHours` 24, `dailyCap` 20; `onPushback` is the reply half). On the
15-minute tick (`paper-after-float`, `router.sendPaperAfterSilence`), inside the
auto-send hours, the letter goes by text and email in its own words ("sending
our written offer on … over so you have it on file") when, per
`paperAfterSilenceDue` in shared/paper-follows.js:

- the offer is the house's current one, `new` or `sent`, not a deal, with a number;
- our number went out by text — a SENT realm-check draft for that offer
  (`proactive.realmCheckAt` is stamped when the float is drafted, which can
  be long before it leaves) — within the last 14 days; a take-check names
  no number and doesn't count;
- it's a number we'd put in writing unasked: a person's own, a clean
  underwrite, or a held one a person published — never `agent_numbers`;
- nothing came back since: no inbound text the bot drafted for, no text
  summary, no call;
- `silenceHours` working hours have passed (weekday clock hours, Pacific —
  a Friday 2pm float is papered Monday 2pm);
- no paper went yet (`paperWent`: at least one channel succeeded), and it
  hasn't been tried (`offer.paperAfterFloat`, claimed before the send).

Never to a contact who unsubscribed or that a person stopped the bot on. The
send goes through the conversation's `sendOfferDocs` pinned to that offer
(`offerId`), so `paperCheck`/`stale_number` still holds a number the thread
has moved past. The timeline's `offer_sent` carries `by: "after_float"`,
`forRecord: true`; Flow counts it as the machine's. A send whose every
channel failed is in the ledger but isn't paper: `whatWentOut`, the
follow-up sweep and the Next follow-up column read `paperWent` now, so a
nudge never says "we sent you an offer" after one. The nudge clock restarts
from the paper.

**With the float, no wait (2026-10-13)** ("Send the written offer with the
float — don't wait", `afterFloat.withFloat`, needs `afterFloat.enabled`).
Matt: a number we texted counts as Sent, "we should also just send out the
offer here so they have it". `paperAfterSilenceDue` drops the working-day
wait, so the letter goes on the next 15-minute tick after the float text
leaves. Everything else above still holds: current offer, `paperWorthy`,
`paperCheck`, once per offer, auto-send hours, `dailyCap`. If they answered in
that window, the reply path (`onPushback` / `onNeutral`) has it. Ships off.

**With the reply to a no** ("Send the written offer with the reply to a
no", `afterFloat.onPushback`, needs `afterFloat.enabled` too). Matt: "even if
it doesn't make sense for the agent or if the number they say they have some
pushback on it." In runReply, after the first-no block and before the paper
hold: when the intent is a rejection (a first no, a plain no, their pass or
walk-away) or a soft floor, on the house's current offer that is `new` or
`countered`, not on paper (`paperWent`), a number we'd put in writing
(`paperWorthy`), that we floated (a sent realm-check draft, or our price on
that house in the thread — `lastQuoteOnHouse`) and whose number the thread
still agrees with (`paperCheck` — a mismatch skips it, it never holds the
reply). A `send_offer` with `via: "for record"`, `forRecord: true`, the
offer's id and channels sms + email goes FIRST in the plan, ahead of
`mark_offer_passed` (the send only goes on an open offer). The reply gains
"I'll send our written offer over anyway so you have it on file." — before
"Keep me in mind" on a goodbye — and keeps the model's words as
`replyBeforeSend`; step 5 puts them back, with a flag, if the letter didn't go,
and a failed for-record send never holds the reply. When the reply waits for
a person, the send is a one-click suggestion instead and the reply is
untouched. Never on a counter (NEVER_AUTO: Matt's call), a house that sold
(`houseGone`), an opt-out, a we-passed house, or alongside a re-quote. A stop
on the bot turns it into a suggestion like any send (step 4g). The timeline
records `by: "for_record"`.

### Walking away (2026-09-16)

Matt: "be quicker to pass on ones that aren't in our buy box and move on. If
the agent keeps pushing back, say sorry this one didn't work out, move them
to Tier 3/2, stay in touch, and mark it they passed." The counter block in
reply-agent.js (`WALK_AWAY_GAP`, `listPriceFloor`):

- **Their floor is the list price, said in words.** "Current list price",
  "full asking", "nothing under list" on a rejection, counter or question
  reads as a counter AT the list price (Bryce Buri: "Current list price" =
  1,195,000 against our 1,038,419, held as a counter with no figure).
- **Out of reach is a pass, however it's put.** Over `COUNTER_PASS_MARGIN`
  (10%) past the most we'd pay, a plain or firm floor was already a pass; a
  soft one ("if you were around 430 we'd consider it") still gets one round —
  their value and repairs asked for, one re-quote. Past `WALK_AWAY_GAP`
  (25%) or at the list price, the soft round is skipped too.
- **The goodbye** names no number: "Sorry, this one didn't work out for us,
  we're too far apart on the number. Appreciate you working it with me. Have
  anything else that needs work or would be a good flip?" (`NEXT_ONE_QUESTION`,
  shared/flip-read.js; left off when a text of ours already asked it that day,
  `nextOneAskedToday`). The second no with no number closes the same way
  (prompt: no second ask, no new number).
- **Only after our number went out (2026-11-09 audit).** The goodbye fired at
  agents who had never seen a number of ours. It now needs `numberWentOut`
  (reply-agent.js): the offer is marked sent (or was, before a later status),
  the letter went, a float left by text (`floatSentAt`), or a text of ours
  named the number on that house, whoever typed it. Countered, passed or no
  response alone don't count: a reply files their number as countered on a
  row that never went out, so their first number would otherwise have let
  their second one draw the goodbye. Otherwise the reply waits for you with "their N vs
  our unsent M on <street>: float ours or pass", the draft carries
  `unsentCounter`, nothing is marked countered, and after the usual day's
  wait the card is a Needs Matt price: "They named 755K on <street>, over our
  300K that never went out: float ours or pass".
- **Only on a final no (2026-11-23 audit, neg-3).** A plain number between
  10% and 25% over the most we'd pay ("seller says 420k is where they'd like
  to be") no longer draws the goodbye: it stays a counter (`draft.notFinal`),
  so the counter hold texts our number back once, or it waits for you. The
  goodbye needs their final word (`floorFirmness` "firm", or `saysFinal`:
  lowest, bottom line, final number, best they can do, won't budge, not
  coming down), a number past `WALK_AWAY_GAP` or the list price (Matt's
  09-16 rule above), or a counter after we already came back. Neither
  `COUNTER_MARGIN` nor `counterHold` changed.
- **A figure that isn't theirs (2026-11-09 audit).** `notTheirNumber`
  (shared/flip-read.js) marks a figure after "last/other/another offer",
  "offers in the 400s", "owe(s)", "payoff", "appraised", "assessed", "tax
  value" or "listed at". A marked figure is never their counter, on any
  intent and whether or not we priced the house: the draft's counterAmount is
  cleared and it waits as a counter with no number. The list price as their
  floor ("full list") stays theirs (`listPriceFloor`).
- **What follows** is the rejection rule as configured (prod: tier-3 + TIER 3
  workflow + `mark_offer_passed`) and the passed-offer check-in ladder
  (every 10 days) — that is the "stay in touch".

#### A walk-away step-up is not their yes (2026-11-09)

The walk-away (`shared/walkaway.js`) has been on since 11-04. Each step-up
re-issued the letter through `reviseOfferToCounter`, which stamped
`counterBand.acceptedAt`, and `priceAgreed` read that as their yes. So a
move made the offer Hot and locked the price. The hot push could ask them
to write it up "at" a number nobody agreed to, and Matt's own typed "we'll
pass" no longer closed the offer (`counteredAboveUs` skips agreed and hot
offers).

- **A move is stamped `counterBand.movedAt`**, never `acceptedAt`, and
  writes no `agreed`. `pricing.moves` and `lastMoveAt` count it as before.
  Their number taken at or under the walk-away is still their yes:
  `acceptedAt` plus `agreed`.
- **Moves from 11-04 to now** were stamped accepted at their own
  `pricing.lastMoveAt` with nothing agreed. `priceAgreed` reads that as the
  move it was, and the next move drops the stamp.
- **The readers that mean "we moved on price"** read either stamp: the
  counter pass line and the first-no rule in `reply-agent.js`, the stalled
  counter in `shared/conversation-audit.js`, Activity's automatic share,
  `offerStageAt`, and the hot clock in `next-follow-up.js` and
  `follow-up-sweep.js`. So a move still counts for the first-no rule.
  `send_offer` after a move (`afterCounter`) counts only a send after the
  newer stamp. `numberApproved` treats a move as the machine moving the
  number.
- **A no that isn't about price never steps us up.** `TOO_LOW_RX` reads
  "needs more" as price only before "than that", "money" or "for the
  seller". "It needs more work", "more repairs" and "more time" are about
  the house, and so is "not enough time". `GONE_RX` adds going to rent, rent
  it out, hold off, wait and not ready, so "can't do that, the seller's going
  to rent it out" is their no, closed the usual way.

Check: an engine offer that moved shows `counterBand.movedAt` and no
`agreed`, stays out of the Hot lane, and a typed "we'll pass" on it marks it
we_passed.

### The machine stays out of a live thread, and never walks away from a yes (2026-10-15)

**Why.** The funnel review (485 threads, Jul–Oct) found machine texts landing
in the middle of 92 live negotiations. The worst: a seller took our 261k on an
offer we had marked we_passed four hours earlier, and 11 minutes later the
bot answered "We've actually moved on from this one for now". The agent asked
us to stop texting.

**Two rules** (`machineMayStart`, shared/thread-health.js), asked in
`startProactive` before anything is drafted and again in `sendReplyDraft`
before an auto-send:

- **48 hours.** They texted us (not an auto-reply) in the last 48h and a house
  is live for them (an offer new/sent/countered, hot or agreed, a house they
  named in the last 14 days): no `kind_pass`, `passed_checkin`, `agent_pulse`,
  `checkin_due`, nudge, `address_chase`, `price_drop`, `promise_due`,
  `take_ask` or `hot_push` is started, and one already counting down is
  binned. The floats (`realm_check`, `take_check`) are exempt: they answer
  the conversation.
- **A yes.** Any yes to our number in the last 30 days on that house
  (`saidYes`, shared/offer-status.js: an agreed price, the acceptance mark, a
  `realm_yes`/`offer_accepted` event, an inbound read as an acceptance or a
  realm yes, or their own words — `saysYes`): nothing pass-shaped goes out by
  itself. That's `kind_pass`, `passed_checkin`, and any text whose words pass
  (`ourReplyPasses`, which now also reads "we've actually/just moved on"). A
  machine text is binned; a reply goes back to wait for you. The same yes
  stops the held-underwrite sweep closing the house (it's "yours"), the
  counter-hold clock passing it, the Tier 1 morning clear-out kicking the
  card, and a reply that passes from retiring the unsent offer.

**A yes after we passed.** A yes (by intent or in their words) on a house we
marked we passed holds the reply for you whatever the model filed it as, and
the draft carries `yesAfterPass`. Today shows it as **"They said yes after we
passed: Name on Street"** (a `draft_waiting` row, now). Their next texts stay
held until somebody sends something. The prompt's WE PASSED rule now says a
yes to our number is not a new price: thank them, say you'll confirm today,
needsHuman, never "we've moved on".

**No switch.** Both rules only hold things back. **Check:** the outbox row's
flag says "the machine stays out of a live thread for 48h" or "they said yes
to our number"; the follow-up sweep's report lists the same reason as
`skipped`.

### Terms the bot holds (2026-09-16)

**The inspection period.** Our diligence is the feasibility window after mutual
acceptance, and it is not the thing we trade away to win a deal: **7–10 days is
the floor, 14 is what we normally write, longer is better.** The bot may say we
need the window and why (it is what lets us close fast, cash, with no lender)
and ask what the seller actually needs — but it may never agree to a specific
window or name a shorter one, and under 7 days is not its conversation at all.
Those land as `needsHuman` with the reason.

**No pre-inspection.** We do not send an inspector or a contractor out, and do
not schedule an inspection, in front of a contract — whoever offers to pay.
Asked, the bot says our inspection happens in the feasibility window once we're
under contract, that we can move quickly on it, and asks what timeline the
seller needs. It never refuses coldly and never explains our reasons. This is
about an inspection before a contract and does not change "Seeing the house"
above, which still lets a person go out as the last step before a deal.

Both live in `buildSystemPrompt` (agent party only — an investor is never told
any of it). From Saundra Mock on 13041, 2026-09-16: "your 12 day inspection
contingency is a killer… she wants you to preinspect, so obviously the fewer
days the better." The bot had a policy for neither half, so it promised twice
to run it by a partner and the thread sat two days.

### One set of terms (2026-10-15)

Agents asked for written offers, earnest money terms and the inspection window,
and got two answers: the bot's write-up terms ($1,000 earnest after
inspection, a 10 to 14 day inspection, a hard money loan, roughly 10 to 21
days to close; `writeUp` in the Conversation AI config, Matt 2026-09-18) and
the letter's ($2,500 on acceptance, 14 days). Now there is one set. No switch:
it follows `writeUp`.

- **The letter** (`offer-doc.js`): with the Conversation AI saved, the earnest
  money row is `writeUp.earnestMoney` "deposited with escrow after the
  inspection period", a new **Inspection** row says "10 to 14 days from mutual
  acceptance", and the closing row says "Roughly 10 to 21 days from acceptance,
  inspection included — or a date of your choosing" (a closing date set by
  hand in Settings still wins). `writtenTerms` in `shared/offer-calc.js`. A
  visible change: new letters show $1,000, not $2,500. Letters already made
  keep what they said. Per-offer letter terms from the editor are untouched.
- **The email** the machine writes (no operator message) adds "Our terms:"
  with `writeUpTermsText(writeUp)`. An operator's own message gets nothing
  added. The text message is unchanged (carrier-safe: no "cash", no "as-is",
  no link). No proof of funds goes (Matt skipped it).
- **The offer book** reads the terms stamped on the offer when its letter was
  made (`offer.terms`, `termsOnLetter`, now on lean rows), so the bot says
  $1,000 and the inspection window for new letters and the old terms for old
  ones.
- **Check it.** Preview a send (`POST /api/offers/:id/send` with no message):
  the email has "Our terms:"; a new offer's letter shows the Inspection row.

### A counter typed short, and a thread nobody answered (2026-09-16)

Thomas Rinow answered our $456,250 on 10412 SE 219th with **"That are willing
to go to 670"** — the number we had just asked him for — and heard nothing back
at all. Two faults, both fixed:

- **670 is not $670.** `moneyIn` refuses a bare integer on purpose ("14" is a
  day count, "2026" is a year) and the leak guard needs that. On a counter it
  meant their number read as *under* ours, so the band failed on "at or under
  our own number" and the draft parked. `counterDollars` (reply-agent.js) now
  reads a bare number beside price language — "go to 670", "get them to 650",
  "you need to be at 610" — as thousands, but only when it lands in a
  house-price band around our own offer (half to five times it), and only one
  candidate: two different numbers are left for a person. It fills the model's
  0 as well as rescaling its 670, and the band's "their own words" check reads
  the message the same way, so the arithmetic decides instead of the spelling.
  The model is told the same rule in the prompt.
- **A held draft is a list, not a clock.** When an agent's text leaves us
  silent, a `checkin_requested` event with `kind: "unanswered"` starts the
  check-in sweep two mornings on, and a contact note says so with their message
  in it. Only when THIS thread is waiting on a person (`HELD_FOR_A_PERSON`: the
  gates, a person's-call intent, the band didn't open, the intent isn't on the
  auto-send list) — never because sends or the bot are off for the whole
  location, and never on an opt-out, small talk, a message that already booked
  a check-in, or one that started an address chase. The check-in itself never
  apologises for the gap and never mentions it: it picks the thread back up
  where they left it.

## Hardening notes (2026-09)

- **API keys never leave the broker in the clear.** `GET /api/offers/settings`
  returns a blank for each key with `secrets: { field: { set, last4 } }`;
  the Settings form shows "set · ends abcd" and a blank on save means keep.
  `?reveal=1` returns them only for a location with a `GHL_LOCATION_KEYS`
  entry (which the request had to present). To read a token off prod for
  debugging, set a location key first.
- **Nor inside an offer (2026-12-05, audit DM-7).** An offer's
  `calc.settings` is a copy of the settings it was priced with, and every
  offer written before this date carries the keys in it. Every answer from
  `/api/offers` takes them off any `calc.settings` it holds (`GET /:id`, the
  list, every route that echoes an offer, `/calculate` and `/preview`). A new
  or re-priced offer is stored without them, and a re-price takes its keys
  from the saved settings only, never from the offer, so a stale key can't
  stand in for today's. The list is `shared/settings-secrets.js`, the same
  one Settings masks. Old documents are not rewritten: their keys stay in
  the database until Matt decides to scrub them.
- **The Settings page** (2026-12-16) is six closed groups and one Save that
  stays on screen: Company, Pricing, Contracts, Alerts, Connections (every
  key), Advanced. A link opens one with `?view=settings&section=` and
  `company`, `pricing`, `contracts`, `alerts`, `connections`, `advanced` or
  `auto-pricing` (`settingsHref` in `SettingsView.jsx`). Agent and buyer
  texting setup is only on Automation → Agent texts and Buyer texts.
  **Automatic pricing** sits closed in Advanced and holds every
  underwriting, offer engine and Bricked switch; they keep their saved
  values and do nothing while it reads Off (`settings.autoPricing.enabled`,
  absent = off). Two controls stayed under Pricing because pricing by hand
  uses them: where sold comps come from (`compsSource`) and the houses we
  buy (`focusKinds`, which the bot also says). A blank number box saves the
  default; until now it saved 0, and 0 houses a day means no limit.
- **A Settings save never undoes Lots or Gatekeepers** (2026-12-05). Lots,
  Gatekeepers and the Autopilot charts save their part with
  `PATCH /api/offers/settings` (`outreachAutopilot`, `dispoAutopilot`,
  `lotFinder`, `keyHealth`). More → Settings and New Offer's "Save as default
  template" `PUT` the whole blob, and send `loaded`, the copy they were built
  from. In those four sections the PUT writes only what changed from
  `loaded`; every other value keeps what is stored now. So a Settings page
  opened before Lots saved can't turn owner texting back on. Since
  2026-12-16 More → Settings goes further: it reads the settings again when
  Save is pressed and writes only what was changed on the page over them
  (`settingsToSave`, `messaging-app/src/settings-changes.js`), for every key,
  folded and hidden ones included. Lots and
  Gatekeepers also hand their save to the app, so Settings opens on the new
  copy, and New Offer reads settings fresh before it saves. A PUT without
  `loaded` (a tab still on an older build) writes the sections as sent.
  Tests: `ghl-broker/settings-stale-save.test.mjs`.
- **A lean offer read is the same on both backends** (2026-10-07). The
  Postgres lean projection (`leanDocSql` in `store.js`) keeps the list fields
  plus an ALLOWLISTED slice of `calc`: inputs, `LEAN_CALC_SETTINGS`
  (an older `calc.settings` holds API keys, so never a denylist) and
  `LEAN_CASH_FIELDS`. It also keeps a held draft's inputs. Before this, every
  lean row on prod lost its ARV, repairs, list price and terms, and the bot's
  show-our-work never had a figure. `leanOfferDoc` (`shared/offer-status.js`)
  is its JS twin: the file store runs it, so tests trim like prod. Change one,
  change the other. Rows carry `row.math` (compactMath), and since
  2026-12-05 `soldAfter` and `engineWalkAway` when the offer has them
  (Lessons' *Houses we lost*).
- **Every daily sweep has a durable cursor** (`job_cursors`): follow-up,
  outreach, dispo second wave, the GHL mirror, and now the nightly
  enrichment sweep (`enrichNightly`) — a redeploy inside the trigger hour no
  longer re-spends model calls.
- **RentCast budget.** Automation → Agent texts → Setup → "RentCast requests a
  month" (`outreachAutopilot.monthlyRequests`, blank = 48, the free tier's
  50 less two; the old top-level `rentcastMonthlyBudget` still counts when
  it's blank) and "Plan renews on day" (`cycleDay`, Pacific). The sweep stops
  at the plan's number less `reserveRequests` (kept for the Pull button).
  Past a plan's number RentCast bills each request — it never refuses — so
  raise the number only after the plan on the key is upgraded.
- **Console smoke tests.** `cd messaging-app && npm test` (vitest, server
  rendered): the Autopilot card, the action queue, the playbooks/booking/
  auto-send cards on the shapes the broker actually sends.
- Still in memory, by design: the underwrite / reply / feedback-scan job
  registries. A restart loses job *visibility* only; every write they make
  is idempotent and every durable decision is a `contact_events` row.
- **Opening Reports can't knock the broker over (2026-11-09).** At 18:21 PT
  on 11-09 the one broker that takes GHL's webhooks flapped 502 for about
  six minutes right after a `/line`. Now:
  - `/line`, `/followup` and `/flow` each keep one compute a location (and
    period or window) at a time: a second open joins the one running, and
    `?fresh=1` joins it too. Line and Follow-up are kept 60 seconds, Flow 25.
  - The agent and buyer check-in plans are computed once and shared by Line,
    Follow-up and the check-in page (`GET /api/outreach/pulse`) for 90
    seconds (ghl-broker/pulse-plans.js). The send jobs still plan fresh.
  - Those computes run one at a time across every route (`heavyGate`,
    ghl-broker/read-memo.js). A page can be up to 90 seconds behind. A
    settings save, from any route, starts every kept page and plan over:
    they are keyed on a fingerprint of the saved settings.
  - What's kept is the page or the plan, never the reads behind it (the
    follow-up page used to hold up to 100,000 events for a minute).
  - The Automation tabs read `GET /api/dashboard/autopilot` (the switch pills
    alone) instead of all of Today. Flow reads its few missing names by id,
    counts the cold agents without building Today (`coldNoReplyCount`,
    shared/pipeline.js), and doesn't poll a past day at all.
  - The tick's jobs (GHL calls, GHL pings, Needs Matt, Slack) share one
    Today read for 75 seconds (`pipelineForTick`); `GET /pipeline` is still
    fresh on every poll. A contact GHL has no name for, or no record of (a
    404), is asked again a day later, not every read; each ask is one try of
    ten seconds, never the client's retries, so a GHL outage can't hold the
    tick's Today read. The agent check-in plan the nightly audit makes
    without GHL is kept apart from the one the pages share. The Activity
    tab's GHL scan runs 3 at a time.
  - **Buyers too (2026-12-05).** `GET /api/dispo/investors` (the Buyers page
    and Luxury → Builders) read the whole book, two
    20,000-event reads, every unsubscribe and a 50,000-event purchase read
    on every open, and answered about 4MB. It is kept 60 seconds a location
    and filter, behind the same `heavyGate`, and `?fresh=1` works as above.
    A settings save, a write on the page (Sync and the nightly sync, Tag &
    blast, archive, a buy-box edit, Add to buyers, a buyer import,
    purchases, imported reads), a fact that re-renders a buyer's row
    (`bookChanged` in ghl-broker/investor-row.js) and an import or a
    thread read moving on each start it over, so Matt's own change is on
    the next open. A buyer's status on a deal, the bot's texts and an
    opt-out show within the minute. Tag & blast and the waves check
    opt-outs fresh when they send, never off this page.
  - Today's compute (`pipelineFor`, which the tick's jobs share) reads the
    names of the contacts its rows name by id (`contactNamesByIds`, 5,000
    ids a read), and finds our own contact from those, instead of reading
    the whole book every tick.
  - Check after a deploy: open Reports → Results twice quickly; the broker's
    log shows no error and `GET /` keeps answering.
- **One retry and one rate limit for every GHL call (2026-11-09,
  `makeClient` in ghl.js).** A read (a GET, or the contact search) that gets
  429, 502, 503, 504, a timeout or a dropped connection is tried again, at
  most 3 tries, waiting GHL's `Retry-After` when it gives one (never more
  than 10 seconds), else 1 then 2 seconds. A send (`POST
  /conversations/messages`) is never tried again here: one that timed out may
  have gone, and the scheduler's own rules decide. Any other write is tried
  again only on a 429, which GHL answers before doing anything. Every try
  takes a turn in one bucket per location, about 8 a second
  (`GHL_RATE_PER_SEC`), so the tick, the scheduler and the webhooks no longer
  burst past GHL's 100 per 10 seconds together. The five `withRetry` copies
  are gone. A GHL error reads `GHL <method> <path> -> <status> <message>`:
  the path without its query string (a duplicate lookup carried the email or
  phone in it) and only the body's `message`, phones and emails knocked out;
  the whole body stays on `err.data`, never logged. Watch the 9am rush after
  the deploy: if replies queue, raise `GHL_RATE_PER_SEC` to 9.
- **Three outside calls give up.** The Slack post (15 seconds), the Gmail
  token refresh (15 seconds) and cardgen's `/render` (45: a cardgen waking up
  still answers inside that) had no timeout, so a hung one held its caller.
- **Postgres in CI.** The backend job runs a `postgres:16`: it applies
  `schema.pg.sql` twice with psql (`ON_ERROR_STOP`), then runs
  `store-pg.test.mjs` with `DATABASE_URL` set (the lean row's ARV, the
  pending-send read, names by id, a typed event read). Both steps run even
  when an earlier step failed (`if: !cancelled()`, since 2026-12-05: a red
  unit test had hidden them since 11-28); the job is still red if any step
  failed. Locally that file
  skips its database tests without `DATABASE_URL`. Render still deploys on
  every push whether CI passed or not; switching its auto-deploy to "after
  CI checks pass" is a dashboard setting only Matt can change.
- `routes/offers.js` is past five thousand lines. Splitting it into offers /
  deals / automations routers is mechanical and pending.
- Render still carries `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` from the
  review-card era; nothing reads them. Rotate and delete.

## GHL pipeline mirror (Opportunities)

Settings → Advanced → "GoHighLevel opportunities copy". The app stays the truth (the Pipeline tab is gone); this
projects it onto GHL's Opportunities board, one way, every fifteen minutes
on the broker's tick (bounded to 60 writes a pass; "Sync now" runs up to
200). Map each side to a GHL pipeline and each lane to a stage:

- **Acquisitions — by tier (default).** One opportunity per AGENT, in the
  stage their tier maps to: Tier 1 (has a deal / new property), Tier 2 (open
  to investors), Tier 3 (passed / no fit), optionally "no tier yet". This is
  how the GHL Acquisitions pipeline actually reads. The tier is the truth
  the record holds: the tags GHL showed us last (the profile's snapshot),
  with every tier tag the Conversation AI added or removed since replayed on
  top — so a tier the bot moves is on the pipeline at once (the tag action
  fires the mirror for that agent), and a live deal counts as Tier 1
  whatever the tags say. Snapshots older than a day are re-read from GHL,
  thirty a pass, so tags a workflow set outside the app also land within a
  day. Value = the newest open offer's cash number. Memory of what was
  written: `job_cursors` rows `mirror:agent:<contactId>`.
- **Acquisitions — by lane (optional).** One opportunity per PROPERTY:
  Not sent · Floated · Sent · Countered · Needs review, plus where a passed /
  no-response offer goes (marked **lost**) and where one that went under
  contract goes (marked **won**). A lane left as "leave the stage alone"
  only writes the status.
- **Dispositions**: Under contract · Buyer found · Assigned · Closed (won) ·
  Fell through (lost). Value = contract price + assignment fee.

One opportunity per property per side, named by the address, valued at our
cash offer on the agent side. An opportunity already on the contact in that
pipeline with the same name is adopted, not duplicated. What was written is
remembered on the offer (`offer.mirror`, on the lean row) so unchanged
offers cost nothing; a stage somebody drags in GHL is overwritten next
pass. Needs `opportunities.readonly` + `opportunities.write` on the
Private Integration. Pure plan: `shared/ghl-mirror.js`; writer:
`ghl-broker/ghl-mirror.js`; `GET /api/dashboard/ghl/pipelines`,
`POST /api/dashboard/ghl/mirror/run`.

## Follow-up audit fixes: the clock and the book (2026-10-22)

From the 2026-10-22 agent follow-up audit:
- **A card move isn't a word.** The agent check-in's clock (`shared/agent-pulse.js`
  `since`) is our last text, their last word, or our last check-in. A GHL card
  move only starts it for an agent we've never texted and who never wrote.
  782 agents had been held "moved to Tier 2 within 14 days". The first noon run
  after this ships checks in with the ones that were overdue (expect a few
  hundred, spread over the auto-send hours).
- **The offer nudge ends.** `offer_nudge.maxRepeats` (default 4): four weekly asks
  past day 14 with nothing back, then the offer is marked no response and the
  agent check-in asks for their next one. 0 asks until they answer.
- **Our "no" closes the draft.** The held sweep reads our pass with
  `shared/promise-owed.js saysWePass` ("too far apart", "didn't work out for us",
  "we dont do rural", "we are a no on…", "can't get there", "too thin for us"),
  so a draft on a house we said no to retires that night.
- **Office auto-replies** ("one of our agents will get back with you", "you've
  reached the front desk of…") close themselves after a day like a thanks
  (`quietHolds`).
- **One skeleton per house.** A draft waiting on Matt's number stays "known" for
  60 days under any spelling (`knownOfferFor`), so a re-mention doesn't make another.
- **Old duplicates.** `node scripts/old-duplicate-drafts.mjs` (Render Shell) lists
  drafts over 20 days old beside a decided row on the same house; `--write`
  closes them as we passed, texting nobody.

## A house we priced comes off the market unsold (2026-10-22)

`conversationAi.parties.agent.followUp.lostHouse` (off). With it on, the price
watch (`ghl-broker/price-watch.js`) looks back 180 days instead of 90, and
also watches houses we passed on over the numbers (`numbersPass`: a counter
we held). When the listing first reads off the market without selling
(Zillow OFF_MARKET: expired, withdrawn; never sold, pending or for rent) on a
house our number was in front of, the agent gets one second look: the street,
"saw it came off the market", our same number, worth a quick call
(`reopenLostHouse`, claimed once per offer by `lost_house_reopened`). It sends
itself like the second look does, under the money guard. A house we passed on
is watched for this only, never for a price-drop text.

## No Today: who owns what (2026-10-20)

Matt, 2026-10-20: "Today really shouldn't just exist. These things should be
automatically handled by the app." The Desk and the app's Tier 1 tab are gone.
`/dashboard` (any view) opens Offers (`messaging-app/src/links.js` movedTo);
old `?view=flow|dashboard|conversation` links still go to Reports and Automation.
**In GHL, remove the "Today" Custom Menu Link** (or point it at Offers).

Matt prices; the machine does the rest. GHL's Acquisitions pipeline is the
board: a house waiting on his number sits in Tier 1, a sent number in Offer Out
(the app moves the cards, `ghlStages.mode`).

Every reason the pipeline, the call list or last night's audit makes has one
owner (`shared/hand-off.js` ownerOf; a test fails on a kind with none). The
pipeline response carries the counts as `handOffs`:

| Owner | What happens | Kinds (examples) |
|---|---|---|
| machine | the bot sends it, or it closes itself | held replies (released under the gates; `autoSend.otherNow`), counters (the counter hold), hand-made numbers (the timer floats them a day on), the ask for their read |
| price | Matt sets the number — the GHL Tier 1 card | price_it, number owed, underwrite held, no_fit |
| call | GHL Manual Actions (`desk.ghlCalls`); the calendar booking is retired (2026-11-10), and Slack `#needs-matt` pings Matt when someone asks for a call | wants_call / scheduling (held or from the audit), call_* |
| ping | GHL workflow "App: needs Matt" (`desk.ghlPings`), and its own page | paper_to_sign, approve_number (Approve on the offer), closing tasks, pre_contract, partner questions |
| drop | closed quietly | a held thanks/photo/stop or a stranger's text a day on (the audit's `quietHolds`), an office line two agents share |

A house waiting on Matt's number (draft only) gets one `take_ask` for the
agent's read — worth done, the work, what the seller would take — then waits
for him (`shared/held-underwrites.js` 3c). The machine never prices from it.

**Pings.** Build a GHL workflow with one Internal notification step to Matt,
re-entry on, publish it, paste its link in Settings → Advanced → Alert me in GoHighLevel. Each
thing pings once (`ghl_ping_sent` claim). `POST /api/dashboard/ghl-pings/run`
(dry run by default) lists who would be pinged; `GET /api/dashboard/ghl-pings`
shows the last runs.

### The "Needs Matt" stage (2026-10-22)

Matt, 2026-10-22 (after the follow-up audit found an acceptance held 15
hours, three counters up to 46, and an agreed number a week with nothing
telling him): "another stage in GHL opp pipeline as a catch all … minimize
what those things are and have the app handle most things … instead of ping
to me they land there." It replaces the pings: `desk.ghlPings` stays off.

**Setup:** add a stage named **Needs Matt** to the Acquisitions pipeline.
That's the switch. With `ghlStages.mode` "on" and the stage there, an agent's
card goes in while one of these is open and comes back out (to where the
offers put it) once it's done or dismissed:

| Kind | What | Do it in |
|---|---|---|
| yes | an agreed number above any he approved; an acceptance (or a yes after we passed) the bot held | Offers → Needs you / the held reply |
| paper | paper to sign, a pre-contract warning, a hand-off, an answer only he has | the offer |
| price | a house an agent surfaced, waiting 24 hours for his number; their number on a house we never priced | the offer editor |

Matt's answers the same day kept it shorter:

- **Their yes at or under a number he approved is the bot's.**
  `numberApproved` holds for any agreed number at or under `offer.approved`,
  so the machine asks for the write-up without an Approve.
- **Counters never land.** On an open offer the counter hold answers (a
  counter within `callWithinPct` is still a call). On a house that's done
  (we passed, or they passed and repeat their number) the bot texts "We're
  still at N on <street>" once (`closedHold`), and nothing reopens. If our
  last word already said it, the draft waits quietly. A text that asks our
  number or names another house stays a person's.
- **Houses the bot can settle never land** (`botTakesHouse`). If the agent
  called it cosmetic or done (the brought-house screen's reading), it's
  passed at once, reason "too turnkey", and the pass note goes. Off-market
  is always Matt's. A house with no house number is the address chase's.
- **Unpriced houses get passed.** A price row still unpriced 72 working
  hours after it landed (`PASS_AFTER_HOURS`) is marked we passed, reason
  "went quiet", with its pass note due. `pass-note.js` texts the agent. This
  only happens with the stage there.
  - **Working days (Matt, 2026-11-10, decision 11).** The clock counts
    weekday hours, Pacific, and not the days off in Automation → Bot replies → When it
    sends on its own (`conversationAi.autoSend.offDays`): `needsMattPassDue` /
    `needsMattPassAt` with `workingHoursBetween` / `addWorkingHours`
    (shared/paper-follows.js, which now take `{ offDays }`). A house that
    lands Friday at 10am passes Wednesday at 10am, not Monday. 18 of the 43
    houses it passed in 16 days had waited over a weekend.
  - **Never a house the engine priced at grade A or B.** A card whose house
    has a grade-A or -B engine number (the Price-it draft's `draft.engine`,
    else the house's `house_pricing` v2 open or walk-away: `engineOn` and
    `engineKeeps` in shared/needs-matt.js, `engineNumberFor` in
    ghl-broker/price-v2.js) is never passed by the clock. A grade-C number
    doesn't keep it: grade C is a killer fact (a manufactured home, a short
    sale or bank-owned house), a turnkey, or two things the engine isn't sure
    of, out of the buy box as it stands, so it passes on the same three
    working days as an unpriced house. It stays on Needs Matt, the card carries
    `engine { grade, open, walkAway }` on the cursor, and its why line reads
    "Price it on 12 Alder Ct: the engine has 238K (grade B) on the draft;
    the agent has waited 2 days". `passUnpriced` re-checks just before a
    pass, so one the engine priced A or B since the read stays too. There is no
    one-tap send on the card: Matt opens the draft, where the engine's
    numbers (and grade B's lower one) are shown, and sets the price.
  - The "Passes automatically …" date in the contact pane
    (`GET /api/dashboard/ghl/card` `needsMatt.passAt`) uses the same clock,
    and is empty for a house the engine priced at grade A or B.

**Land, a lot, a teardown, a canned close-out (2026-11-23 audit).**
`shared/lane-holds.js`, read by `evaluateReplyGates`:

- A reply to an agent that turns down land, a lot, a teardown, a
  multi-unit or a development site ("outside our lane", "not land
  development", "we don't do teardowns", "we only buy single-family"), or
  that passes on a text offering one, is held, never rewritten, closes
  nothing on the house, and lands here as paper: "They offered land, a lot,
  a teardown or a multi-unit on <street>: the bot's no is held, it's yours
  to look at". One such decline went to land that became a ~$4M contract.
- A canned close-out ("keep me in mind", "sounds lighter than what we
  usually go for", "anything rougher") to a text that named another house,
  a link, an address, a price or real work is held; one rewrite may ask for
  the details instead, else it lands here: "They handed us a house on
  <street> and the bot's canned pass is held". A text that calls the house
  turnkey, cosmetic, not a flip or in great shape still gets the pass.

**Holds Matt released (2026-12-31).** Matt, 12-30: "the conversational ai should just send these and i dont want to
have to think about it". Two switches under `conversationAi.release`, **both off by default** (Automation → Bot
replies → the auto-send settings). They are read only by a reply to someone's text (`letHeldKindsGo`,
ghl-broker/reply-agent.js), never by a text the machine starts.

- `wording` ("A reply the wording check caught"): a reply held only by the wording check (`shared/voice.js`, "reads
  like a machine: …") still gets its one rewrite. A clean rewrite goes. One the check catches again goes as first
  written. Two things wait whatever the switch says: a blank nobody filled, and the same text we already sent, word
  for word.
- `turnDowns` ("The bot's own no to a house"): the two holds above stop holding. The reply goes, the house files as
  passed (`investor_open`, a number we never sent on it closes), nothing is priced behind it, and a house they named
  with a full address still gets its logged row on Offers. **This is the hold that kept a ~$4M land deal alive.**
- Only those flags are dropped. A number not in the book, our fee or contract price, paper, partner terms, a counter,
  an opt-out, a stop of yours and every other flag hold exactly as before. What was dropped is kept on the draft as
  `letGo`.
- The other two kinds Matt released needed no new switch. A reply the bot couldn't place already goes at once
  (`autoSend.otherNow`, on in production); the ones still held came back empty or the model asked for a person.
  A homeowner's reply goes when `lotFinder.bot` is `"send"` (Autopilot → Lots; `"draft"` in production on 12-31).
  First texts to owners are a separate switch (`lotFinder.focus`) and stay paused.
- **A homeowner who mentions a lawyer is never answered by the machine** (`ownerLegalWords`, shared/lot-finder.js),
  whatever `lotFinder.bot` says: lawyer, attorney, sue, harassment, "report you", a scam, soliciting, "how did you
  get my number", "stop texting", "leave me alone", "remove me". Held for Matt with `needsHuman`, so the audit never
  releases it. Two owners threatened to sue on 2026-12-10. Always on; it only adds a hold.

**Matt's standing answers (2026-12-31).** Six questions stay his whatever the bot drafts, and each held reply
waited for him to type much the same thing. `conversationAi.standingLines` (`shared/standing-lines.js`; Automation →
Bot replies → What it may send → "Your standing answers") holds one answer of his for each, `{ enabled, text }`,
**every one off by default**; a line with no words can't be on. The words that ship are a first draft for him to
rewrite, and "do you wholesale" ships blank on purpose.

| Key | Their text | Read from |
|---|---|---|
| `proofOfFunds` | asks for proof of funds, and no other paper | `theirPaperTopics` |
| `paper` | sends or asks about paper to sign | `theirPaperTopics` |
| `commission` | asks about a commission or a referral fee | `partnerTerms` kind `referral_fee` |
| `listBack` | asks to list it back | `partnerTerms` kind `list_back` |
| `wholesale` | asks if we wholesale or assign | `asksIfWholesaler` |
| `afterPass` | says yes, or answers our own ask, on a house we passed on | `yesAfterPass` / `askedAfterPass` |

When a line is on, `runReply` (ghl-broker/reply-agent.js, just before the booking verdict) sends his text **in place
of the bot's draft**, at once, on the ordinary send path. All of these must hold, or the reply waits as before:

- an agent's text, not a call, not a homeowner, not an investor; no opt-out, no price with a condition on it
- exactly one of the six questions in their text (a second one, or an offer to work deals together, is his)
- not a counter, a call ask, a time to meet, or a crossed-up thread; a yes only for `afterPass`
- the reply could send at all: sends on, the bot on, no stop of his, nobody of ours on the thread, the channel allowed
- his words pass every gate except the wording check, read as the reply: a number not in the book, our fee, a link
  and the rest still hold. Only the question's own hold is dropped, and "is a person's call"
- that answer has not gone to this person before (`standing_line_sent` on the contact record; a record that can't be
  read counts as said)

The bot's own draft is kept on the row as `replyBeforeStanding`, the row carries `standingLine`, and the
`standing_line_sent` event (the key only, never anyone's words) posts once to Slack Needs Matt: first name, what they
asked about, the street. The row keeps `needsHuman`, because what comes next is still his: a second ask from the same
person is held.

A counter above our number has no line. The machine already answers it with our number (`counterHold`); what still
reaches Matt is a counter within `callWithinPct` (kept for a call), one on a number that never went out, or one where
he typed a different number. The counter-band ceiling is untouched.

**The float gate (2026-11-23 audit, neg-5).** `shared/float-hold.js`, asked
by `startProactive` before a price float and by the clean-underwrite send
(and its retry): no machine number on a house whose agent's latest word on
it is turnkey, remodeled, not a flip or excellent condition, and none within
12 hours of our own condition question unless they answered. Nothing goes
instead; the turnkey screen above passes the house with its note. A person
pressing Float still decides.

Nothing else lands there: counters, booked calls, calls (Manual Actions), passes,
promises, check-ins, closing tasks (the card stays in Contract) and buyers
stay the machine's or their own page's. The why is written once per thing to
the contact's "App ping why" field and a note (`needs_matt_noted`). A card
Matt drags out stays where he put it. Rules: `shared/needs-matt.js`; runner:
`ghl-broker/needs-matt.js` (every tick, 7am–9pm PT, cursor `needsMatt`);
the move: `shared/ghl-stages.js` planCard `needsMatt`.
`GET /api/dashboard/needs-matt` lists who's in it (ids and kinds, the house each one
is about, the `reason`, and `readAt`, when the list was read) and `heldReplies`, the replies to agents that wait for you,
newest first: their words, the house and why ours didn't go;
`POST /api/dashboard/needs-matt/run` is a dry run by default.

**An agent's yes, or an ask for the paper (2026-11-09).** The audit found 45
contacts with a held reply and their text unanswered. The ones closest to a
contract (a seller at our own number quoting our terms back, "what do you
want me to write up", proof of funds asked on our offer) were the machine's,
so nothing told Matt. Now, for a held agent reply (`shared/hand-off.js`
`closeSignal`, owner "ping"):

| Kind | When | The card says |
|---|---|---|
| yes | their text carries our cash number (within 0.5%) with the words of a written offer: and/or assigns, earnest or EMD, inspection, close in, buyer name (`quotesOurTerms`) | They quoted our terms back on <street>: confirm and send the email |
| yes | they're writing it up: "what do you want me to write up", "want me to put the offer together", "send it over to sign", "who do I make it out to" (`SIGNAL_RX.writing_up`, or the model's `dealSignal`) | They're writing it up on <street>: send the terms |
| paper | intent `proof_of_funds`, at once | They asked for proof of funds on <street> |
| paper | they ask for the terms (earnest, inspection days, the LLC or entity, ID, a buyer agency or brokerage form, "send it signed") in a question or a request (`asksForPaper`), and our number is out on that house: sent, countered, accepted, floated or hot | They asked about the paper on <street>: send the terms |
| paper | a call we owe (`call_owed`) after a text like those, on a house where our number is out | They sent terms on <street> and we said we'd call: call them or send the terms |

"I'll present it to the seller" stays the bot's, a counter stays on the
counter hold (unless it is our own number with terms: a counter at their
number that names ours on the way is still a counter), and buyers stay on
Deals. A no stays a no ("I won't write it up at that number"). Talk about
the house is not an ask: "inspection report attached", updates "made to"
the kitchen, a brokerage LLC in a signature, an MLS ID.

**Their yes on a house we closed.** When the house's current row says we
passed, they passed, no response or unavailable, a yes like those becomes a
`their_yes` row in the pipeline read (matched by house, `shared/pipeline.js`).
It outlives the draft: the bot's own reply, their next text and our 72-hour
pass don't settle it. A person does: sending or dismissing that reply, a text
or a call of his since, his own pass after it, or reopening the house. After
two weeks it's history (`THEIR_YES_DAYS`). On a live offer the hot flag and
Before you sign already carry a yes.

**Held replies to agents (2026-12-10 audit, BOTOUT-2, MO-1, BOT-5).** 89
held replies had an agent's text waiting, a median of 8 days, and 8 reached
Needs Matt: a buyer-rep agreement, a referral fee, a list-back. The machine
owned them and could never send them. Automation → Bot replies → Advanced →
**Held replies on the Needs you list** (`conversationAi.heldToNeedsMatt.enabled`, **off** by default)
puts them there as paper:

| When | The card says |
|---|---|
| a reply to an agent's text held for a person (the model's `needsHuman`, or a gate flag "a person's call", "your answer", "yours to") 4 working hours after their text, under 14 days old | Their text on <street> is held for you: <the hold's reason> |
| with **Also put replies the bot sent but flagged for you on the list** on too (`conversationAi.heldToNeedsMatt.sentFlagged`, **off** by default): a reply the bot sent itself (`autoSent`) with `needsHuman` set, in the last 7 days | The bot answered their text on <street> and flagged it for you: <the reason> |

- The sent half has its own switch because nobody has counted it: the
  conversation history route leaves `needsHuman` off, and with
  `autoSend.holdOnNeedsHuman` off flagged replies do send, so it could add up
  to about 56 agents at once and bury the held ones. Count it first:
  `POST /api/dashboard/needs-matt/run` (a dry run unless `dryRun: false`) returns
  `sentFlagged: { on, rows, adds }` with every switch off (`adds`: agents it
  would put on Needs Matt that aren't there already). The 15-minute tick
  reads nothing for it while held replies are off.
- The reason is the model's `humanReason` or the gate's flag, anything in
  quotes cut. Never their words, never the draft. It is the model's own
  line, so it can still paraphrase their ask or name them.
- It leaves on a text, email (his Gmail's `email_sent`), booked call or a
  call where somebody talked, after their text; on the reply sent or
  dismissed; or on a newer text of theirs, a draft of theirs in the held or
  recent drafts made after the held one, whatever became of it (a redraft of
  the same text doesn't count). That newer draft, answered or held, is what's
  current; one held for a person lands on its own. A reply of ours counts only
  that way: a scheduled reply to their earlier text can go after the held
  one by design and answers nothing. A flagged reply he sent himself never
  lands.
- Unanswered, it drops off Needs Matt once their text is 14 days old (a sent
  one after 7, sooner if the last 1000 drafts reach back less far). The
  reply stays on the Desk.

**Stranded asks (2026-12-12 audit).** Some held replies answer a real ask,
but the reason they're held isn't one that names a person, so nobody was told.
**Also put asks nobody is told about on Needs
Matt** (`conversationAi.heldToNeedsMatt.stranded`,
**off** by default, and only with held replies on) adds these
(`shared/stranded-asks.js`):

| Kind | What it is |
|---|---|
| `offer_stuck` | they asked for our offer in writing and there was no open offer to send |
| `your_thread` | Matt texted them by hand, they answered with a number or a question, and the bot stood aside |
| `held_question` | a plain question to us, our answer held only for its wording |
| `held_house` | a house that needs work, our answer held only for its wording |
| `counter_call` | they countered, called, and nobody has talked to them since (no draft behind it) |

- They land as paper, so the pass clock never touches them, and one contact
  is one row. They leave by the rules above.
- Left alone: owners on luxury lots, buyers, calls they asked for, small
  talk and opt-outs.
- Count it first: the `needs-matt/run` dry run counts them while it's off.
- Never: replies held only for wording ("reads like a machine", an empty
  draft, low confidence; about 41 of 76), counters, calls they asked for
  (Manual Actions), small talk, buyers, texts after a call. A held reply ranks
  under every other kind, so it never pushes a price card off the pass clock.
- Reads: the held drafts, the read's recent drafts (about the last 1000)
  and its timeline, plus one read of his sent emails over 14 days. It sends
  and holds nothing.
- Rules: `shared/needs-matt.js` `heldReplyReason`, `flaggedSentRows`.

**A done row clears (2026-12-10 audit, MO-4).** This one has **no switch**:
it runs from the deploy, with held replies to Needs Matt off. A row from a
held reply (a yes, a counter's price card, a lane hold, a held reply) clears
on the next read once our number went out on that house after their text: a
send or a float, matched by the row's offer or the draft's street, never
another house of theirs. A send counts when a channel worked: a letter whose
text and email both failed clears nothing. "Worked" is GHL taking it (the
send's `results.ok`), the same test that marks an offer out, not GHL's later
delivered status: delivery-watch.js checks reply texts, not offer letters.
That is on purpose for a yes waiting on the write-up ("send the terms"): the
letter is the answer, and the card would otherwise sit there after it went.
Two of the 24 live rows on 2026-12-10 cleared this way on the deploy (a
counter whose offer went after it, and a yes whose letter went after it,
GHL status `sent`); both GHL threads showed the matter done. An ask for proof of funds or the paper stays: a send
doesn't answer it. Our pass never clears a yes. A `number_owed` row on a house
the held sweep passed still stays on purpose (the agent hasn't heard).

A text GHL turns away without taking it (429 or 503) goes again after 10,
30 and 60 minutes before it comes back to a person
(`conversation-scheduler.js` SEND_RETRY_MINUTES). Any other failure may have
sent it, so it still comes back at once.

| Menu link | URL | Tabs |
|---|---|---|
| Automation | `https://<site>/autopilot?location_id={{location.id}}` | On & off · Scheduled & sent · Agent texts · Buyer texts · Bot replies |
| Reports | `https://<site>/reports?location_id={{location.id}}` | Activity · Results |
| Luxury | `https://<site>/luxury?location_id={{location.id}}` | Sellers · Builders, and the Lot finder; New offer starts as a luxury lot |

Offers leaves luxury lots out: it is the houses that come through listing agents. Deals shows every kind, with an Agent / Luxury switch when a tab holds both; Luxury has no deals page of its own. A luxury seller's offers are on Luxury → Sellers.

Cross-app links go through `messaging-app/src/links.js`.

## Automation → On & off (2026-12-16)

`/?view=advanced`. Answers one question first: is anything going out by itself?

- **The bar** (`StatusBar`, `AutopilotCard.jsx`) says automatic texts are on,
  paused, or switched off on the server, and how many are scheduled and waiting
  for you. Its one button pauses everything: `conversationAi.enabled` goes off
  after a confirm that says what stops and what doesn't. Turning it back on
  confirms too and says what starts. What it holds and doesn't is below.
- **What the pause holds** (`pause-button.test.mjs`). Every scheduled row in the
  outbox, whatever kind, goes back to a draft: follow-ups, check-ins, first
  texts, deal texts, promise texts, pass notes, walkthrough asks, lot owner
  texts, replies and emails. One written after the press is handed back when it
  comes due (`sendDueDrafts` `enabledFor`). The sweeps that start texts check the
  same switch, and a letter waiting to send itself waits.
- **What it doesn't hold.** A send already leaving when you press. Anything you
  send yourself. Texts GoHighLevel workflows send: the morning outreach sweep and
  its second workflow (`outreachAutopilot`) have their own switch on Agent texts
  and can still enroll agents while paused, when the first text is set to a
  GoHighLevel workflow.
- **Turning it back on** changes `conversationAi.enabled` and nothing else: what
  was off stays off, and lot owner texts stay paused while `lotFinder.focus` is
  `builders`. It schedules nothing. Held texts stay drafts, with one exception:
  the nightly check (and the daytime pass, if on) may send a held **reply** that
  passed every check and is under 3 days old (`releasableHeld`), and it can't tell
  one the pause held from any other.
- **The list** (`autopilotSummary`, `shared/graduation.js`) is one row per thing
  the app does by itself, in four groups: Agents, Luxury, Buyers, Behind the
  scenes. A row is **Sends by itself**, **Waits for you**, **Off** or **Stopped
  itself** (`SWITCH_LABEL`). The tab that owns a switch changes it ("Change").
  A test checks that no preset turns on automatic pricing or the lot finder.
- **What stopped itself** is the lane breaker's strip and the job trouble lines.
- **The folds** read only when opened (`Fold.jsx`): last night's check and
  the coach, background jobs with the week's errors, and the presets.
- **Reads.** `GET /api/dashboard/autopilot` (settings, one draft read, and the
  counts) and `GET /api/dashboard/jobs` (the job table and errors, no line
  build). Neither builds Today or the Line.

## Activity (Reports → Activity, `view=flow`)

`/reports?view=flow` — the river. Thirteen stages in two rows (acquisition:
found → first text → replied → talked → underwritten → floated → offered → countered
→ under contract; disposition: blasted → opened → buyer → assigned/closed),
each with its count in the window, a bar split violet (the machine on its
own) / grey (a person), and arrows carrying the share of the previous stage
that reached this one. Two arrows are cohorts (2026-10-02): **Replied** is the
share of agents first texted in the window who answered after it ("N of M
first-texted agents replied") — the tile itself still counts every agent who
said anything, old threads included, which read as 79% on 389 found. **Offered**
comes after Floated (the number goes by text, the written offer follows) and
its arrow is the share of the window's floats now on paper (`paperWent`). First
text's sub-line counts known agents texted about a new listing
(`agent_pulse_texted`, reason fresh_listing) without adding them to the tile. Under it "What happened": every movement in the window, newest first, filterable to
automatic / by a person / agents / buyers, with contact and offer
links. The page names the steps in plain words (`messaging-app/src/flow-words.js`);
the keys and the route are unchanged. Windows: today / 7 / 30 days, or a single past day. Polls every 30s
while visible, except a past day, which loads once. Pure builder
`shared/flow.js` (`buildFlow`, `machineDid`); route
`GET /api/dashboard/flow?days=&end=&tz_offset=`, kept 25 seconds a location
and window, one compute at a time (Hardening notes, 2026-11-09).
The timeline renderer is `messaging-app/src/EventFeed.jsx`, shared with the
contact drawer.

**Counting what happened (2026-11-09).** On 11-09 the Funnel read 76%
countered and 483% dead of sent, and Flow and Line double-counted. Compare
nothing across 2026-11-09 (`COUNTING_CHANGED`, `shared/funnel.js`; the routes
still return it, the pages stopped saying it on 2026-12-16).
- **Sent** is one rule everywhere, `wasSent(o)` (`shared/offer-stage.js`): a
  float that went (`floatSentAt`), a send that worked, a sent or accepted
  status, or a deal. Never the queue stamp (`proactive.realmCheckAt` /
  `takeCheckAt`), never a house we passed on before our number went.
- **Floated** counts `floatedAt()` (the float that went), dated when it went.
- **Offered** counts once per offer per window (an offer sent after its float
  and again "as promised" is one). **Assigned / closed** counts once per deal;
  **Buyer** once per deal and buyer.
- **Assigned / closed reads the deal (2026-12-10).** It counts the first
  `assigned` or `closed` in each deal's `stageHistory`, in the week it
  happened. The timeline's `deal_stage` rows came in copies (the live write,
  and the contact's ledger read back with no offer on it) and a deal assigned
  one week and closed the next counted twice: 29 over twelve weeks against 6
  real closes (audit FUN-08). A row counts only for an offer whose deal has
  no dated history; one with no offer on it never does.
- **Under contract**'s arrow is contracts over the prices agreed in the window
  (`priceAgreed`), not over counters; its sub-line says "of N prices agreed".
- **Machine, you, them.** Each tile splits `machine`, `you` and `them`
  (`person` stays as you + them). An agent replying or countering and a buyer
  opening or committing are theirs. Texts you typed (`hand_reply`, from GHL
  or the work pane) count as yours (`totals.messages.handTexts`).
- **Replied** counts each agent once from `inbound_received` when that event
  exists (the restart branch writes it on every inbound), else the drafter's
  `text_summary`.
- **"What happened to our offers"** (a fold on Results; `GET /api/dashboard/funnel`, `offerFunnel`): sent is
  `wasSent`, and each stage counts only when its own time is in the window.
  What they did with it (countered, accepted, passed, gone, no reply, we
  passed) counts only on an offer that was sent; a house we passed on before
  our number went is `passedUnsent`, said on the page. The rates are not
  those counts divided (2026-12-05: an offer sent before the window that
  ended inside it was divided by this window's sends, so dead of sent read
  116% and accepted of countered 167%). They are on `funnel.cohort`: the
  offers sent in the window and what became of each by its end, one outcome
  per offer (accepted or a deal, else dead, else open), so none passes 100%.
  The tab's Countered and Accepted tiles show those, "of the offers sent in
  this window"; the bars still count each stage on its own date. How follow-ups
  did is on Scheduled & sent; the route's `followUps` reads the outbox rows that
  went (`followUpsFromOutbox`). The response says
  `eventsTruncated` when the replies were more than one read holds.
- **The reply rate (2026-12-05; `offer-stats.js` since 2026-12-16).**
  Answered (countered, passed, accepted) of the current non-draft offers that
  `wasSent`; it read 35% for 64% while it counted every house we passed on
  before our number went.
- **Each "waiting on you" says what it counts (2026-12-05).** Follow-up's
  tile is **Waiting for you**. Automation → On & off says **N replies are
  waiting for you** (outbox drafts waiting on a person) and how many are set to send
  themselves, from the outbox's `counts: { draft, scheduled }`
  (`store.countReplyDrafts`, every row; the list still stops at 50 a status,
  and the line used to count the list). Its history tile is **Not sent yet ·
  30d**: it counts drafts, scheduled and sending replies, so it is not called
  held. The Needs you chip: see "One count for what needs me".
Check: `GET /api/dashboard/flow` → `countingChanged`, `stages[].you/them`;
`GET /api/dashboard/funnel` → `funnel.passedUnsent`, `funnel.cohort`, `followUps[].stopped`;
`GET /api/offers/automations/conversation` → `counts`.

**Talked, and useful replies (2026-10-15).** Of every step on the line, a
phone call best predicts a contract, and the river had no station for it.
Thirteen stages now: **Talked** sits after Replied and counts each agent once
with a real call in the window (`realCall`, `shared/talked-to.js`): a
connected `call_summary` of 45 seconds or more; with no length from GHL, a
transcribed call whose summary runs 200+ characters; or a call Matt logged by
hand (no GHL message behind it). Its arrow is talked ÷ replied. Underwritten's
arrow stays underwritten ÷ replied. Replied's sub-line adds **"N useful"**:
agents whose reply said something (a text whose intent isn't opt_out, other or
small_talk, that isn't a phone auto-reply or "stop texting me"), a real call,
or a house, referral, property detail or estimate they gave
(`house_mentioned`, `referral_mentioned`, `property_details`,
`agent_estimate` — read by the Flow route, kept out of the feed). The Line gets
the Talked station from the Flow, with no target. No switch: it only counts.
Lean offer rows also carry `leadSource` (`{ source }` off
`autoUnderwrite.leadSource`), so a row says "agent brought" without the
timeline. Check: `GET /api/dashboard/flow` → `stages[3].key === "talked"`;
`GET /api/dashboard/line` → a `talked` station.

## Line (Reports → Results, 2026-09-29)

**The page (2026-12-16).** Reports → Results (`view=line`) answers "what did we make, and what worked". In order: fees we made, a warning when new agents are drying up, "What happened to our offers" (a fold), how deals came to us, off-market vs listed, what buyers paid, then what we learned (three folds). The old Lessons link (`view=lessons`) lands here. A fold reads its data when it opens, so the page opens on one read. Every count on it is one row a house, the current one, as on Offers: `GET /api/dashboard/funnel` leaves out the rows `annotateCurrent` calls replaced, and the fold's "Since we started" line is `offerStats` (`offer-stats.js`) over the same book. The stations, waits, leaks, coverage and job rows below are still computed for Slack, the nightly audit and the On & off page's job list; they are no longer drawn here.

The whole business as one line, measured the way a factory floor is: is each station keeping pace, where does work wait, and what fell off with nothing scheduled. It only reads. Nothing on the page changes a price or a switch by itself; a setting lesson changes only when you press Apply.

**Where it lives.** `GET /api/dashboard/line` is kept a minute per location, one compute at a time; `?fresh=1` computes it again unless one is already running, which it joins (see Hardening notes, 2026-11-09). The arithmetic is in `shared/line.js`; the reads are in `ghl-broker/line.js` `lineFor`. The tab is `LineView.jsx`.

**Stations.** Flow's own counts (`buildFlow`) for the last 7 and 30 days, each station's rate a day, and its pace against a target.
- Targets are in Settings → Advanced → Targets (`settings.lineTargets`, `normalizeLineTargets`). Defaults are the Agent Method's: 10 new agents a day, 10 offers a day, 120 offers to a contract, 2 deals a month, $15K a deal, every replied agent touched in 21 days, every buyer in 30.
- The method line says what the month's offers should have made ("150 offers → 1.3 contracts expected") beside what they did.

**Supply (2026-10-15).** New-agent supply fell from 125 a day to 2 and
nothing said so. `supplyCheck` (`shared/line.js`, on `buildLine` as
`supply`) counts first texts over the last 7 days. Below
`lineTargets.minNewAgentsPerDay` (default 5; 0 turns it off; Settings → Advanced →
targets "Warn below") it is `low`. `why` reads the outreach sweep's last run
(`job_cursors` "outreach", `doc.last`):
- the autopilot is off, or the sweep has no run on record;
- the last run failed;
- the RentCast budget is spent;
- the Conversation AI's daily cap left no room;
- the pool is dry (no picks, "nobody new", or half the picks already in GHL).
Results shows a "New agents are drying up" card under the fees, with the
last sweep's counts (on file, picked, imported, already in GHL,
never-texted, off-market). Check: `GET /api/dashboard/line` → `supply`.

**Waiting between stations** (`cycleTimes`). Median and slowest-tenth days for each hop that *finished* in the last 30 days:
- priced → in front of the agent (letter or a float that went; since 2026-11-09 a queued float doesn't count);
- in front of them → their first answer;
- in front of them → a price agreed;
- agreed → contract;
- contract → first wave;
- contract → buyer committed;
- contract → assigned or closed.

**Leaks.** A leak is counted by the code that would have scheduled the work, so the Line and the machine never disagree:
- **Offers** (`nextFollowUp` on the current row of each house):
  - an open offer with nothing coming;
  - a machine clock more than 26 hours past due, which means a missed sweep.
  - Held replies, accepted offers waiting to be promoted, and floats the timer gave up on are shown as *waiting on you*. They aren't counted as leaks.
  - Deliberate stops (opted out, stopped by you, we passed, off market) aren't leaks. Neither is a passed offer whose check-ins finished: its agent belongs to the agent check-in from there.
- **Agents** (`planAgentPulse`) and **buyers** (`planBuyerPulse`): with a check-in off, everyone it would text is a leak — nothing will pick them up. With it on, those due beyond today's seats are **backlog**, counted apart: they're scheduled, just late. The buyer side also says how many workdays one pass through the pool takes, flagged when that's longer than the buyer touch target.
- **Deals** (the Today rows): nobody on it, blasted and nobody opened, buyers looked and nobody's committing, no buyer package, a stage lag, and a closing date or checklist item once it's *overdue*.

**Coverage.** The share of agents who have written back that were touched inside the check-in cadence, and the share of reachable buyers inside theirs.

**The jobs.** One row per durable job (`LINE_JOBS`, from `job_cursors` via `store.listJobCursors`, which reads only the run fields): when it last ran, whether it failed and why, or that it never ran. Whether a quiet job is switched off is Automation → On & off's to say. App errors from the last 7 days are grouped by area. Since 2026-11-09 the table also lists the Needs Matt list, the GHL call queue, the price scorecard, the thread reads, the card sync, the hand-reply read and Slack, and a run that ended in an error reads as failed; lateness (Slack → How it runs → Quiet failures) is reported in Slack, not yet on this page.

**Fees we made (2026-11-09).** `realizedFees` (`shared/line.js`, on `buildLine` as `fees`, from the whole deal documents) shows the fee in hand this Pacific month and this year, beside the target. A deal counts when it is first assigned or closed. The fee (`realizedFee`) is, in order: the outcome recorded at close (`deal.outcome.fee`, or its price less the contract), the committed buyer's agreed price less the contract, or a fee a person typed (`assignmentFeeSource: "you"`). A fee filled in from the setting at promote, or with no source said, is not real: those deals are counted as `unknown` and named on the card. Check: `GET /api/dashboard/line` → `fees.month`, `fees.ytd`.

**In front of the agent (2026-11-09).** The Paths, Kinds and Off-market tables count "In front of the agent" with `wasSent` (`shared/offer-stage.js`): a house we passed on unpriced and a float that was only queued no longer count. The Kinds card no longer says "on Today".

**The text scoreboard's job.** `LINE_JOBS` has `outreachScorecard` (see Follow-up → Text scoreboard), so a night it fails reads as failed here.

**What buyers paid** (`realizedPricing`, read-only). All-in (contract price + fee + repairs) as a share of ARV, scored from the whole deal documents the way Lessons reads them (the offer list is trimmed in SQL on Postgres and carries no ARV). It shows the median for deals that sold (buyer found, assigned, closed) and for deals that died, beside the offer setting (`maoPctOfArv`). The 2026-09-10 post-mortem found the sold deals near 70% and the dead ones asking 74–82%. The page keeps that evidence current and changes nothing.

**Last night's leaks on Today.** The nightly audit runs `lineFor` after its sweep and keeps `leakSummary` on its result (`audit.leaks`). Today's status strip shows "Leaks last night: N", linking to this tab, with the backlog beside it ("· M waiting for a check-in seat"). N counts what fell off, not what waits on you or waits for a seat.

## Machine health — the keys, the stoppers, the red line (2026-11-23)

The 11-11 Apify outage ran a week before anyone saw it: the only warnings
were a #machine line nobody was tagged on and a row on the old Line page. Now:

- **Key check** (`ghl-broker/key-health.js`, off until `keyHealth.enabled`;
  turn it on with `PATCH /api/offers/settings { "keyHealth": { "enabled": true } }`).
  From 7am Pacific on the tick: Apify `GET /v2/users/me` and
  `/v2/users/me/limits`, and Anthropic's models list (one row). All free.
  RentCast, Tracerfy, RealEstateAPI and Bricked have no free signed-in read,
  so they are not checked. A key its provider rejects (401/402/403) is read
  again every hour until it works. Kept on the `keyHealth` cursor; on the
  Line as "Key check".
- **#machine**: a rejected key is an @Matt line the first day and every day
  it lasts; Apify past 80% of its monthly limit is its own line. Key lines
  come only while the check is switched on and from a read in the last 26
  hours, so a key fixed after the check stopped never stays red (the check
  itself stopping is its own "Key check hasn't run" line). Failures that
  stop the business (`shared/machine-health.js`: an auth failure in a revenue
  lane today, Pacific, or a switched-on revenue job that stopped, failed
  twice today, or failed on a rejected key) @mention Matt once a day while
  they last. The @Matt lines wait for 7am Pacific; the strip shows them at
  once. A status code counts only beside a provider or HTTP word ("Apify
  401", "HTTP 403", "GHL 502") or on its own, never a street number. Other
  errors are told as before, untagged.
- **The red line** on Offers and Deals (`MachineTrouble.jsx`) reads
  `GET /api/dashboard/machine`: two small cursors (`keyHealth`, and
  `machineTrouble`, which the Slack runner writes each tick) and the
  settings row (is the key check on). Hidden when all is well; stoppers
  older than an hour are dropped, so with Slack off only the key lines show.
- **The amber line** under it (2026-12-10 audit R3): what's degraded but not
  stopped. On 12-10 the strip was empty while Bricked had refused every call
  for two weeks, seven stopped underwrites waited on a retry that couldn't
  come, and the buyer pulse started 30 and drafted none. Now, at most four
  amber lines, always after the red ones, from the same route (read again
  every five minutes per location; `?fresh=1` reads now):
  - a paid provider (Bricked, Apify, RentCast, RealEstateAPI) that refused
    two or more underwrites, the last in the past day. Each run keeps its
    refusal as an app error under `underwrite-provider` (provider, status
    and the provider's words, the job id; never the house), and the offer
    keeps `autoUnderwrite.providerFailed` ("Bricked 402"). Not a stopper
    area: #machine tells it once as a new error, no daily @Matt. The line
    says when it started: today, yesterday, a weekday within the week, else
    the date ("since Nov 27, 13 days ago"). A provider back to refusing
    after three quiet days (the row's `reopenedAt`) reads "refused
    underwrites again since …", with no count: the row's count still holds
    the old outage;
  - stopped-early underwrites with no number that no retry will reach, and
    why (the Today timers off, or the key check off so a refused key never
    reads good again). Price or pass them by hand;
  - a pulse (buyer or agent check-in) whose latest day in the last 26 hours
    started 10 or more and drafted none.
  Display only: nothing retries, sends or closes from these lines.
- **The lot finder's builder scan** keeps Apify's own reason beside its
  status ("Apify 403 — Apify said: …"), so a usage limit reads apart from a
  rejected key, and the first failure of a run is an app error under
  `lot-finder` (an Apify 401/402/403 there is a stopper, as before for that
  area: the red line, and #machine's @Matt once a day while it lasts).
- **The outreach listing check** asks Apify whether the token works before
  the day's pull, so a rejected token stops the day before any RentCast
  request is spent.
- **Late jobs**: the switchboard (`job-switches.js`) now reads the switches
  of the outreach sweep, follow-up sweep, both check-ins, price watch, the
  delivery check (every 2 hours), the daytime pass, buyer waves, tier check,
  lot finder and gatekeeper line, so one that stops is called late. A workday
  with no finished outreach run by 1pm Pacific (or two hours after its start
  hour, if later) gets the empty-day line.
- **Underwrites a provider killed** (`shared/underwrite-retry.js`): the Today
  timer (`driver.timers`) retries a book draft held "stopped early" on a
  provider's error once — a network failure any time, a rejected key once the
  key check reads that key good — stamped `autoUnderwrite.retriedAt`. Never
  on a house with a hand-priced or priced row, a later row, a sent number or
  a pass or a house gone from the market, on either spelling. Rows over 21
  days old are left; five a pass at most, through the same daily cap and
  dry-run switch as every conversation underwrite. The Needs Matt clock
  holds the card only while a retry can still come (`waitsOnRetry`: the
  timers on, the row 21 days old or younger, not retried, nobody's number on
  the house, and for a rejected key the key check on and the provider named
  in the error). A card no retry will reach is on the normal clock; after a
  retry, the clock counts from the retry.

## Follow-up (Automation → Scheduled & sent, 2026-10-17)

Matt couldn't see what follow-up the app was generating, or what was queued for any one agent, offer or buyer. The answer was spread over the Offers column (offers only, next touch only), the check-in plan, the follow-ups preview and the Line, and buyers had nothing. This page puts it in one place, laid out like his sketch. It only reads.

**Where it lives.** `/?view=followup` (the old `/reports?view=followup` still lands; `&period=today|week|month|ytd` opens a period). The route is `GET /api/dashboard/followup?period=`, kept a minute per location and period, one compute at a time (`?fresh=1` computes it again, or joins one already running). The rows behind a bar or a row come from `GET /api/dashboard/followup/items?period=&bucket=|mechanism=|group=|state=`, capped at 300.
- Arithmetic and catalog: `shared/follow-up-engine.js` (`buildFollowUpEngine`, `FOLLOW_UP_MECHANISMS`).
- Reads: `ghl-broker/follow-up-engine.js` (`followUpEngineFor`).
- Page: `messaging-app/src/FollowUpView.jsx`.

**Periods.** These are Pacific calendar periods that contain now:
- Today, by the hour.
- This week (Monday to Sunday) and this month, by the day.
- Year to date, by the week, plus the next 30 days.

The past part of a period counts what went; the rest counts what's coming.

**Blocks.** One row per mechanism, keyed to the `outbound.kind` its drafts carry, so a count is the texts that kind sent:

| Block | Rows |
|---|---|
| Agent outreach | First text (`outreach_open`), First text from GoHighLevel |
| Agent follow-up | Agent check-in (`agent_pulse`), Matt's 15, Cold-agent follow-up (`outreach_nudge`), GoHighLevel follow-up, Check-in they asked for (`checkin_due`), Promise we made (`promise_due`), Address chase, Missing facts on a house (`take_ask`, `kind_pass`) |
| Offer follow-up · sent | Offer nudge, Push to paper (`hot_push`), Counter hold check-in (`counter_nudge`), Written offer after a float, Float our number (`take_check`/`realm_check`) |
| Offer follow-up · passed | Relisted house check-in (`passed_checkin`), Second look, Price drop |
| Buyers | Buyer check-in (`buyer_pulse`), Deal sent / catch-up (`blast_open`), Deal follow-up, Walkthrough reminder / follow-up (`showing_*`) |

Each row shows:
- what starts it, in words built from the live settings;
- its status, read from the same gates the sender checks;
- sent;
- replied: they answered within 72 hours, before our next text (last touch takes the credit);
- stopped (2026-11-09): that answer was a STOP (their words, `stopReply`; an `opt_out` read; or GHL's DND, `unsubscribed`). It is counted as stopped, never as replied, and shows as "N stopped (x%)" beside replied;
- next touches;
- next send.

The page leaves out:
- a person's own texts: `check_in`, `partner_answer`, `showing_ask`;
- replies;
- the retired `blast_nudge` and `dataroom_nudge`.

A test fails if a new `OUTBOUND_KINDS` entry has no row and isn't on that list.

**First touches.** First texts, the float and a deal's first wave are shown but not counted in the follow-up totals.

**Status.**
- **Sends by itself**.
- **Waits for you**: it is written and held for you. For example, the kind isn't on the auto-send list, a feature's own autoSend is off, or `CARD_SENDS_ENABLED` / `DISPO_BLASTS_ENABLED` is off.
- **Off**: nothing is written.
- **Sent by GoHighLevel**: a workflow, outside the app's outbox.

With the server's send switch off, one line at the top says so instead of every row.

Hover the pill for the job's last run.

**Where each number comes from.**
- **Sent.** From the send events, which are written when a text actually leaves and are never pruned:
  - `outreach_sent`
  - `outreach_enrolled`
  - `agent_pulse_texted`
  - `pulse_texted`
  - `blast_sent`
  - `second_look_sent`
  - `offer_sent` with `by` of `after_float` or `after_answer`

  Every other kind is counted from the outbox's sent rows (`store.listReplyDraftLedger`, trimmed in SQL). The outbox keeps those rows `retentionDays` (180), so on Year to date the page says where those counts begin.
- **`follow_up_sent` is never counted.** It is the sweep's claim, written before a draft exists.
- **Queued.** Outbox rows with a send time. These are exact, and a queued row stands in for the plan on the same contact and offer.
- **Waiting on you.** Machine drafts held under 7 days old (`staleHeld`).
- **Planned.** Each sweep's own planner:

  | Rows | Planner |
  |---|---|
  | Offer nudge, push to paper, relisted check-in, machine float | `nextFollowUp` on each house's current offer |
  | Agent check-in | `planAgentPulse` verdicts, rolled onto the weekday noon runs at `dailyCap` |
  | Buyer check-in | `planBuyerPulse` picks; the rest of the due buyers at the daily cap |
  | Cold-agent follow-up, deal follow-up | `outreachCandidates` / `investorCandidates` with `nextRungAt` |
  | Counter hold check-in | `holdState` |
  | Written offer after a float | `paperAfterSilenceDue` plus `addWorkingHours` |
  | Address chase | `addressChaseRungs` |
  | Deal catch-up | `catchUpDue`, at the next morning run |
  | Walkthrough texts | `showingTouches` |
  | Check-in they asked for, promise we made | their `dueAt` |

  Times land on the job's real run: the 16:00 UTC sweep, the noon check-in, machine hours.
- **One text a morning per contact.** The page keeps the sweep's order: push to paper, nudge, counter, passed, cold.

**What it can't promise.**
- A plan isn't a guarantee. The weekly per-contact cap, the model holding a draft, and a thread-health stand-down can't be seen ahead.
- Next touches counts each thread's next touch only, so a month undercounts a ladder's later rungs.
- Some rows depend on something that hasn't happened yet: a price drop, a held underwrite, a deal's first wave, the audit's stalled-counter nudge. These show "—" with what sets them off, never a made-up zero.
- A second look is picked each morning, so only today's is known.
- If GHL's Tier 2/3 cards can't be read, the page says so: agents who are only on a card are missing from the check-in plan.

**Tiles.**
- Agents reached out to / responded: Flow's own first-text cohort (`buildFlow().cohort`).
- Follow-ups sent, with the replied share and the stopped count and share.
- Coming up: scheduled plus planned.
- Waiting for you: the ones held for your Send.
- Live offers with nothing scheduled: `offerLeaks`, the Line's own count.

Check: `GET /api/dashboard/followup?period=week` → `kpis`, `groups[].mechanisms[]`.

**Text scoreboard (2026-11-09).** Which first text, follow-up and check-in wins. Nothing said: the recent-lister first texts ran about 11% opt-outs and no houses, and only a hand read found it. Report only: nothing retires a text or changes a setting.
- **What each send records.** `outreach_sent` carries `standard: { set, index, templateHash }` when one of Matt's fixed texts went (`templateHash` is a fingerprint of the unfilled text, `shared/outreach-scorecard.js`, so a rewritten text scores apart). A cold agent's follow-up writes `outreach_nudge_sent { step, set, index, templateHash }` when it actually goes (the sweep's `follow_up_sent` is a claim). A check-in's `agent_pulse_texted` carries `standard` and `detailKind` when the draft has one (last words, street, listing, personal, past deal, town, none; the check-in composer fills it). The outbox ledger keeps `outbound.standard` and `detailKind`, so texts sent before these stamps (and follow-ups from before `outreach_nudge_sent`) are read back from the outbox rows still kept, within the read's 120 days.
- **The nightly read.** `ghl-broker/outreach-scorecard.js` on the tick at 4am Pacific (cursor `outreachScorecard`, written before the run; a failed or vanished run retried for three hours, at most 3 tries; once a night). It reads 150 days of events, the sent outbox, the offer book and the outreach hooks once, and keeps the card on the cursor (`doc.last.card`). It sends nothing and spends nothing, so it has no switch.
- **The card** (`buildOutreachScorecard`). Texts sent 7 or more days ago (newer ones are counted as "left out", not as unanswered), grouped by text (its fingerprint, else its set and place, else "written by the model" or the GHL workflow), opening move, length, county, day sent, who sent it, follow-up step, and what a check-in named. Per group: sent, a useful reply in 3 and 7 days, a STOP within 72 hours, a real call within 14 days, a house named within 14 days, an offer (lead source hook or agent brought) whose number went out (`wasSent`, `shared/offer-stage.js`) within 30 days, dated when it went, and a deal still live or closed (never one that fell through; a draft or an unpriced row is not an offer, 2026-12-05). Each answer goes to the last text we sent them before it. A STOP is stopped, not replied. Groups under 30 sends are greyed.
- **Where it shows.** Automation → Scheduled & sent (follow-ups first) and Automation → Agent texts ("How these texts did", first texts first), from `GET /api/dashboard/outreach-scorecard`, which only reads the kept card.
Check: `GET /api/dashboard/outreach-scorecard` → `card.kinds.first_text.dims.template`.

## Contact record (the app is the system of record; GHL is the digest)

Every agent and investor has a record in the app: **facts** with provenance
(what they buy, what they've told us, their brokerage, the property they're
on about — each with where it came from and when) and an append-only
**timeline** (every offer, revision, counter, pass, deal stage, blast,
dataroom link and view, conversation summary, sweep run, tag change, note).
Two tables, `contact_profiles` and `contact_events`; the dispo `investors`
re-sync never touches them and nothing is ever dropped for length.

**GHL's custom fields keep their exact meaning.** `personal_details`,
`buybox_*`, `agent_deal_history` and the rest are now a *digest* rendered
from the record: every writer that used to write only to GHL first records
to the app, then makes the same GHL write it always made (the tests assert
the payload is byte-identical). Your workflows, tags and filters see no
change. What changed is that the record behind them is complete — a ledger
field that drops its oldest lines at 2,000 characters is a summary, and now
it is only a summary.

**Precedence.** The record wins where it has a value; GHL fills the gaps. A
field someone typed straight into GHL is pulled into the record as a fact
with source `operator` on the next drawer open, dispo sync, or backfill.
GHL never deletes anything from the record. Deleting is a drawer action:
removing a fact there leaves a tombstone (the sweep cannot put it back) and
re-renders the GHL field without it.

**The drawer.** Click any contact name — an outbox row, a deal's agent or
buyer, an offer in History, an investor in the book — and their record
slides in on either host; `?contact=<id>` deep-links to it. Facts wear a
source chip: violet "automatic" when they were read from a text, a call or the sweep,
slate when a person stated them or a record produced them. Add a fact there
and it projects into GHL the same way. "Pull from GHL" re-reads the contact.
Since 2026-12-16 the drawer opens on the conversation with the reply box under
it, then their offers and deals (a click opens the offer here, Cmd-click a
tab); everything else is folded under **Details and history**. The reply box
(2026-12-10, audit UX10-F5) is the work pane's, so a lot owner, a Needs Matt item with no offer, or a buyer
outside a deal can be answered without GHL: the bot's one open draft when it
has one (Send, Dismiss, Hold, through the outbox), else a plain box that goes
out as you (`POST /api/contacts/:id/reply`, the bot leaves the thread to you
for three days). Same switch: with `CARD_SENDS_ENABLED` off it previews only.
Only that preview says when they opted out ("They opted out (texted STOP)");
with sends on the box sends with no warning, like every reply box (your own
text still goes, Matt 2026-11-09). The drawer's box doesn't take a Hold's
words; those go to the work pane's box. Still no list of past drafts.

**The pane's strip** (2026-10-01). `GET /api/contacts/:id/timeline?offerId=&party=`
(`ghl-broker/contact-timeline.js`) is the work pane's header: the house's
moments (`shared/deal-moments.js` — priced, the letter going out, nudges
that actually went, their texts, counters, re-quotes, agreed, hot, the deal,
calls, stop / pause / pace; runs of the same moment collapse to "×N"; a
sent text the delivery watch marked failed or undelivered is "bot reply
didn't arrive (the carrier blocked it)", never "bot replied", 2026-12-10), the
next move (`nextFollowUp`), and the Bot menu's state (`botHold`, `paceOf`,
the profile's stop-bot tag as last seen in GHL, an unsubscribe). One
person's reads, no GHL call. A moment carries no message words, phone,
email or typed reason. `GET /api/offers?contact_id=&next=1` reads one person
too (`attachNextFollowUpsFor`), and `GET /automations/conversation?contact_id=`
returns that person's open drafts. `?party=investor&answers=1` returns the
buyers' open drafts that answer something they wrote, none the machine
started, up to 200 a status (Deals' "Buyer replied: held", 2026-12-05).

**Fill it once.** Settings → Advanced → *Contact record* → **Fill the record** walks
every offer, deal, draft and dataroom invite in the app (no GHL calls), then
reads each contact from GHL once (150 ms apart) and files its fields and
ledger lines. Every event carries a dedupe key, so a line the app derives
from an offer and the same line GHL already holds land on one row; running
it again reports 0 new. Operator-triggered, never on boot.

**What the model reads.** The prompt builders take the record first: the
newest twelve ledger events rendered in the same line format, and facts
laid over the GHL fields (record wins, GHL fills). A contact with an empty
record reads exactly as before — the test asserts it byte for byte. The
auto-underwriter's Subject Property read prefers the record's aim over the
field; the dispo sync reconciles each investor from the contact it already
holds and renders the cache's buy box record-first.

**File store.** Without `DATABASE_URL` the record lives in `data/store.json`
under `contactProfiles` and `contactEvents`, never pruned — fine for dev,
not a production shape.

## Slack (2026-10-24)

Matt, 2026-10-24: one place he (and later a VA on acquisitions or
dispositions) can watch the app work in real time. **The app is the source,
not GHL.** GHL's stages are a projection of the offers, so only the app can
say why: the held reasons, their number against ours, which house. No GHL
workflow posts to Slack.

**What a message carries** (Matt's call): the house, our number and theirs,
the stage, the person's **first name**, a one-line summary of what they said
(scrubbed of phones and emails, about 140 characters), and links to the app
and GHL. It never carries a phone, an email, a full name, or the words of a
text.

### Channels

| Stream (`saved.slack.streams`) | Channel | What posts |
|---|---|---|
| needsMatt | `#needs-matt` | What lands in GHL's **Needs Matt** stage (needs-matt.js's list): a yes to approve, paper to sign, a house to price. Once each, with an @-mention. With `ghlStages` off, the GHL ping rows (`pingReasons`) instead. Since 2026-11-10 also someone asking for a call or a walkthrough, or naming a time (`call_wanted`, from the event sweep, a post of its own with an @-mention: first name, the house, the time words). Since 2026-11-24 also a lot owner or a gatekeeper the machine wrote to answering (`lot_owner_replied` / `gatekeeper_replied` → `owner_answered` / `gatekeeper_answered`: first name, the street, "answered — call"; one a person a Pacific day, by the route's own `claim` key) |
| acquisitions | `#acquisitions` | **The Tier 1 list** (Matt, 2026-10-25: "just the tier 1s that have been flagged, not the back-and-forth"). The only post in the channel is a house reaching Tier 1 (`tier1_added`, a card moved to Tier 1), once per house. The post is itemized, one thing a line, with the links underneath: **Tier 1 flagged: <street>**, Agent (full name — from the record, else read from GHL), Address (full), Description (the summary of what they said, else why it's Tier 1). Its offer sent or revised, counter, in the realm, hot, agreed, contract, underwrite result and pass reply quietly in that thread, never in the channel feed, and only once the thread exists. A house an agent merely named isn't posted |
| underwrites | `#underwrites` | **Real underwrites only**: a run that prices the house, edited in place from running to priced (number, ARV, rehab), held (the reasons) or failed. A skeleton or draft-only run (`autoUnderwriteMode` skeleton/draft, Matt prices by hand, 2026-10-25) only makes a draft: it posts nowhere, here or in the house's Tier 1 thread. With skeleton on, this channel is nearly silent (only full runs a person starts). Also an address that left the queue without running |
| dispositions | `#dispositions` | **One thread per deal**: the new deal (contract, fee, closing), each wave of buyer texts as one line ("sent to 25 buyers"), a buyer looking, passing or committed, the package opened, a walkthrough booked, the stage. Closed and fell through also show in the channel |
| machine | `#machine` | A new kind of app error (once per fingerprint), the same error back after three quiet days (once per comeback), a scheduled job whose last run failed (once per run; a 15-minute job once a day), and a switched-on job that stopped running (once per stall). Mute it |
| daily | `#daily` | `morningHour` (7am): the last 24 hours in numbers, and yesterday's AI spend. `eveningHour` (7pm): the evening digest (`shared/digest.js`) by street, plus the machine's failures, the late jobs, last night's leak count and the houses passed unpriced today |

### How it runs

**Code.** The rules live in `shared/slack-notify.js`: routing, thread keys,
and the words. `ghl-broker/slack-notify.js` reads, claims and posts.

**Texts nobody answered (2026-12-10).** The evening digest (`buildDigest`,
also `GET /api/dashboard/digest`) counts a text you answered by hand as
answered: a contact whose newest text's draft the hand-reply path stood
aside (`answeredBy: "you"`) is skipped. A text that came in after that is
still unanswered: the stand-aside's `dismissedAt` is when the sweep ran, not
when you texted. A plain dismissal still lists. Before this 3 of 8 "unanswered" had a hand text
within an hour, both seller yeses among them (audit L5).

**Event sweep.** It runs on its own 60-second loop (`broker.js`) and reads
`contact_events` from the last 6 hours.

**Everything else.** Needs Matt, the machine posts and the two daily posts run
on the 15-minute tick (TICK_JOBS area `slack`). They come after `needs-matt`,
so each tick reads that tick's list. The daily posts use `daily-gate.js`.

**Claims.** Each post's claim and each thread's `ts` are kept on job cursors:

- `slack`: events and threads;
- `slackPings`: needs-Matt and machine posts;
- `slackMorning` and `slackEvening`: the two daily posts.

The claims are not on the contact's timeline, so a notice doesn't clutter
anyone's history. Each claim is written **before** the post.

**Failures.** A post Slack refuses (for example `not_in_channel`) keeps its
claim and becomes an `app_errors` row in area `slack`. A rate limit gives the
claim back and stops the run. A run makes at most 30 posts.

**First switch-on.** The first run after Slack is switched on only marks the
start (`since`), so no history is posted. Open Needs Matt items do post.

**Quiet failures (2026-11-09).** A job that stopped, a link that broke and
last night's leaks used to reach nobody. Now:

- **Errors that come back.** `app_errors.reopened_at` is set when an error
  returns after three or more quiet days (`APP_ERROR_REOPEN_DAYS`, both store
  backends). `#machine` posts a new error once (`err:<fingerprint>`) and a
  comeback once more ("Error back in", `err:<fingerprint>:<reopenedAt>`).
- **Failed jobs.** `lineJobs` (`shared/line.js`) counts a run whose `last.error`
  is set as failed, unless the job calls that error soft (Slack's own rate
  limit). A 15-minute job that keeps failing posts once a Pacific day, not
  every tick. Slack's own job is never posted to Slack; the evening post and
  the Line list it.
- **Late jobs.** `LINE_JOBS` now lists `needsMatt`, `ghlCalls`,
  `priceScorecard`, `threadReads`, `cardSync`, `handReplies` and `slack`,
  each with its cadence. A job is late at more than twice its cadence,
  counted only in its own time (its Pacific `hours`, Monday to Friday for a
  workday job), and only while its switch is on. `ghl-broker/job-switches.js`
  reads each switch the way the job does; a job it doesn't name is never
  late. A late job posts to `#machine` once per stall and is listed in the
  evening post ("Late: Needs Matt list (last ran 2.5h ago)").
- **Leaks.** The evening post carries "Leaks last night: N (…)" from the
  nightly audit's `last.leaks` (the Line's arithmetic), "tonight" when the
  audit finished in the last six hours, nothing when it's more than 30 hours
  old. It also carries "Passed unpriced today: N", the houses the Needs Matt
  clock passed with no price (`passReason` quiet, by needs-matt;
  `shared/line.js passedUnpriced`).
- **Spend.** The morning post carries "AI spend <day>: $X over N calls" with
  the two costliest features, and how many calls were on a model with no
  price (`ai-spend.js yesterdaySpend`). The day is the ledger's UTC day.
- **Nightly gates.** The audit and the coach use `daily-gate.js claimDailyRun`:
  the night may start anywhere in its window, so a deploy across 7pm (8pm for
  the coach) no longer skips it. A run by hand still doesn't count as the
  night's (`conversation-audit.js nightClock`).
- **Gmail.** A 401 or 403, or a refresh token Google refuses, is an `app_errors`
  row in area `gmail`, once per run, beside the draft's warning.

**Underwrite events.** Underwrites leave events now:
`underwrite_started`, `underwrite_held`, `underwrite_done` and
`underwrite_failed`, written by `auto-underwrite.js recordRun` with
`data.jobId`. `underwrite_started` is written only past the skeleton and
draft-only stops (a run that will price). A draft hold carries
`data.draftOnly`, and Slack skips it. The Offers "Underwrites" strip, which hid
those rows so its Retry (a full paid run) couldn't be pressed on a draft, went on 2026-12-16. Runs are in memory, so these are what the timeline and Slack
read. Dry runs and form fills leave none.

**Hot.** Hot is read from the deal-history note "hot — close to a contract"
or "flagged hot — close to a contract".

### Status emoji (2026-10-25)

Matt: "Slack to be a living record of what's been done". Glance at a channel
and see what happened to each house.

The post that opened a thread carries **one status emoji**: a reaction by the
bot. It also carries a **Status:** line under its first line, for example
"Status: ❌ We passed — too turnkey (Oct 25)". Both move when the offer moves,
within a minute, by the minute loop.

**One house, one thread.** A house is its house number plus street, give or
take the suffix (`houseKey`, `sameStreetLoose`): "3 Horizon Hill" and "3 Horizon
Hill Ln" are one house.

- A second agent raising a house that's already in the channel adds one line
  in its thread ("also flagged by <name>"), once per agent.
- The house's status is the furthest along of every agent's current offer
  (`houseStatus`, using `resolveHouse`). One agent passing doesn't close a house
  another agent is hot on.

**Acquisitions** (`acquisitionStatus`, from `shared/offer-stage.js` offerStage):

| Emoji | Means |
|---|---|
| (none) | Waiting on us (a draft) |
| 📤 | Offer sent, with our number |
| ↔️ | They countered |
| 🔥 | Hot |
| ✅ | Agreed, under contract, or closed |
| ❌ | We passed (with the reason), they passed, no longer available, no response, or the deal fell through |

**Dispositions** (`dispositionStatus`):

| Emoji | Means |
|---|---|
| 📣 | Sent to buyers |
| 👀 | N buyers looking. A pre-sale pitch alone doesn't count |
| 🤝 | Buyer committed, or buyer found |
| 📝 | Assigned |
| 🏆 | Closed |
| ❌ | Fell through |

**How it runs.**

- **One direction only:** app → Slack. Reactions people add are theirs and
  change nothing in the app, and the bot never touches them.
- **What it remembers:** each thread entry on the `slack` cursor keeps the
  opening post's blocks, `offerId`, `statusEmoji` and `statusLabel`.
- **When it updates:** any routed event on the house or deal triggers a status
  pass (`syncStatuses`). Hot taken off is a silent `statusOnly` route.
- **Older posts:** a backfill with `refresh: true` puts statuses on posts that
  were made before statuses existed.

**Reconcile (2026-10-26).** Every tick, `reconcileSlack` reads every
remembered house and deal post, asks the app (`statusOf`) and fixes what
differs. It runs under the minute loop's lock, and its summary is
`last.events.reconcile` in `GET /api/dashboard/slack`. A status that moved
with no event the minute loop could tie to the house is right within 15
minutes. It came from Matt, 2026-10-26: "some … aren't getting tagged".

`POST /api/dashboard/slack/run` with `{ what: "reconcile" }` checks by hand:

- **Dry run** (the default): one row per post, with what Slack shows, what the
  app says, the offers on the house, and why it can't tell ("no offer on this
  house in the app").
- **`dryRun: false`** fixes what differs.
- **`force: true`** puts every reaction and Status line back, whatever was
  remembered.

A thread that never stored its address is matched on its key.

**A Tier 1 house with no offer row** (a house an agent raised, or a draft
deleted or renamed since). The status comes from the first of these that
applies:

1. The agent's own raise of it (`shared/ghl-stages.js` raisedHouses). Still
   open shows nothing. Closed shows ❌ with why: turnkey, they passed, gone, or
   passed from Tier 1.
2. The Tier 1 list's record. Passed shows ❌ "Passed from Tier 1"; added back
   clears it.
3. The agent's one house in the app. This is used only when the post can't
   name its house (no house number) or its draft is gone. A numbered house never
   borrows another house's status.

This applies both in the minute loop and in the reconcile. The preview's `via`
says which rule decided each post.

**Missing permission.** The reaction needs the bot scope `reactions:write`.
Without it the Status line still moves, and the run's `statusError` says
"add the reactions:write scope". To fix it:

1. Add the scope to the manifest (App Manifest → `oauth_config.scopes.bot`).
2. Click **Reinstall to Workspace**.
3. Run a refresh backfill.

### Setup

1. **Workspace and channels.**
   - Create a workspace at slack.com/get-started.
   - Create `#needs-matt`, `#acquisitions`, `#underwrites`, `#dispositions`,
     `#machine` and `#daily`.
2. **The Slack app.**
   - At api.slack.com/apps, choose **Create New App → From a manifest** and
     pick the workspace.
   - Paste the manifest below.
   - Choose **Install to Workspace**.
   - Copy the **Bot User OAuth Token** (`xoxb-…`).

   ```yaml
   display_information:
     name: Shep Flips Bot
   features:
     bot_user:
       display_name: Shep Flips
       always_online: true
   oauth_config:
     scopes:
       bot:
         - chat:write
         - reactions:write
   ```
3. **Invite the bot.** In each channel, run `/invite @Shep Flips`.
4. **Collect the ids.**
   - A channel's id is at the bottom of the channel's name → About (`C0…`). A
     pasted channel link works too.
   - Your member id is under your profile → ⋯ → Copy member ID (`U0…`).
5. **Settings → Alerts → Slack.**
   - Paste the token, the channel ids and your member id.
   - Switch on the streams you want, then **Send to Slack**.
   - **Save**, then **Send test**: each channel that's set gets a hello and the
     result shows ✓/✗ per channel.

### Checking it

- `GET /api/dashboard/slack` shows:
  - the setting;
  - whether the token is set;
  - each cursor's last run (counts and kinds, no words);
  - how many threads are remembered.
- `POST /api/dashboard/slack/run` with `{ what: "events" | "pings" }` is a dry
  run by default: it lists what would post. With `{ what: "morning" | "evening" }`
  it posts that read now.
- **Backfill:** `{ what: "events", since: "<ISO>", dryRun: false }` posts what
  happened since then, at most 48 hours back.
  - Run it with `dryRun` (the default) first: it previews each post with its
    house, and threads like the real run.
  - A real run makes 40 posts a call, about one a second. While `more` is true,
    call again.
  - It runs under the minute loop's lock, so the two never write the thread map
    over each other.
  - The claims stop anything from posting twice.
- **Open in app:** on a post about a person, "Open in app" opens Offers with
  that person's record open: `app.shepflips.com/?view=history&contact=<id>`,
  in a browser tab of its own. "Contact in GHL" opens their GHL contact.
  - GHL can't open its custom menu page on one person, so `slack.appLink` (the
    Offers page inside GHL) is used only for the posts about no one, the morning
    and evening reads (2026-10-25).
- **Refresh:** add `refresh: true` to a backfill to re-render the Tier 1 posts
  already in the channel to the current format. They're edited in place, once
  per house, and nothing is posted again.

## Companion window — "Side window for GoHighLevel" (2026-10-16)

The companion is a narrow app window that sits beside GoHighLevel and shows whoever is open there. When Matt opens a contact, or that contact's conversation, in GHL, the companion switches to that person. Nothing has to be clicked in the app.

- **Page:** `/contact?location_id=…&key=…` (`messaging-app/src/CompanionView.jsx`).
  - Top: the person's contact pane, the same as in the Offers split (the Desk it came from was retired 2026-10-20). It shows their current offer, the conversation and reply box, and the Status · Bot · Edit offer · Call buttons.
  - Their name opens their record (`ContactDrawer.jsx`): offers and deals, details and history. It leaves the conversation out, since the pane behind already shows it.
  - `?contact=` keeps the person across a reload.
- **How to open it:** **More → Side window for GoHighLevel** (called Companion window until 2026-12-16) opens it as a popup window.
- **Without the extension** it can't follow anyone: it says so, names the extension, and shows a search box to look people up by hand (2026-12-16).
- **Following GHL:** the Chrome extension in `companion-extension/` does this.
  - It reads the GHL tab's **address only** (`shared/ghl-url.js`, synced into `companion-extension/shared/`). It never reads GHL page content.
  - Its host permissions limit it to GHL and `app.shepflips.com`.
  - Addresses it follows:
    - `/v2/location/{loc}/contacts/detail/{contactId}`
    - `/v2/location/{loc}/conversations/conversations/{conversationId}`. The broker turns this into a contact with `GET /api/contacts/by-conversation/:conversationId`, which reads GHL `GET /conversations/:id` and needs the `conversations.readonly` scope.
  - A GHL tab on another sub-account is ignored, because the location ids differ.
- **Install (once):**
  1. Open chrome://extensions and turn on Developer mode.
  2. Click **Load unpacked** and choose `companion-extension/`.
  3. Pin it from the puzzle-piece menu.
  - After pulling a change to the extension, press its reload arrow on chrome://extensions.
- **Toolbar button:** brings the companion forward, or reopens it at the last companion address it saw. It stores that address in the extension's local storage. The address carries the location key, as GHL menu links do.
- **Always on top:** Chrome can't keep a window above others. Place the companion beside GHL instead, with macOS split view or a window manager.
- **When it doesn't follow, check in this order:**
  1. The dot at the top of the companion. Grey means the extension isn't talking to that window: is the extension loaded, and is the window on a host listed in `companion-extension/manifest.json`? The GHL menu links serve the app from `monumental-biscochitos-35bbee.netlify.app`, so the companion opens there, not on app.shepflips.com. A new console host has to be added to `manifest.json` and to `COMPANION_URLS` in `background.js`, then the extension reloaded.
  2. Is the GHL tab on a contact page or a conversation page? A list view is no one.
  3. On a conversation page, an amber note means GHL didn't name a contact for it.
- **Sends:** nothing new sends. The reply box and buttons go through the same gates as the Offers split.

## Agent Outreach

**Where it is (2026-12-16).** Automation → **Agent texts** (`/?view=agents`): the
texts and how they did, then **Agent list** (every agent found, the daily sweep,
pulling listings) and **Setup** as folds. It was a separate app at `/agents`
until 2026-11-23; that path and any GHL menu link to it open the same page.

To later split it onto its own domain: deploy a second Netlify site from this
repo with env `VITE_APP_MODE=outreach`, and add that origin to the broker's
comma-separated `APP_ORIGIN`.


**Agent list** on Agent texts pulls active MLS listings from RentCast, groups them by
listing agent (each agent's most-fixer-like listing becomes the outreach
"hook"), flags agents already in GHL, and bulk-imports selected agents as
contacts. Every pull lands in a **batch** — a saved, named cohort you can
switch between, rename, and delete from the batch picker (auto-named
"zips · date"; renaming changes future import tags).

1. Settings → Connections → paste a RentCast API key
   (rentcast.io/api, free Developer tier = 50 requests/month), and set the
   default market (zips or city/state) under Agent texts → Setup.
2. The first import auto-creates the contact custom fields (`hook_address`,
   `hook_price`, `hook_dom`, `hook_url`, `brokerage`) and tags each contact
   with the batch's tag (`agent-outreach-<batch-name-slug>` — always applied)
   plus the `agent-outreach` trigger tag when the checkbox is on (override the
   base with `OUTREACH_TAG`).
3. Build a GHL workflow triggered on the trigger tag to send the actual
   outreach (reference the hook fields in the message; set re-entry OFF) — or
   leave the checkbox off and add contacts to the workflow manually by
   filtering on the batch tag.
4. Live imports require `OUTREACH_IMPORTS_ENABLED=true` on the broker;
   otherwise every import is a dry-run preview.
5. Pulls can still be run by hand; `POST /api/outreach/pull` with just
   `location_id` defaults its market params from Settings and lands in the
   most recent batch (auto-creating one if none exists); pass `"batchId"` to
   target a specific batch.

### Off-market first (2026-09-30)

Matt: "our biggest success has been in agent-sourced off market properties…
ask agents if they get off market properties please send our way, when we
can ask them but not in an aggressive way… a way to mark offers as
off-market and track those." The rules are `shared/off-market.js`.

**The mark.** `offer.offMarket = { value, by: "you" | "machine", why, at }`,
on the lean rows (`OFFER_LIST_FIELDS`).
- You: the offer's status menu → "Off-market — an agent brought it to us" /
  "Not off-market — it's listed" (`PATCH /api/offers/:id/off-market
  { offMarket, note }`). Your mark always wins.
- The machine, when an underwrite lands an offer (`offMarketSignals`): the
  agent's own words — the text that started it or their recent lines — say
  "pocket listing", "off market", "not listed yet", "coming soon", "hasn't
  hit the MLS", "before it goes on the market", "private sale"; or Zillow
  shows the house COMING_SOON or OFF_MARKET. Nothing said and a listing found
  is left unmarked — never "listed" by guess. Our own lines never count.
- The Offers tab: an "off-market" pill on the row and an Off-market filter.

- 2026-10-09: nothing had ever been marked (0 of 569). Three changes:
  - A house an agent brought that Zillow finds with no for-sale status (or none at all) is
    off-market (machine); a failed lookup stays unknown.
  - Held drafts are marked by the same signals.
  - The ~31 houses a thread read found off-market were backfilled as the machine's marks via
    `PATCH /api/offers/:id/off-market { by: "machine" }`, which never overrides yours.
- **The GHL tag `off-market`** (`OFF_MARKET_TAG`) goes on the agent's contact whenever a house of
  theirs is marked off-market, by the underwrite or by the route. Marking their last one listed by
  hand takes it off. It was a brand-new tag, so no workflow listened for it at launch.

**Tracking.** Reports → Results → "Off-market vs listed": offers, in front of
the agent, countered, price agreed, under contract, closed, and the share of
offers that became contracts — last 90 days or all time, each house once —
plus the agents who bring us off-market houses (`offMarketStats`).

**Asking, gently.** At most once a month per agent (`OFF_MARKET_ASK_EVERY_DAYS`
30), counted from `offmarket_asked` — written when a text that asks actually
sends, from the bot (`sendReplyDraft`) or from you on Today (`hand-reply.js`),
matched by `OFF_MARKET_ASK_RX` ("off market", "pocket listings", "before it
hits the market", "first look").
- The agent check-in's general and "the house they had with us" texts lean
  their ask that way when one is due: "whether any off-market opportunities
  have come across their desk… we'd love a first look", as a favor, never a
  pitch.
- 2026-10-06, Matt: say "off-market" itself. The asks had been going out as
  "anything before it hits the MLS"; the check-in, the reply prompt and the
  starter rule now all say "off-market" and never "before it hits the MLS".
- Replies: the agent system prompt's OFF-MARKET block lets the bot ask once,
  lightly, at a natural close (a house wasn't a fit, an offer died, they just
  sent one, the thread winding down) — only when the context's OFF-MARKET ASK
  line allows, never mid-negotiation, never claiming we have off-market deals.
  The context also names an off-market house they brought us before.
- The starter playbook's old rule "Never mention off-market deals" became
  "never pitch 'off-market deals' or claim we have any… you may ask for those
  lightly, at most once a month", and "Mention off-market deals" in the
  agent's may-not list became "Claim we have off-market deals". The live
  playbook needs the same two edits (Automation → Bot replies), or its old rule
  outvotes the ask.

### Source like the deals with committed buyers (2026-10-09)

Matt: the deals with committed buyers are the ones closing; find how we
sourced them and make it repeatable. The four, read from the threads:
- **Vashon**: Matt called on the listing.
- **Issaquah**: the opener on a turnkey listing ended asking about their
  other fixers. The agent said it was finished and offered an unlisted POA
  house a minute later.
- **Snohomish 23706**: after we said it was too finished for us and sent
  two "any fixers?" check-ins about two weeks apart, the agent sent a
  friend's house.
- **7034 S K**: the agent named two other houses at once. Four weeks later
  a check-in got an off-market estate.

So the listing is the door and the deal is the agent's next house. All four
had a life-event seller, a call within about two hours, a written offer the
same day, and a price near the seller's number that still fit the buyer
ceiling.

**How a house came to us.** `shared/lead-source.js` `leadSourceOf` sorts
each house into one of three:
- `hook`: the listing our outreach opened with, or one of theirs we texted
  about since.
- `agent_brought`: an agent we reached out to brought a house we never
  raised. `checkin` is true when it came within 10 days of a check-in.
- `direct`: no outreach to that agent on record.

It is derived on read from:
- each imported agent's hook, via `store.listOutreachHooks`, which reads
  `outreach_agents` (`doc.hook.address`, `contact_id`, `imported_at`);
- the contact events: outreach, pulse, check-in and off-market asks.

Nothing is stored for old offers. The underwrite stamps
`autoUnderwrite.leadSource` on new ones.

Reports → Results → **"How deals came to us"** shows the funnel by source,
including a new **Committed buyer** station (`funnelBy` `buyer`: deal stage
buyer_found / assigned / closed). Below it is the list of agents who bring
houses (`sourceAgents`), with how many days after our first text the first
house came.

**What changed to repeat it.**
- **Opener.** Every default example ends asking for their other fixers, and
  the `outreach_open` rule makes that line required. The rule describes the
  line and never quotes it, so the texts don't all read the same.
  (Superseded 2026-10-15: the first text is one question, and the fixers
  ask follows their first answer. See "Short, one question" under The daily
  sweep.)
- **"It's turnkey".** A clear turnkey first answer skips the qualify question
  and gets the open-door pass at once (`saysTurnkey` in `shared/flip-read.js`;
  any "needs", "fixer" or "repairs" cancels it).
- **Life-event sellers.** STRONG now has "life event": executor, POA / power
  of attorney, conservator, a spouse or parent who died, assisted living,
  memory care, nursing home.
- **Off-market reads.** `OFF_MARKET_CUE_RX` now also reads "my friend has",
  "a friend of mine told me" and "word of mouth". An agent-brought house that
  Zillow knows and doesn't show for sale is off-market (machine).
- **Source agents.** An agent who brought a house is segment **source**,
  checked in on with partners first and never dropped for silence
  (`agentSegment`).
- **The call.** An agent-brought house becomes a **Call** row for two days
  (`call_brought` in `shared/call-list.js`), ranked just under hot. It says
  "a seller going through a life event" when their words do. When the
  seller's number leaves 10k under the buyer ceiling it says "their 250K
  works — a buyer pays up to 329K". That comes from `autoUnderwrite.theirNumber`,
  `theirNumberCheck` against `buyerCeiling().noFee`. It is a flag only:
  nothing sends above our number.
- **The prompt.** The agent system prompt's A HOUSE THEY BRING US rule:
  - get the address, promising not to approach or bother the seller;
  - ask their value fixed up, what it needs, and the seller's situation and
    timing.
- **The thank-you.** `deal_thanks` is a one-time check-in two to thirty days
  after a deal of theirs closes: thank them, ask for anything else like it.
  It is skipped when anyone texted them since the close. It stays a draft
  unless `outreachAutopilot.pulse.thanksAutoSend` is on (off by default).
- **Turnkey seats.** `outreachAutopilot.turnkeyShare` (0–100, ships 0; Matt
  said 25):
  - The sweep asks the pull to keep agents whose listings are all finished
    (`keepTurnkey`, sent beside the query and not part of its signature, so
    the saved page places don't start over). They are flagged
    `doc.turnkey` / `hook.turnkey`.
  - **They need a first text of their own (2026-12-28).** Matt: "we might
    have to have different intro text for these bc they arent distressed".
    It is `outreachAutopilot.opener.finishedExamples`, edited at Agent texts →
    First text → "When their listing is already finished". No default. Until
    one is saved, `finishedShareOf` is 0 whatever the share says: none are
    kept, read or texted, and a run with a share set warns about it. The
    editor's Add button starts from `FINISHED_TEXT_SUGGESTION`, which nothing
    sends unless he saves it. A blank that can't be filled (no town) falls
    back to his usual first text. A sent one records
    `standard.set: "opener_finished"`, its own line on the texts scoreboard.
  - **They are seated after the listing check (fix, 2026-12-28).** The seats
    were woven in before it, and it dropped every one of these agents for
    "reads finished", so with `distressCheck` on the share could never text
    anybody. Now `pickFinishedAgents` keeps them apart (a phone, the price cap,
    never a new build, biggest book first) and `seatFinished` reads them after
    the others with the lookups left in `distressCheck.perRun`: still for sale,
    not a new build, not a bank's. An agent already picked on a listing that
    needs work keeps that one. One whose remarks say it needs work after all
    loses the flag and gets the usual first text. If the lookup fails, none of
    them are texted and the day goes on.
  - The share is of the agents the import really creates (25 = one for every
    three others), so a day with few others has few of these. A finite
    `dailyCap` holds their seats and still caps the day. A market's own
    `turnkeyShare` (`outreachAutopilot.markets`) wins over the sweep's.
    `last.finished` = { found, kept, checked, dropped, made }.
  - **The flag reaches the text (fix, 2026-10-15).** The funnel review found
    79 of 80 turnkey-seat agents asked "is this one a project?": the import
    and the lost-text retry wrote the hook out field by field and dropped
    `turnkey`. One builder, `firstTextHook(doc, { county, base })` in
    `shared/outreach-opener.js`, now makes the hook for the import, the
    skipped retry (which re-reads the agent's row, so an old skip gets the
    flag back) and the lost retry. Check: `POST /api/outreach/opener/preview`
    on a turnkey row, or an `outreach_open_skipped` event's `data.hook.turnkey`.

### Converting the houses agents bring (2026-10-09)

Read from all 131 houses agents brought us (87 threads):
- **What converted:** the seller's number known early, a gap of 2–19%, a call within hours, no
  competition, and a seller with a reason and a date (estate, POA, a move by a set month).
- **What died:** a 20%+ gap, multiple offers, buy-box surprises.
- **Self-inflicted losses:**
  - 20 houses closed unpriced because the agent's GHL card said Tier 3;
  - numbers we floated, then cut;
  - slow or withheld numbers.

**What changed.**
- **The cold-stage retire.** The held-underwrite triage
  (`shared/held-underwrites.js`) no longer retires a house the agent *brought*
  (`brought`, from `autoUnderwrite.leadSource` or `leadSourceOf`) for the agent's cold or Tier 3
  card. A lost or abandoned opportunity still retires it. On a brought house, "turnkey" retires it
  only when said about that house's own address.
- **Held drafts.** They carry `autoUnderwrite.leadSource` too, so a held brought house is a
  `call_brought` Desk row: "no number yet (thin comps)", and the call asks for what the hold is
  missing.
- **No machine cuts.** `machineCut` (`shared/current-offer.js`) mirrors `machineRaise`: a number
  below the last one we texted on the house is never floated (`startProactive`) or papered
  (`paperCheck` → `cut`) unless a person stood behind it (send, revision, re-quote, pin, or a row
  they made).
- **`call_gap`** (`shared/call-list.js`): the seller's number (`property_details.sellerAsk`, read
  120 days back by the pipeline route as `asks`) within `desk.gapPct` (15) of ours.
  - It covers live floated/sent houses, and houses lost in the last `desk.revisitDays` (60) that
    weren't lost for kind or area.
  - The row shows the middle and whether it still leaves the fee under `buyerCeiling().noFee`.
  - It never sends a number.
- **Our box, once.** `OUR_BOX_WORDS` (`shared/asset-type.js`): "single-family houses that need work,
  under about a million" (Matt: single-family only).
  - It is in every `QUALIFY_PASSES` text, each with one kind of seller that converts.
  - The agent check-in names one `SELLER_SITUATIONS` entry in passing, and says the box to agents
    we've never priced a house for.
- **Investor-minded agents.** `investor_minded` events (`investorMindedCue`: a finder's fee,
  assigning, their own rentals or flips, offering to represent us), recorded once per agent from
  their own text.
  - They make the agent segment `source` in the check-in.
  - They get one `call_investor` Desk row within 30 days.
- **Assignments.** `ASSIGNMENT_RX` flags a brought house that's a wholesaler's assignment on the
  `call_brought` row (0 of 9 reached a buyer). It is a flag only; nothing passes automatically.

Not built: moving the agent's card to Tier 1 on a brought house. `followTierStage` already moves it
when the bot adds the tier-1 tag, so the leak was the retire rule.

### A lead with a date gets a check-in on that date, naming it (2026-10-14)

Reading 2,014 threads on 2026-10-14: 17 agents told us when a lead would be ready ("relisting in
springtime", "should know by end of the month", "coming closer to Nov 1", "not for about a year")
and 31 named one, and every one got the generic 14-day "anything distressed or off-market?" text.
`checkInRequested` only heard "check back" plus a weekday or a week, and calls were never read.

- **The reader.** `detectLeadTiming(text, now)` (shared/follow-up.js) needs a lead and a time in the
  same sentence:
  - leads: short sale, probate, estate, hoarder, foreclosure, an expiring listing, relisting, pulling
    it, one coming up, listing it / going on the market / going live, off-market or unlisted, a
    fixer, a tenant moving out, the seller deciding, "should know", or "check back / circle back /
    hit me up / free to talk after";
  - times: tomorrow, this/next week, next month, in N days/weeks/months, end of the month, a month
    name (next time it comes round), early/mid/late, seasons (Mar 15, Jun 15, Sep 15, Dec 15),
    after the holidays / new year (Jan 5), about a year, a weekday, a date, "soon" (two weeks, low).
- **The date.** The earliest one wins. A deadline ("by", "end of", "expires", "should know") is
  asked about two days after it, an "after" the day after. Never sooner than two days out, never on a
  weekend (Monday), never more than 13 months out.
- **It won't fire on:** a tapback quoting our own text ("Liked “I'll check back…”"), what they think
  WE could do ("if you fixed it up and relisted it"), a deal closing ("closing soon"), the past
  ("last spring", "since March", "listed in September", "of last year"), our offer expiring, or a
  bare "May"/"March" with no lead-in.
- **Booking.** The reply agent files `checkin_requested` with `kind: "lead"` and
  `lead: { what, when, said, via }` instead of the plain check-in for that message. A bare "check
  back in a couple months" with no lead in it is their cadence (`checkinEvery`), booked as a plain
  `kind: "date"` check-in, not a lead. On a call it
  reads the THEM lines of the transcript (an unlabelled one: lead words only, no "check back", since
  our side is in it). The isCall exclusion still holds for everything else. A house coming with no
  address and a lead under 21 days out makes that day the address chase's first ask; further out
  there's no chase, the lead's own check-in asks.
- **Its own track.** `runCheckInSweep` (promise-sweep.js) reads leads 13 months back, apart from the
  newest-request rule: a later "nobody answered them" clock doesn't replace a lead. It goes on its
  day as `checkin_due` with `sourceKind: "lead"`, and the text asks about that lead ("Did the bank
  come back on the short sale?"), not the generic question.
- **Who goes first.** An offer's clock (`offerOwner`, shared/agent-pulse.js: a live deal, an open
  offer still being asked about, a held underwrite) keeps them; the lead waits, unclaimed, and goes
  after. It's dropped 30 days past its day, after another check-in in the last three days waits, and
  if they spoke in the 14 days before its day the conversation has it. A far-off lead never means
  months of silence: the regular agent check-in keeps its clock, generic as always, and only stands
  down ("a lead they told us about") once the lead's day is within `everyDays`, so the two don't
  land together. A lead more than 7 days out doesn't replace the "nobody answered them" net under a
  held reply.
- **Sends.** No new switch. It rides `checkin_due`'s existing auto-send rule.
- **Replay (2026-10-14, read-only):** 36 hits in 5,538 texts and 252 calls across 31 agents: 9 within
  a week, 19 in 8–30 days, 4 in 31–90, 4 further. Two read as live-deal chatter ("undergoing
  foreclosure, close within a couple of days", "seller decides Monday"); both would wait behind
  the open offer.

### Partner terms reach Matt (2026-10-14)

Reading the threads, about 17 agents offered a working relationship on terms and the bot answered
"keep me in mind" or "let me check with my partner". The terms are Matt's to answer.

- **The detector.** `partnerTerms(text)` (`shared/partner-terms.js`, pure) returns
  `{ kind, phrase, kinds, addToBuyers }` or null. It reads only their own words: reactions quoting
  our text, links, phones and emails are stripped first. The kinds, strongest first:
  - `list_back`: list-backs, the relist after the flip, "one agent or several for resale".
  - `buyer_agent`: offers to represent us, or a buyer agency/brokerage agreement they need. "Are
    you represented?" is not one; the bot answers that.
  - `referral_fee`: finder's or referral fees, and a commission only when asked as a question.
  - `co_wholesale`: their wholesale or dispo partners, a JV, or a deal community.
  - `investor_buyer`: they pay assignment fees, buy N a month, or flip themselves.
- **Not in the model's schema.** The reply format is part of the cached prompt, so this is a
  regex backstop in `runReply` (step 1a). It runs on the agent's burst (`theirLatestWords`), texts
  only.
- **The hold.** The draft gets `partnerTerms` and `needsHuman`, and `evaluateReplyGates` flags
  "they … — partner terms are yours to answer" whatever the intent. It is a content gate:
  - no guard opens it;
  - the nightly audit never releases it (`releaseForAudit`, `releasableHeld`);
  - no redraft is spent on it.
- **The prompt line.** `partnerTermsLine` goes in the reply's user context, not the cached
  prompt. It tells the draft to name what they offered and say a call is coming, with no fee or
  agreement and no "keep me in mind". Matt edits and sends it.
- **The Desk row.** A `partner_terms` event (one per agent, kind and day) raises
  `call_partner_terms`, labelled "Partner terms: yours to answer" (`shared/call-list.js`).
  - It carries `partner: { kind, phrase, kinds, addToBuyers }` and the held draft's id.
  - It lasts 14 days. A connected call or a hand reply after it clears it.
  - It is on Today (`URGENT_KINDS`) and leads the person's row, with the held reply folded under it.
- **They buy.** `investor_buyer` also records `investor_minded` (same dedupe key as the reply's
  own read), and the row's goal says "add them to the buyer list". Nothing creates an investor
  profile.

Replay over the 5,503 texts agents sent us (saved threads, 2026-10-14): 56 hits across 46 agents
(list_back 15, referral_fee 16, buyer_agent 13, co_wholesale 9, investor_buyer 3). Two were not
partner terms: a wholesaler pointing us to their dispo person about one house, and "I'm a
wholesaler myself so I understand".

**The wholesaler question reaches Matt (2026-11-09 audit).** Three agents who asked whether we
wholesale or assign were told "we close ourselves, no assignments" or "we do the flips ourselves".
- `asksIfWholesaler(text)` (shared/partner-terms.js) reads their burst for "wholesal…", "assign",
  "assignment", "assignable", "won't work with wholesalers", "do you close yourselves" and "are you
  the end buyer". "And/or assigns" and "assigned" (their listing) are not it.
- The draft gets `asksWholesale` and needsHuman ("they asked if we wholesale: your answer"), the
  gates flag it (`wholesaleFlags`), and `wholesaleAskLine` tells the draft never to deny or claim it,
  to leave that question for you, and not to promise a call.
  No redraft, no guard and no audit release opens it.
- `deniesWholesaling(reply)` is a gate on every agent text: "no assignments", "not wholesalers",
  "we close ourselves", "we do the flips ourselves", "buy direct with our own cash" and "we're the
  end buyer" hold the draft, asked or not.

**What we buy, said one way (2026-11-09 audit).** 50 threads got a buy box made up on the spot.
`buyBoxRule(saved)` (shared/conversation-ai.js, after AGENT_GOAL_RULE in every agent reply): "WHAT
WE BUY: single-family houses that need work, under about a million, in <the outreach counties and
markets, Deschutes said as around Bend>. The work has to be real, more than a refresh. We pass on
mobile homes, short sales, bank-owned, wholesaler deals and condos; rural houses on 2+ acres are
usually out. We also look at lots, land and teardowns. Never turn one away: ask the lot size and
what the seller wants, and set needsHuman." (2026-12-10: it said "rural lots of 2+ acres" and "Never
say we take anything else", and it rides in the system message.) Small multi-family is added when `focusKinds` ticks it. No setting of its own: it
follows `outreachAutopilot.counties` and `markets`, and `focusKinds`.

### An offer to represent us gets a yes (2026-11-04)

Matt: "We definitely do work with buyer's agents … we have them be our buyer representation. That's
part of why people set us up as a deal. Whenever someone asks that, we are able to fully tell them."
An agent's "as a co-signer, I represent you" was being held as partner terms.

- **The rule.** `BUYER_AGENT_RULE` (`shared/partner-terms.js`) is in every agent prompt, after the
  WRITE-UP TERMS. It says yes in the same message: they can represent us, and they write it up on
  NWMLS forms (OREF forms for an Oregon house) for our signature, with the buyer as in the write-up
  terms. A buyer agency (buyer broker) agreement is fine if it's property-specific or non-exclusive,
  which is Matt's own wording in the threads. A commission or compensation figure is still his: the
  bot gives the yes, says it'll confirm the compensation side (no "today" since 2026-11-09), and sets
  needsHuman.
- **Oregon forms (2026-11-09 audit).** A Bend agent was told NWMLS. `formsFlags(reply, { state })`
  holds an agent text that says NWMLS about an Oregon house: the state comes from the draft's address,
  the first-text house or the offer (`formsStateOf`: a written state, or a Central Oregon town such as
  Bend, Sisters or Sunriver; Redmond alone is read as Washington).
- **No hold when that's all they offered.** `answersItself(terms)`: when every kind heard is
  `buyer_agent`, the draft carries no `partnerTerms`, isn't forced to needsHuman, and `partnerTermsLine`
  tells it to say yes. The `partner_terms` event is recorded with `answered: true`, and
  `call_partner_terms` skips it, so no "yours to answer" row appears for a yes already sent. The bot
  can't place a commission, a fee, a list-back, a deal list or buying of their own, so any of those
  beside it still holds the reply for Matt as before.

### Agents work for us (2026-10-15)

From the funnel review: agents asked for written offers, NWMLS forms and to
represent us, and the agents we let represent us became off-market sources.
No switch: one rule, a wider detector, and a hold (these only tighten).

- **The rule.** `AGENT_REPRESENT_RULE` (in `AGENT_GOAL_RULE`,
  `shared/conversation-ai.js`). Until 2026-12-10 it told the bot that when it
  fits — its reply to their first answer, a check-in, a house they bring us —
  it may say "we'd love to have you represent us on the purchase, so you'd
  earn the buyer side too". Since 2026-12-10 asking them to represent us is
  the write-up step only (see "After the blind replay").
- **Their offer to be our agent is partner terms.** `buyer_agent` in
  `shared/partner-terms.js` now also reads "I'd love to be your agent", "happy
  to be your agent", "work as your buyer's agent", "a buyer's agreement", "a
  buyer rep agreement" (never "who's your agent?" or "I can't be your agent").
  As before: the reply is held for Matt and a `call_partner_terms` row goes on
  Today.
- **A showing on a live house is Matt's.** When an agent offers a showing or a
  tour (`isShowingOffer`, or the model's walkthrough read) on a house we're
  working — an open offer on it, or one we haven't priced that their words say
  is finished — the reply is held: `draft.showingOffered`, and
  `evaluateReplyGates` flags "they offered a showing on … — yours to book,
  call or pass" (a content gate: the nightly audit never releases it). A
  `showing_offered` event goes on their timeline (one a day per house). On an
  unpriced finished house the drafted reply is still the "more finished than
  what we buy" pass, so Send is one press; it just never goes by itself. A
  house they told us was turnkey before this message (`agentRuledOut`) gets
  the pass sent as it always did. An unpriced house with work still gets
  "numbers first" and the underwrite.
- **Check it.** Today shows the held draft under Drafts waiting on you with
  the showing reason; the contact's timeline shows "they offered a showing".

### Every agent on a clock: the agent check-in (2026-09-29)

Matt: "reach out to these agents proactively and frequently, every 3 weeks or
so, to see if they have any new listings or leads." Until this, every clock
that texted an agent belonged to one thing (a first text, an offer, a phrase
they used), and every one of them ended. The outreach follow-up enrolled once,
passed-offer check-ins stopped at day 120, and "I'll send you deals"
check-ins stopped after six weeks. After that the agent dropped off the line
for good. The daily pull also skipped their next distressed listing, because
they were "already in GHL".

The agent check-in (`shared/agent-pulse.js` decides, `ghl-broker/agent-pulse.js`
runs it) owns an agent when nothing else does:

- **Who.** Every agent with a contact record, plus every GHL contact a pull
  matched to a fresh listing. It sorts them into three groups:
  - **partner**: a deal, an agreed price or a yes to a number, ever;
  - **engaged**: they have written back (a text summary counts only when it
    summarises THEIR text);
  - **cold**: never answered.
- **How often.** Partners and engaged agents every `everyDays` (21), and a
  fresh listing of theirs never brings that forward. Cold agents only when a
  fresh listing of theirs comes up, `coldEveryDays` (60) apart, never within
  14 days of any text of ours (`CHECK_IN_GAP_DAYS`), and never after `coldMaxUnanswered` (3) check-ins with nothing back. An
  engaged agent `engagedMaxUnanswered` (6) check-ins into silence is treated
  as cold (0 turns that off). These are Matt's cadence decisions (2026-09-29).
- **What about**, in this order:
  1. a fresh distressed listing of theirs, named in passing in a general
     check-in (2026-10-21, Matt): "saw your listing on 18th Ave Ct NW,
     doesn't look like a fixer. Just wanted to check in, any other
     distressed properties on your plate?" The street name only, never the
     house number, and never a question about that house. It must be one the
     pull first saw within `freshDays` (14) and still saw within
     `listingSeenDays` (30); distressed by the pull's own rule; not a house
     we have a live offer on; not one we walked away from in the last 180
     days. It is named once per listing ever (`listing_pinged`). Until
     2026-10-21 it was the whole text ("Is it a bit of a project?") and went
     as soon as `quietDays` (7) after our last text: an agent we'd checked in
     with a week earlier got it and opted out.
  2. the house they had with us, once its follow-ups have ended (passed and the
     check-ins are done or it went off the market, or the deal closed or fell
     through), but never one we walked away from.
  3. otherwise: anything coming up that needs work, or off market?
- **One voice.** An agent another clock owns is left to it. That covers:
  - a live deal, an open offer, or a held underwrite under 14 days old;
  - any follow-up the Offers column shows as coming;
  - anything waiting in the outbox (a held draft for a week at most), a
    promise, a check-in they asked for, a lead they gave us a date for (only
    once its day is within `everyDays`), or an address chase;
  - the outreach first-text workflow (until its follow-up is due) or its
    follow-up (`ghlWorkflowDays`, 21). The follow-up holds them only while
    `outreachAutopilot.followUpEnabled` is on (2026-10-16): switched off, its
    old enrollments hold nobody, and the app's nudge has that cohort;
  - any GHL workflow the app enrolled them in (now recorded as
    `workflow_enrolled`) unless its id is in `quietWorkflowIds`;
  - a thread you picked up in the last 3 days.

  Opted out, a do-not-text or bot-off tag, a stop on the whole thread, or
  sounding annoyed stops it altogether. So does a dead number (`numberDead`
  over their `send_failed` and `phone_ok` events, read with no time window
  as the send-time check reads them), until a text of ours reaches them
  after all (2026-12-05 audit, OF-12: until then they were planned, claimed
  and voided again every day).
- **The text** (prompt case `agent_pulse`) names a listing by street, city and
  days on market, never its price. It never says a number or a link, and
  `onlyFloats` holds any draft that does. No agent, cold or known, gets a
  who-we-are line (2026-10-19: "I'm local and always looking for the next
  project house" was filler); the "Thanks, Matt" footer says who it is.

**Running it.** Once a workday from `hour` (noon Pacific), with the daily gate
(cursor `agentPulse`, retries if a deploy kills it), capped at `dailyCap` (20)
a day, or uncapped at 0 (live since 2026-10-05: every agent due gets one that
day; per-agent spacing still holds): thank-yous first, then partners and
engaged agents, most overdue first, then cold listings. Each agent is checked in GHL first (unsubscribed
is marked and skipped, tagged off or no phone is skipped), then claimed
(`agent_pulse_sent`) before anything is drafted. A claim that drafted nothing
is voided (`agent_pulse_voided`, and `listing_ping_voided`): the seat and the
listing come back, and the agent is tried the next day. `agent_pulse_texted`
is written when a check-in actually sends, and is what the cadence and the
unanswered counts read.

**A history it couldn't read plans nothing (2026-12-05 audit, A4).** The plan
reads three slices of the timeline: 130 days of events, 400 days of the
check-in ledger, and the lead check-ins. Until then a read that failed came
back empty, and a read cut at its 100,000-row ceiling lost the newest rows
(it pages oldest first), so everyone checked in on lately looked due again.
Now the plan says so (`historyUnread`, `truncated`) and the run fails before
it claims anyone ("the check-in history couldn't be read in full, so nobody
was planned"). The daily gate tries again 20 minutes later, at most four
tries a day inside the window, and a failed try sends nothing. The pages that
show the plan (`GET /api/outreach/pulse`, Line, Follow-up) still show it,
with `truncated`. If the ledger ever outgrows the ceiling, the check-in stops
until the read pages newest first; the cursor's `error` says why.

How close each read is shows before it gets there: `historyRows` (`events`,
`ledger`, `leads`, and the `ceiling`) on `GET /api/outreach/pulse` and on the
daily run's cursor (`last.historyRows`, written by a run that failed too).
The ledger grows with every check-in (sent, texted, voided, pinged, skipped),
so at a few hundred rows a day the 400 days can pass 100,000. Before that,
the read has to change: page newest first and keep the newest rows (as
`store.listContactEventsSince` does), and fail only when the cut reaches a
row the plan still needs. The cadence clocks need only the last few months,
but two answers need the whole 400 days: a check-in wait that never ends
(`checkInWait` `permanent`, a homeowner) and the unanswered count behind
`cold_dropped`. A cut that drops their oldest rows would text someone the
plan had stopped, so those need a read of their own (per contact, with no
row ceiling) before the cut is allowed.

**A claim a restart dropped comes back (2026-10-16).** A deploy restarts the
broker while check-in drafts are still queued in memory; those never settle,
so their claims were never voided, and an unvoided claim reads as "checked in
on today" (`lastPulseAt`): the agent waited the full three or four weeks having
heard nothing. A deploy on 2026-10-16 dropped about 80 that way. Now each run
(the daily one and Matt's 15) first calls `voidDroppedClaims`: a claim from
the last 7 days that is over 2 hours old (`DROPPED_CLAIM_AFTER_MS`), with no
check-in draft for that agent after it, no `agent_pulse_texted` since, and no
job for them still queued or running, is voided ("a restart dropped it before
it was drafted"), with its listing ping. The run's job shows `recovered`.
Check: `GET /api/outreach/pulse` → `job.recovered` after a run.

**Switches** (`settings.outreachAutopilot.pulse`, outside the autonomy dial,
like the buyer pulse): `enabled` drafts the day's check-ins into the outbox,
and `autoSend` lets a clean one send itself. Both ship off, and
CARD_SENDS_ENABLED still gates every send. Automation → Agent texts → Setup → "Check
in with every agent" has the numbers and a Preview.

**Routes.** `GET /api/outreach/pulse` returns today's plan (counts by
segment, who another clock owns and why, who's due and why, coverage) plus
the last run; it writes nothing. `POST /api/outreach/pulse/run {dryRun, limit}`
is a dry run unless `dryRun: false`.

**It replaces the tier nurture drip (2026-09-30).** The check-in texts come
from a GHL workflow, "Tier 2+3 nurture", that GHL starts by itself when an
agent's Acquisitions card moves to Tier 2 or Tier 3 (Wait → SMS → Wait → SMS;
256 agents in it on 2026-09-30). It sends "still looking for fixers…" /
"anything ugly cross your desk lately?" about every four weeks. The TIER 1/2/3
workflows the playbook's rules enroll agents in move the card and are left
alone — an early version of this skipped them, which would have stopped new
cards (fixed the same day).

Which drips: `shared/agent-pulse.js` `tierDrips` — the ones picked in
Settings (`pulse.replacesWorkflowIds`), else every published workflow in
GHL's list whose name says both "tier" and "nurture" (not disposition).
GHL's list is read through `pulseWorkflows` (cached ten minutes); without it,
only picked ones count. While the check-in is on:
- an agent it texts is taken out of those drips first (`workflow_left`, a 4xx
  is "wasn't in it"), so nobody hears from both;
- a drip enrollment never "owns" an agent in the plan;
- a rule's `add_to_workflow` into a drip picked by hand is skipped
  (conversationDeps `replacedWorkflowIds` — picked ones only).

GHL keeps starting the nurture on every Tier 2/3 stage move, which the app
can't stop, so switch it to Draft in GHL the same day the check-in goes on
(keep it rather than delete it). Automation → Agent texts → Setup → "Replaces these GHL check-in
drips" lists GHL's nurture workflows to tick; **Count who's in them**, then
**Take everyone out now** (`POST /api/outreach/pulse/leave-drips {dryRun}`,
live only with the check-in on; progress at `GET /api/outreach/pulse/leave-drips`)
takes everyone tagged tier-2/tier-3 out at once — GHL has no API that lists a
workflow's members. "Not Now Nurture" is a second published nurture; tick it
only if it texts agents.

**How it sounds (changed 2026-10-09).** Matt: "personable yet generic and not
referencing the past property and checking in about any other distressed or
off market properties", except an offer we're following up, which is the offer
nudge's job. The check-in never mentions, names or hints at a house, listing,
offer or deal from before, including in a thank-you after a close. Every
general check-in asks whether anything distressed or off-market has come
across their desk. Its warmth comes from the tone, their first name, and at
most the area they work. A fresh listing of theirs is still named, because
it is news, not history. The subject carries `pastHouses`, which the drafter
never sees. A draft naming one of those houses (`namesHouse`) is written
again once and dropped if it still names one. `pulse.voice` (Settings, 600
characters) is Matt's own note on the voice, passed to the drafter.

**One real thing, and a call (2026-10-15).** The funnel review: Matt's own
specific texts got 70% replies, the generic check-ins 35%. Each check-in now
names ONE real thing, picked by `checkInHook` in `shared/agent-pulse.js`
(`subject.hook`), in this order:
- `listing`: their fresh listing (as before);
- `mentioned`: a house they named (`house_mentioned`, now read by the pulse)
  in the last 60 days that we never priced (no offer on it, sent or drafted),
  never passed or kicked off Tier 1, and that isn't our first text's listing;
- `closed_nearby`: one of our deals at stage `closed` in the last 60 days, in
  a town they work (their listings, their houses, their market areas). The
  text names the town only, never the house;
- `situation`: otherwise, one kind of seller we're good for.
Never a house we priced or passed on, and never "did it sell?". The thank-you
after a close has no hook. The hook's own house is taken out of `pastHouses`;
the gate still holds every other one. A mentioned house sets no `address` or
`listingKey`, so the reply isn't treated as a first-text house. The text may
offer a quick call "if that's easier", never with a day or time (no calendar
is connected). The draft's `outbound.hook` and the `agent_pulse_texted`
event's `data.hook` record which kind went. No switch: it rides the check-in's
own. Check: `POST /api/outreach/pulse/preview {limit: 3}` and read the hook in
each sample.

**A cold agent's fresh listing reads like a first text (2026-10-15).** A
cold agent's `fresh_listing` check-in is in effect a second first text, so it
gets the short first-text voice: their first name, the street, one question
("a bit of a project?"), under `OPENER_MAX_CHARS` (200; 160 and plain, with no
remark about the house and no joke, since 2026-10-16). No past house, no
other ask, no call offer. A draft over 200 is written again once
(`writeShorterFirstText`, `outbound.coldOpen`). `coldEveryDays` still
defaults to 60 (Matt sets 30 live). No new switch: it rides the check-in's
own. Check: `POST /api/outreach/pulse/preview {reason: "fresh_listing"}`.

**Matt's 15 (2026-10-15, off by default).** Matt's own specific texts got
70% replies. Once a week (`outreachAutopilot.pulse.mattsFifteen {enabled:
false, size: 15, weekday: 1, hour: 8}`: Monday, from 8am Pacific) the tick
drafts check-ins for his best agents, for him to make his own and send:
- **Who** (`pickMattsFifteen`, `shared/agent-pulse.js`): partners, then
  sources, then engaged agents. Within each, the newest word to us first, then
  the most houses with us. Never an agent who is stopped or owned by another
  clock, a cold one, or one either side texted in the last 7 days.
- **How** (`startMattsFifteen`, `ghl-broker/agent-pulse.js`): each is
  checked in GHL and claimed with the day's `agent_pulse_sent` (`reason:
  "matt15"`, the same daily key as the check-in, so nobody gets two). It is
  drafted as an `agent_pulse` with `subject.forMatt` and
  `holdForAPerson("Matt's 15 …")`. Nothing sends itself; a draft that trips a
  gate waits for him instead of being dropped.
- **Where it shows.** The draft's `outbound.forMatt` keeps it on Today
  (`urgentReasons`) as "Matt's 15: {name}, a check-in to make your own", with
  the editable draft in the work pane. Send records `agent_pulse_texted` as
  usual. His claims don't count against the daily check-in's seats.
- **Gating.** `job_cursors` row `mattsFifteen` via the daily gate (cursor
  written before the run, a stale run retried, tries capped), on the set
  weekday only.
- **Check.** `GET /api/outreach/pulse/matts-fifteen` lists who this week's
  would be, plus the last run. `POST /api/outreach/pulse/matts-fifteen/run
  {dryRun}` runs it by hand (a dry run by default).
**Write 3 sample check-ins** (`POST /api/outreach/pulse/preview {limit, reason}`, `reason` e.g. "general")
drafts the next ones from their real threads with the saved settings —
`reply-agent.js previewProactive`, which writes nothing and sends nothing.

**Spares.** The plan keeps the next few agents due beyond the day's seats
(`spares`). One skipped before its claim — unsubscribed in GHL, tagged off,
no phone — hands its seat to the next in line, as the buyer check-in does; and
a sample that wouldn't be drafted is shown with why while the next one is
written in its place. A listing the outreach first text already asked about
(`outreach_enrolled` / `outreach_sent` address, matched by number and street)
is never raised again as new.

**Turning it on.** Save your voice notes and read the samples. Tick "Check in
with every agent", switch "Tier 2+3 nurture" to Draft in GHL the same day, then
Count and Take everyone out of the drips. Read a day of drafts, and only then
tick "Let them send themselves".

**Also in this change.** The "I'll send you deals" check-ins can start again
when an agent offers a second time (the key used to be one per contact,
ever). While a chain is running, it keeps its own clock.

**Every agent with an offer (2026-10-09).** Matt: "make sure that every single
agent who has an offer, whether it is sent or just drafted, has the
appropriate follow-up going out to them". The live book had 316 agents with an
offer. Four things left some of them with nothing coming:

- **An open offer held the agent with nothing coming.** `agentOwner` read any
  open offer as "an open offer" owning them. Two kinds had no clock: a no the
  machine stands down on (the first no asks what the seller would take and
  keeps the offer open, and when that goes unanswered nothing moves it), and a
  priced number nobody sent. `openOfferIdle` lets those agents go to the
  check-in. That covers a no or pending/sold (`HOUSE_OVER_REASONS` in
  `shared/thread-health.js`) with no follow-up coming, and a person's unsent
  float more than `UNSENT_STALE_DAYS` (7) overdue. The send-time backstop
  (`ghl-broker/agent-focus.js`) drops the same offer as the "one house at a
  time" focus, for `agent_pulse` only.
- **GHL's TIER 1/2/3 enrollments held agents for 21 days.** Those workflows
  only move the Acquisitions card. A workflow named exactly `TIER 1`, `TIER 2`
  or `TIER 3` (`CARD_ONLY_WORKFLOW_RX`) never owns an agent; 165 were held on
  10-09. If one of them ever sends texts, rename it or put its id in
  `pulse.quietWorkflowIds`. That list works the other way round (quiet
  workflows never own anyone), so only a rename fixes it.
- **Answered, read as cold.** `agentSegment` now reads an offer only their
  answer could have moved (`offerHasTheirAnswer` in `shared/tiers.js`: passed,
  countered, a counter, a yes or no, sold) as engaged, the same way the tiers
  do.
- **Offered, never answered.** A cold agent with any offer row, sent or
  drafted, gets the regular check-in (`everyDays`), not listing pings only,
  until `coldMaxUnanswered` (3) check-ins go unanswered. After that the cold
  rule drops them. The text introduces us in one clause as the buyer who
  looked at one of their listings.

The plan also reads every offer contact, not only contact profiles and
listing agents (`loadPulseAgents`). The runner's GHL preflight checks the tags
of a contact with no profile.

**Offer contacts without an agent profile (2026-10-16).** The audit counted
seven contacts with an offer and no agent profile (offers made by hand from
the Offers form, where no text ever came through the app). They were already
in the pool through their offers; what they lost was their own record. The
plan now reads every profile in one read: an offer contact whose only profile
has no party (an event wrote it with none) has its tags and facts read, so a
do-not-contact tag or "check in every few months" holds for them too. Our own
contact (`shared/self-contact.js`, the signer's or persona's full name) is
never in the pool. A buyer with an offer stays the buyer pulse's. The first
check-in's claim (`agent_pulse_sent`, party agent) gives them an agent profile.
No switch: it rides the check-in's own. Check: `GET /api/outreach/pulse`
`counts.offerContacts` — `{ total, inPool, buyers, self }`; total minus inPool
is buyers plus us, so nobody with an offer is missing for any other reason.

**Tier 2 and Tier 3 from the app (2026-10-09).** Matt confirmed GHL's "Tier
2+3 nurture" sends nothing now: "we need to be doing everything from the
app". The plan reads GHL's Acquisitions board (`pulseTierCards`, ten
minutes' cache) and puts every open Tier 2/3 card's contact in the pool, with
the day the card moved (`lastStageChangeAt`, never `updatedAt`). For those
agents:
- The first check-in comes `everyDays` (14 live) after the move, or after our
  last word, whichever is later. A card that moved more than 14 days ago with
  nothing since goes on the next run.
- A card agent who never wrote back is checked in on like an offered one,
  until `coldMaxUnanswered` (3) go unanswered.

`GET /api/outreach/pulse` adds `counts.ghlTier` (t2, t3, due) and
`tierCardsRead`. `?agents=1` adds one line per agent, with no names:
- status and reason;
- `dueAt`, when the next check-in goes;
- the tier and when the card moved.

If the board can't be read, the run plans without the cards.

**Offers stuck open let the agent go (2026-10-14).** The Line listed open
offers the machine had stood down on 8–13 days back ("they passed"), and
others where the agent wrote and nothing answered it. The check-in left every
one of them to "an open offer", for good. Three fixes:
- **The plan reads the offer's thread.** It used to read four days of drafts,
  so a no from last week was missed, a nudge looked to be coming, and the agent
  stayed owned. An agent with an open offer now gets their newest 20 drafts
  from the last 130 days, the way the Offers column reads them.
- **Nothing coming plus a quiet week releases the agent.** `openOfferIdle`
  now covers any open offer with nothing coming (Next follow-up "None
  scheduled" for any reason: the push to paper ran out, a reply nobody
  answered, follow-ups switched off), and a house you pressed Stop on. These
  release once there has been no text either way for `STOOD_DOWN_QUIET_DAYS`
  (7). That counts their texts, ours, calls, sends and nudges on the offer,
  and the offer's own date. The agent stays with the offer when any of these
  hold:
  - a text in the last week;
  - an offer made this week;
  - a person on the thread (`person_has_it`);
  - a pause with a date;
  - anything still coming on the offer.

  A no or pending/sold still releases at once. The send-time door
  (`ghl-broker/agent-focus.js`) asks the same function.
- **A held draft owns the agent for a week, not forever.** A held reply or a
  person's draft created `STALE_HELD_DAYS` (7) ago, or a queued text whose send
  time has passed, no longer owns the agent (`staleHeld` in
  `shared/follow-up.js`). It stays on the Desk. The agent check-in no longer
  waits behind it (`blockingDraft` with kind `agent_pulse`) and does not
  replace it (`supersededBy`). Every other machine text still waits on it.

A released agent gets the general check-in. An open offer is never the
check-in's house, and the past-house gate holds a draft that names it. "You
have the thread" was already bounded: 3 days after your last hand reply
(`PERSON_HAS_IT_DAYS`).

**An open offer never holds a silent agent (2026-10-16).** `openOfferIdle`
(shared/agent-pulse.js) lets the agent go to the check-in when the offer's
nudge, push or passed-house clock hasn't fired once in `SILENT_OPEN_DAYS` (14)
— since its last step, or since our number went out — and nobody has texted
either way in that time. A pause with a date, a person on the thread, or a
clock that is firing still holds them. Found on an agent texted 377K in a plain
reply: "that won't work", our ask for their number, then 15 days of nothing
while "an open offer" held him and no nudge ever went.

**Check-ins wait when they should and never repeat (2026-11-09).** Matt: check-ins
have to sound like him texting someone he knows. The audit found 63
word-for-word repeats in 60 days (34 on 11-09, two STOPs within minutes),
1,319 of 4,915 bot check-ins right after a no, a "later" or a house they gave
us, 56 to homeowners, 25 threads where we said we'd back off and texted
anyway, and the saved "I'm an assistant on Matt's team" in 9 threads.
`shared/check-in.js` reads the thread before a check-in is written
(`runProactive`, for every recurring check-in and the kinds about something
open):
- **The route** (`routeCheckIn`, first match wins):
  1. every text from them in 90 days is an auto-reply: **skip** 90 days;
  2. they asked whether this is a bot or AI in the last `aiComplaintDays`
     (30): **Matt's**. The text is drafted once and waits on the Desk with
     "they asked if this is a bot"; after that, nothing goes by machine until
     the 30 days are up;
  3. a homeowner's thread (our first text asked about their own house, no
     agent tag) on an agent check-in: **skip** for good;
  4. their last word was a plain no under `afterNoDays` (30) ago: **skip**
     to day 30;
  5. they said when to come back ("check back after the holidays", "every
     couple of months"), or WE did ("I'll check back after the new year"):
     **skip** until then;
  6. our last text took our number back (sent, then we passed within a day)
     and they haven't written since: **Matt's**, once.

  The kinds about something open (a live offer's nudge, the hot push, a
  counter, the second look, a promise, a price drop, the address chase, a
  deal follow-up, a walkthrough, and a dated, lead or unanswered
  `checkin_due`) are never held back by 4 or 5; 1, 2, 3 and 6 still apply.
- **A skip** sends nothing, writes no draft and never reaches the Desk. It
  writes `checkin_skipped { kind, why, until, route }` on the timeline. The
  agent check-in reads it (`AGENT_PULSE_LEDGER_TYPES`) and answers
  "not due: the check-in waits: …" until `until` (`evaluateAgent`), so the
  day's seat goes to the next agent; the buyer pulse does the same
  (`planBuyerPulse`). A word from them since lifts it.
- **Never the same text twice.** The agent check-in's fixed text follows the
  agent's own count of check-ins that went (`touch`, their
  `agent_pulse_texted` rows), from their contact's variant, never their place
  in the day's run (until now an agent third in line twice running got the
  same text twice). `pickVariant` walks past any text that repeats one of our
  last `repeatTouches` (6) texts, or spends a "once" phrase (desk, fixers,
  rentals…) one of our last three used. The buyer pulse's shape follows the
  buyer's own count of pulses the same way. The voice check's last look at
  send still holds a check-in that sat queued while another text of ours
  went and now repeats it, even with the voice check switched off.
- **The name they go by.** "Call me Kate", "I go by Rob", or texts signed with
  a short form of their GHL first name (the same first letter, never our own
  name) file the `goes_by` fact (both parties, app-only). Every fixed text
  and every prompt's name line uses it before the GHL name.
- **Settings** (`conversationAi.checkIns`): `noRepeat` (on), `repeatTouches`
  (6, 2 to 12), `respectLastWord` (on; rules 1, 3, 4, 5), `afterNoDays` (30,
  7 to 120), `aiComplaintDays` (30, 7 to 120). They only hold texts back, so
  they ship on. A misread no ("no, not yet") delays one check-in by up to 30
  days; expect about a third fewer agent check-ins in the first week.
- **Check.** `GET /api/outreach/pulse?agents=1`: agents waiting read "the
  check-in waits: …" with their `dueAt`. A contact's timeline shows "a
  check-in waited" with why and until when.

**Check-ins name one real thing, never a past house (2026-11-09).** Matt:
"check-ins need to sound more personable and not AI", and the same night:
"make sure the checkins dont reference past properties, that gets confusing
and annoying too". Agents answered the model's one-off texts 55.4% of the
time against 27.9% for the fixed ones, and 1,845 details they had shared sat
unused. So a check-in may be written around **one real thing** they gave us,
and none of those is a house.
- **Never a house from before** (the gate, live now, `shared/check-in.js`
  `strictNoHouse`, `checkInFlags`, `namesAHouse`, `namesBookHouse`). The
  agent check-in, the check-ins they asked for (dated, lead and our-word),
  the weekly deal-source check-in, the buyer pulse, the check-in after a
  pass and the cold ladder past day 2 are held when they name a street, an
  address, a house number, a house in their book, or point at one ("the
  place you called about", "the deal we did together", "that last one").
  Not even a deal we closed together, not even by its town. Their town or the
  area they work is fine (a town of two words, "Lake Stevens", is read as the
  town before any street word, so a house on a "Lake ..." road doesn't hold
  it). A held one is written once more, told why, then dropped with a
  timeline note; never on the Desk. An agent check-in or buyer pulse dropped
  that way also waits `skipDays` (`checkin_skipped`, "it named a house from
  before, twice") so the same person isn't tried again the next morning.
  Out of it: the listing
  ping about a listing they just posted, a relisted house, the net under a
  text of theirs we never answered, and a live offer's nudges (they name
  their house). The old `pastHouses` gate still holds any house we've had
  with them, word for word as before.
- **The agent check-in's hooks** (`shared/agent-pulse.js checkInHook`) no
  longer carry a house they mentioned ("mentioned") or one of our closes in
  their town ("closed_nearby"). With the composer off, the agent check-in's
  prompt is otherwise byte for byte what it was.
- **A lead with no day.** "I may have one coming up", "might have an estate
  soon" with no date (`shared/follow-up.js detectLead`) is booked as
  `checkin_requested { kind: "lead", dueAt: null, undated: true }`: nothing
  fires on it by itself (`isUndatedLead`; the lead sweep, the follow-up
  engine, Next follow-up and the audit's net all leave it alone). Their next
  regular check-in, no sooner than 14 days after they said it and not after
  60, asks about it with no address (`undatedLeadFor`): with the composer
  off, one fixed line ("{first}, any word on the one you said was coming
  up?", `LEAD_CHECKIN_TEXTS`), in either mode. Asked once: the texted
  event carries its `leadAt`, and asking once covers every time they said
  it before. Never asked once a house of theirs came in after it (one they
  named, an address chase, the house a reply was about). Not booked when
  the address chase already asks, when the text was about a house we know,
  when it was an "if" ("I'll let you know if I have one"), or when it fell
  through.
- **The weekly deal-source check-in** carries "check-in N of 6" and the words
  they offered in ("I'll keep you in mind for any fixers", `dealSourceWords`).
  It starts only when they offer to send us houses (`offersToSendDeals`).
  "Off market" or "first look" counts only with an offer in the same
  sentence ("I'll send you my off-market listings", "add you to my list for
  first look deals", "put you on my off market list"), never on its own:
  agents echo our check-in's words in a no ("nothing now, off-market ones
  hardly come my way", 2026-12-05 audit). A no in that sentence ("I don't
  send off market deals") stops it, unless a "but" turns it round ("Not
  adding anything new, but I'll send off market ones your way"). A reply
  read as a rejection never starts it.
- **Referrals to reach** in the morning post (#daily): someone an agent named
  for a house, by their first name and brokerage, and whose referral it was,
  by first name. Never a phone or an email. The bot never contacts them.
- **The composer** (`conversationAi.checkIns.composer`, **off**). It reads the
  thread and the record (`composeFor`, `checkInPack`) and ranks the one
  thing (`hooks[0]`), each dated:
  - agents: a lead they said is coming › a question of theirs we never
    answered (30 days) › a call's topic, never its house (45) › their own
    words about their market or plans (45) › a detail they shared (60, never
    health, money, a death, a divorce, or a seller's, client's or tenant's
    life) › their old no, after `afterNoDays`;
  - buyers: their own words › their read's quotes (`investor_reads`, 180
    days) › the town they bought in › a detail they shared.

  Nothing that names a house is ever a hook, and a hook one of the model's
  check-ins already used (`checkIn.key` on a texted event in the model's
  arm, `spentHookKeys`) is never used twice; the hook stamped on a shadow or
  control text was never said, so it isn't spent, and the report counts a
  hook only where the model said it.
  "Shadow": today's text goes; the model's, written from the one thing with
  our last three texts and the spent phrases in front of it, is kept beside
  it on the draft (`checkInShadow`), never sent. "On": `composerShare` percent
  of contacts (by contact id, so an agent stays in one arm) get the model's
  text, the rest today's. In the model's arm a check-in with nothing real to
  name waits `skipDays` (14; a deal-source week with nothing new since the
  last one waits a week) when `skipEmpty` is on, and the model may answer
  NOTHING TO SAY, which waits the same way. A wait writes `checkin_skipped`
  and never reaches the Desk. Dated, lead and our-word check-ins are written
  either way. Every draft and texted event carries `checkIn { arm, hook,
  detailKind, key }`. `personal` (on) lets a shared detail be the one thing.
  `buyerFallback` (off, 2026-12-11; "Buyers with nothing new still get the
  standard check-in"): a buyer pulse with nothing real to name is written
  from the standard buyer brief (confirm the buy box or ask for it) instead
  of waiting. Agents still wait.
  About 1 to 1.5 cents a check-in on the Batch API, double in shadow.
- **How to roll it out.** Automation → Bot replies → How the bot writes → "Texting rules" → "Check-ins:
  one real thing". Set Composer to Shadow for about a week; press **Read 3
  side by side** (`POST /api/outreach/pulse/preview { compose: true }`) until
  you've read about 30. Then On at 50% for three weeks and compare the arms
  on **What they did** (`GET /api/outreach/check-ins/report?days=30`: per
  arm and per one thing, sent, replied within a week, opt-outs, and why the
  ones that waited waited). Then decide the share.

#### The plan runs in its own process (2026-12-01)

The check-in stopped on 2026-11-17 and nobody turned it off. Its switches were
on, no lane tripped, the noon gate claimed a run every workday. The run never
got past planning: `planAgentPulse` reads the whole book (every profile,
every offer, up to 100,000 events twice, 50,000 activity rows) into memory
and folds it in one pass, and since the 11-18 outreach batches that pass held
the broker's one thread for minutes. While it ran every path answered 502,
Render restarted the service, and the run died with it; the daily gate's four
tries each did the same. Asking any page for the same plan (Line, Follow-up,
`GET /api/outreach/pulse`) took the broker down the same way (12-01, about
two minutes), which is also what the 11-30 502 bursts were.

Now, on Postgres, the plan is computed in a child process
(`ghl-broker/agent-pulse-worker.mjs`, started by `planAgentPulseIsolated`
with a 320 MB heap, lowest CPU priority, 15 minutes at most), the way the
county parcel read is. The worker reads the same database; the GHL reads
(workflows, tier cards) are done in the broker and handed over. The run
(`startAgentPulse`), the preview and the pages' shared plan
(`pulse-plans.js`) all go through `planAgentPulseFor`, which picks the worker
on Postgres and plans in-process on the JSON file (tests, a laptop) or with
`AGENT_PULSE_IN_PROCESS=1`. A plan that runs out of room, stalls or throws
fails on its own: the run records the error on the cursor (`error`,
`failed`), `GET /api/outreach/pulse` shows it (the Offers strip that also did is gone), and the
gate tries again later. Nothing falls back to planning in the broker.

Over the pipe `seats: Infinity` (no daily cap) goes as `"all"`
(`agent-pulse-wire.js`): JSON would have made it null and the run would
have seated nobody. Matt, 2026-12-01: no daily cap. The first run back after
the stall texts every agent who is due.

Tests: `ghl-broker/agent-pulse-worker.test.mjs` (a crash, a heap hog, a hang
and garbage each fail the plan and leave the test process standing; the real
worker plans the same picks as the in-process planner against the same seeded
store; no cap survives the pipe).

**The first deploy (12-01, 12:20 PT) took the broker down anyway.** Within
five minutes the boot tick's daily run (the deploy landed inside the noon
window), a Run now and a page open each started a worker, and three 320 MB
children beside the broker did what one in-process plan had. Two more rules
since:

- One plan worker at a time, broker-wide (`planGate`). A second ask waits.
- The worker's heap is sized from the room the container has
  (`fitWorkerHeap`: the cgroup limit less the broker's resident memory less
  160 MB headroom, no more than 320 MB; 64 MB on 12-01 let the container be killed before the child was). Under 128 MB the plan does not start
  and the run fails with "not enough memory for the check-in plan: the broker
  holds X MB of Y MB" on the cursor, where `GET /api/outreach/pulse` reads it. A
  child the container kills takes the broker with it; a plan that can't fit
  must say so instead.
- The root line (`GET /`) now ends `mem=<rss>/<limit>MB` (`containerMemory`),
  so the broker's memory can be read against the instance before and after
  a run, and a restart nobody deployed read against it.

If the line says the room is under 128 MB most of the day, the plan has to
get smaller, not the worker bigger: the next cut is the event read
(`loadPulseAgents`: every `text_summary` and the rest for 130 days, every
party), which could take only agent and no-party events and drop the lot
owners' and buyers' rows the planner throws away.

#### Machine texts a day — spreading a backlog over the week (2026-12-01)

The first run back after the stall had 1,392 agents due with no cap. The
composer held most of them ("nothing real to say" waits 14 days), but the
rest would have gone out in one afternoon: the scheduler only ever spread
machine texts across the current day (`nudgeSpreadHours`). Matt: spread it
over the rest of the week.

`conversationAi.autoSend.machineDailyMax` (Automation → Bot replies → What it may send →
"Automatic texts a day", 0 = no limit, off by default) is a budget for texts
the machine starts on its own (`waitsForAWorkday`: first texts, check-ins,
nudges, pass notes, deal texts). On each send-loop tick with a budget and a
pile due, `conversation-scheduler.js` reads the fortnight's sent and
scheduled drafts once, counts what each day already holds (sent by
`sentAt`, scheduled by `sendAt`, on the machine's wall clock), keeps as many
due texts as today has room for, and places each of the rest in the first
working day ahead with a seat, somewhere in that day's spread
(`spreadOverDays`). Weekends the page keeps and days off are skipped. A text
already placed on a day ahead keeps its day. Replies to their texts never
count and never wait. `out.budgeted` says how many moved.

A backlog is spread over the next `ceil(pile / budget)` working days, so the
budget is "how many a day", not "how many days": 600 due at 150 a day is
Tuesday to Friday.

### How often they asked, and when to stop asking (2026-10-14)

Reading 2,014 threads turned up agents who told us how often to check in,
and we kept the 21-day clock anyway: "check in no more than every 2–3
months" (texted a month later), "check back in a couple months" (texted
three weeks later, then two weeks after that), "you are on my email list so
you don't need to check in", "I have enough wholesalers". The address chase
kept asking after "please don't keep asking me". Brokerage auto-replies
(Redfin, the eXp desk) read as the agent writing back. The pure detectors
are in `shared/brush-offs.js`.

- **Cadence.** `cadenceRequest(text)` reads an agent's own text into days:
  - "every 2–3 months" is 75; "check back in a couple months" is 60; "a few
    months" is 90; "once a month" is 30;
  - "you're on my email list" or "don't need to check in" is 90;
  - "enough wholesalers", "too far apart to remain in contact", "don't work
    with wholesalers" or "pocket listings are illegal" is 120.

  The reply agent stores it as the fact `checkinEvery` (agent only, newest
  wins, app-only, no GHL field; you can edit or remove it in the drawer).
  The agent check-in waits at least that long for every kind of check-in,
  a fresh listing of theirs included, and the plan's reason reads "they
  asked for a check-in every N days". The same text never starts the weekly
  "I'll send you deals" chain, and the check-in sweep ends a running chain
  once the fact is there. It also never books the two-morning clock under a
  held reply.
- **"Check back in N months"** also books a dated check-in that far out
  (`checkin_requested`, kind `date`). A request now stands until 45 days
  after it was made, or two weeks past its due date, whichever is later
  (`requestStands`). The sweep reads requests up to `CHECKIN_LONGEST_DAYS`
  back.
- **The address chase stops on a no.** `refusesAddress(text)` covers "please
  don't keep asking", "you can see them when they're on the market", "I can't
  give the address until it lists", "can't share that", a bare "no" or "not
  yet", and "no, I'll tell you when". When their newest text since the chase
  started is one of these, the chase is closed (`address_pending_closed`,
  `reason: they_refused`, with `why`). A no that goes on with a lead is not a
  refusal. The chase also never starts on a text that refuses, or on land
  ("I still have a vacant lot", `notAHouse`): that closes with
  `reason: not_a_house`.
- **Auto-replies aren't replies.** `isAutoReply(text)` covers:
  - Redfin's "different number for texting" and the eXp desk menu;
  - "Thank you for your message, we will get back to you shortly";
  - out of office, Driving Focus, and a brokerage's SMS opt-in or CRM text.

  `startReply` drops these before anything runs. Nothing is drafted and no
  text summary is written, so the unanswered count doesn't reset, nothing
  waits on you, and no check-in is booked. `reply_not_needed` with
  `intent: auto_reply` settles it for the nightly audit, which also drops
  one on its own ("an auto-reply, not a person"). When the auto-reply names
  another number (`autoReplyNumber`), a `texts_elsewhere` event puts "Their
  texts go to another number" on Today, with the number. Update the contact
  in GHL or call, then dismiss it. The row clears after 30 days or when they
  text for real. The number goes only in the event and on the row, never in
  a log line.

No switch: these only make the machine text less.

**Agents who wrote back join it (2026-10-14).** Of the 1,049 agents we had
texted who sat outside the pool, 104 had replied at least once. They had no
profile, offer, card or fresh listing, so nothing would ever text them again.
Matt: all of them go into the check-in.
- **Who.** `loadPulseAgents` adds anyone with a reply on the timeline
  (`store.lastContactActivity`, inbound only), if we know they're an agent:
  - the reply was filed as an agent's;
  - or we imported them from the outreach pull;
  - or their timeline has our opener.

  A buyer or an unknown caller never joins. They come in as engaged, and
  opt-outs, stops, annoyed replies and the runner's GHL check (DND, tags)
  apply as for everyone.
- **Spread, not one burst.** Their last word is weeks old, so they would all
  be due the morning they join. Instead each agent's first check-in falls on
  their own weekday (Pacific) within `everyDays` of joining
  (`firstCheckInAt`, picked from their contact id). Weekends are skipped
  because the run is weekdays only. This applies only to the first check-in.
  Once they've been checked in on, or anyone has talked since, the normal
  clock takes over. A fresh listing of theirs waits for their day too.
- **The day they joined.** A replier who joins by their reply counts from
  today in every plan and preview until a real run writes it down. The first
  real run (`startAgentPulse`, not a dry run) records `agent_pulse_joined`
  for every such replier, picked or not, with `at` = now and dedupe key
  `agent_pulse_joined:<id>`. Later plans read their day from that event, so
  the spread holds from whenever the change first runs. The backfill below
  counts from the day it runs (`data.joinedAt` on its marker).
- **The backfill, once.** Many of the 104 answered a GHL workflow text
  before the app read inbound texts, so the app has no reply on record for
  them. `ghl-broker/scripts/backfill-replier-profiles.mjs`
  (`ghl-broker/replier-backfill.js`) reads the GHL thread of every outreach
  agent who isn't in the pool and isn't a buyer, three at a time. It sorts
  each one (`classifyReplierThread`):
  - **replied:** gets an agent profile and their last word on the timeline
    (a `text_summary`, or a `call_summary` for a call, with source `backfill`
    and dedupe key `replier_backfill:<id>`);
  - **opted out:** STOP, wrong number, "take me off", a stop at the end of a
    short text, SMS DND or a do-not-text tag. These are marked through
    `markUnsubscribed`, which adds the `unsubscribed` tag and event;
  - **left alone:** auto-replies only (a "Do Not Disturb While Driving"
    reply, or a brokerage desk line) and annoyed replies.

  A replay over the saved 2026-10-14 threads found 72 replied, 31 opted out
  and 2 auto-replies.

  Run it from `ghl-broker/` with `DATABASE_URL`, `GHL_TOKEN` and
  `GHL_LOCATION_ID` set; the broker's Render Shell has all three. Run it
  after the deploy that carries it:
  1. `node scripts/backfill-replier-profiles.mjs` is the dry run, and the
     default. It reads only and prints counts only: no names, phones or
     words. Check that the opted-out count holds the stops.
  2. `node scripts/backfill-replier-profiles.mjs --write` writes.
     `--limit N` runs a slice first.

  It's safe to run again: written contacts are in the pool and get skipped.
  Afterwards, `GET /api/outreach/pulse?agents=1` should show the engaged pool
  up by about 70, with their `dueAt` spread over the next `everyDays`.

**Repliers the pool already has (2026-10-16).** The 10/16 audit found 59+
agents IN the pool, sorted "cold" because the app had no reply from them,
who had written back in GHL (mostly to the old workflow texts in August and
September). Cold agents hear from us only about a fresh listing, so they
went months without a touch.
- **What.** `includePool` on the backfill also reads every pool agent with
  no reply on their timeline or drafts, no offer only their answer could
  have moved, and no stop (`poolNeverReplied`). A reply in GHL gets the same
  last-word marker, so they become engaged and join the regular check-in;
  an opt-out goes through `markUnsubscribed`. Auto-replies and annoyed
  replies are left alone. A reply found in their drafts is counted
  (`pool.hadReply`) and not read from GHL.
- **Spread.** Their first check-in is spread over `everyDays` from the run,
  like every joiner. A listing ping we sent them while they were cold (a
  ledger event with `data.segment: "cold"`, before the join) doesn't count as
  being on the clock, so it doesn't make them due all at once.
- **Running it, without the Render Shell.** `POST
  /api/outreach/repliers/backfill {dryRun = true, includePool = true,
  limit}` starts it as an in-memory job (one at a time, 409 otherwise),
  three GHL threads at a time and paced, as the script reads them. `GET
  /api/outreach/repliers/backfill` has `progress` while it reads and
  `result` when done: counts by class (`kinds`, `why`, `pool.kinds`,
  `written`), never a name, phone or word. Run the dry run first and check
  that `pool.kinds.opted_out` holds the stops; then `{dryRun: false}`. A
  `limit` reads a slice (the agents outside the pool first). The script
  takes `--include-pool` too. Reruns are safe. No switch: it runs only when
  asked.
- **Check.** `GET /api/outreach/pulse?agents=1`: the engaged count up by
  about `written.markers`, their `dueAt` spread over the next `everyDays`.

**Our own word is a clock (2026-11-09).** In 25 threads we told an agent we'd
back off ("I'll check back in a couple months", "after the new year") and a
check-in went two weeks later anyway. `ourCheckBack(text, now)`
(`shared/brush-offs.js`) reads our own texts the way `cadenceRequest` reads
theirs, first person only: "every few months" is a cadence; "in a couple
months" is that far out; "after the new year", "after the holidays", "in
January", "in a few weeks" are the day they name. Anything sooner than two
weeks is the conversation's next turn, not a clock. It runs on every agent
text that goes from the app (`sendReplyDraft`, `noteOurCheckBack`) and on
your own hand texts (`notePromiseInHandText`), for agents only: a contact the
record files as a buyer (or anything but an agent) is left alone, and the
write never files anyone as an agent:
- a wait of a month or more is the `checkinEvery` fact with source "our word"
  (shown as "from our own text"), which the agent check-in already waits at
  least;
- a day is a `checkin_requested` (kind `date`, `ours: true`) on it, so the
  check-in that goes is the one that keeps our word, in new words (never the
  wording of our old text, which the voice check would hold as a repeat).
  It never names a house from before: the gate holds any street, address or
  house of theirs in it, writes it once more, then drops it (no Desk row);
- the routine check-ins (the agent check-in, the cold ladder, the deal-source
  week, the buyer pulse) read the same words off the thread and wait until
  then (`shared/check-in.js` rule 5). A live offer's nudges, the hot push and
  the other kinds about something open are untouched.

**"Are you a bot?" is Matt's (2026-11-09).** A reply to a text that asks whether
this is a bot or AI (`AI_COMPLAINT_RX`, shared/voice.js) never goes by itself:
the draft waits with "they asked if this is a bot", needs a person, and the
gate holds it (`botAskFlags`), so no audit releases it. The prompt's IDENTITY
line no longer recites `persona.ifAskedIfBot`; it tells the model to leave the
reply empty, and never to claim to be a person or a bot. What you saved there
stays for you to send by hand (Settings > Conversation AI). A text that only
asks ("are you a bot?") is never read as an opt-out: the model's read of one
is overruled and nobody is tagged for asking. "Is this a bot? stop texting
me" is still a stop. Every machine check-in to them waits 30 days
(`aiComplaintDays`).

### The daily sweep (outreach autopilot)

Automation → Agent texts → Setup → "Run outreach every day on its own". Once a
weekday (the `OUTREACH_SWEEP_HOUR` hour in Pacific time, default 10 = 10–11am,
on the broker's 15-minute tick, `job_cursors` row `outreach`; untick "Weekdays
only" for every day) the broker pulls — with a county list, the counties in
turn from where the last run stopped (`job_cursors` row `outreachPages`), filtered at RentCast
to listings at least 45 days old of the chosen property types, with requests
spread over the billing month to the plan's number (below) — picks the most distressed
agents nobody has talked to (status new, no GHL match, a phone, at least one
distressed listing unless you untick that), imports up to the daily cap
(default 12, max 500), and says hello the configured way.

The follow-up (`outreach-followup.js`, `OUTREACH_FOLLOWUP_HOUR`, default 11am
Pacific, row `outreachFollowUp`) puts agents enrolled by the "GHL workflow"
first touch who haven't answered in N days (default 14) into the follow-up
workflow. It needs `conversations.readonly` to see who wrote back.

**The listing says it needs work (2026-10-17).** Matt: "we're simply
reaching out on a listing that has distress signals … double-check that it
has distress signals." The 10/16 run texted 375 agents off RentCast's numbers
alone (a price cut, or built before 1980), and the answers were "move in
ready", "new construction", "it's pending", "did you look at the listing?".
With `outreachAutopilot.distressCheck.enabled` (off by default; `perRun`
default 200, max 600 lookups) the sweep reads each picked agent's listing on
Zillow (`deps.screenListings` → `fetchZillowListings`, 40 to an actor run,
about a fifth of a cent each) in the pick's order, until it has 1.2 × the
day's number or the lookups are spent, and keeps only listings still for
sale whose remarks say they need work (`shared/listing-distress.js`: a
strong word like fixer, TLC, as-is, estate, contractor special; or a soft
one like dated, make it your own, with nothing saying remodeled, move-in
ready, turnkey or new). Built in the last ten years is out whatever it says.
No remarks, or Zillow can't find it, is out. What Zillow said is remembered
30 days on the `outreachScreen` cursor, so a listing isn't bought twice. A
failed lookup texts nobody it would have checked. `last.screen` has the
counts (`checked`, `remembered`, `kept`, `dropped` by reason, `waiting`).
The off-market seats keep their own Zillow status check.

**Day 2, then every 14 days, and an intro email (2026-10-20).** The
cold-agent ladder (`outreach_nudge`) defaults to `steps [2]`, `repeatEvery
14`: follow-up 1 on day 2 is Matt's "following up on my earlier message …
the uglier the better" text (`opener.followUps[0]`), and each repeat after
it is a check-in from `outreachAutopilot.opener.checkIns`, the next one
along each time (`repeatN` on the descriptor). Before this a repeat rung
read as step 1 and resent follow-up 1. Repeats end with the sweep's 60-day
window (`OUTREACH_NUDGE_WINDOW_DAYS`), so the last is day 58. A saved ladder
is kept as saved: the live one is set on Automation → Agent texts. The intro
email (`outreachAutopilot.introEmail`: `enabled`, `autoSend`, `day` 2,
`subject`, `body`; off by default) runs at the end of the morning follow-up
sweep (`ghl-broker/outreach-email.js`): an agent the app first-texted
`day` to `day + 5` days ago, with no reply, offer or deal since and an email
in GHL that hasn't opted out, gets one email draft (`outbound.kind
"outreach_email"`, channel email), claimed by an `outreach_email_queued`
event (dedupe `outreach_email:<contactId>`, once ever). It's scheduled
across the machine hours when `autoSend` is on and the broker may send,
otherwise it waits in the outbox. The send goes through `sendReplyDraft`
with every guard a text has. `job.emailed` and the job's rows say what it did.
An email also goes with each 14-day check-in (`outreachAutopilot.checkInEmail`:
`enabled`, `autoSend`, `emails` [{subject, body}]; off by default; four short
lowercase-subject defaults). Same sweep, after the intro emails
(`runCheckInEmails`): only to agents with an `outreach_email_queued` since
their first text, no reply since, on a repeat rung's day (up to 3 days late,
never past the 60-day window), claimed by `checkin_email_queued` (dedupe
`checkin_email:<contactId>:<step>`). Kind `checkin_email`; the next email
in the list each time, starting from the contact's variant.

#### The agent emails are gone (2026-11-30)

Matt, 2026-11-30: "Can we get rid of the email sequence to agents? That's
actually not working at all. Currently we have a drip email along with our
SMS going out. SMS is working, the email sequence is not." The day-2 intro
email and the check-in emails above are removed, not switched off:
`shared/outreach-email.js`, `ghl-broker/outreach-email.js` and their
vendored copy are deleted, the morning sweep no longer has an email phase,
and Agent texts no longer draws or edits an email step. The numbers
behind it were already in the 11-09 voice audit: 1.7% replies on 408 intro
emails, none on 124 check-in emails, and 48 of them went to agents who had
opted out by text before the channels were joined up.

- **What runs now:** the cold ladder is texts only (first text, day-2
  follow-up, the 14-day check-ins, the last word). `job.emailed` stays on
  the follow-up job row, always 0, so the Follow-up page keeps its shape.
  `jobSwitches().followUp` and the sweep's own gate turn on a ladder alone.
- **Settings:** `outreachAutopilot.introEmail`, `.checkInEmail` and
  `.postalAddress` are no longer normalised, so a saved copy is dropped on
  the next save of that section and is ignored until then. The live account
  had `introEmail.enabled` and `autoSend` on and `checkInEmail` off
  when this shipped; neither matters once the deploy is live, because
  nothing reads them.
- **What stays:** the event types `outreach_email_queued` and
  `checkin_email_queued` and the draft kinds `outreach_email` and
  `checkin_email` keep their labels (`shared/contact-record.js`,
  `shared/conversation-ai.js`, `shared/voice.js`), so the emails already
  on a contact's record still read as what they were, and a draft of either
  kind still in the outbox still sends, dismisses or waits by the same rules
  as any machine email (opt-out, stop bot, the voice check). Discard the
  ones in the outbox by hand if you don't want them. Every other machine
  email is untouched: the written offer, deals by email, the gatekeeper
  sequence, the owner texts' email fallbacks. `fillParagraphs` moved to
  `shared/standard-texts.js` for the console's samples.
- **Check:** the morning sweep's job row shows `emailed: 0`; the agent
  chart has no email step; `GET /api/offers/settings` after a save of the
  Agents section shows no `introEmail` key.

#### The cold ladder after day 16: days 30, 44 and 58 (2026-11-09)

**What was wrong.** The ladder found its agents with one read of the 60-day
window capped at 5,000 events, and the store keeps the newest rows when it
cuts. At October's volume (first texts, follow-ups, and every agent's and
buyer's replies) that was about the last three weeks, so an agent first
texted a month ago wasn't in the read: of 69 day-30 check-ins due by 11/6,
one went. The follow-up page planned from the same read and showed nothing
missing. The old check-in pool had three texts for four rungs, so day 58
repeated day 16.

**The read.** `coldWindowEvents` (`ghl-broker/follow-up-sweep.js`) walks the
window a page at a time (`contact-events.js allEventsSince`, ceiling
200,000) for `COLD_WINDOW_TYPES`: the app ladder's types, the GHL cohort's
(`nudgeGhlCohort`) and the two email claims. One walk serves both ladders.
The morning sweep reads anew (`fresh`); the follow-up planner
(`follow-up-engine.js`) reuses a walk under 10 minutes old, and a second
caller while a walk runs shares it, so opening Reports adds no heavy read.
A walk cut at its ceiling sets `job.readTruncated` (and `last.readTruncated`
on the `followUp` cursor), `readTruncated` on `/api/dashboard/followup`,
and logs one line with the count only.

**Order.** The run's cap (`MAX_STARTS_PER_RUN`, 150) is unchanged. Cold
candidates are sorted so the day-2 follow-ups go first, other configured
rungs next, the repeat check-ins last, longest overdue first within each
(`ladderOrder`). A missed rung is never sent in arrears: an agent whose day
30 was lost gets day 44 when it comes, once (`dueStep`). The overdue rungs
spread themselves through the morning's machine queue (`MACHINE_BURST`,
`spreadAcrossDay`).

**The texts** (`shared/outreach-opener.js`, filled by
`shared/standard-texts.js`; mode `template`):
- Day 16, 30 and 44: `opener.checkIns`, the next one along each rung. The
  defaults are ten short texts that name their town, off the first-text
  house's address ("Hi Dana, any houses around Halden that need real work
  lately?"). With the town known, the default list uses only the seven that
  name it; the other three are for an agent with no town on record. A saved
  copy of the 10/20 three ("circling back … desk", "checking in … radar",
  "distressed or value-add … always happy") reads as never changed and gets
  the new ones; a list Matt edited is kept as he wrote it.
- No house, ever (Matt, 11-09: check-ins never reference properties). No
  check-in names the first-text house, a new listing of theirs, or any
  street or address; their town is their area and is fine. A new listing of
  theirs is the listing ping's to text (the agent check-in), not the
  ladder's.
- The last rung (`COLD_LAST_RUNG_TEXTS`, `repeatMax` on the descriptor: the
  last repeat inside the 60-day window, day 58 on `[2]` every 14) says it is
  the last one. A person on "check in more" reaches their rungs in half the
  time, so their last is day 114; on "less", day 16 (the sweep passes
  `subject.pace`, `repeatOf` in `reply-agent.js`).
- None repeats us: the drafter reads our last six texts off the thread
  (`ourLastTexts`) and skips a text whose words, greeting and name aside,
  match one of them (`plainBody`). A pool with nothing left falls back to
  the check-ins, then to the model.

**Check-ins they asked for, same fix.** `runCheckInSweep`
(`ghl-broker/promise-sweep.js`) read its 45 days of requests in one capped
read with every text and call, so a "check back in a month" three weeks old
could fall out of it. It now walks `checkin_requested` and `checkin_sent`
whole, then reads texts and calls per contact only for a request that is
due. A capped read that still decides a send sets `truncated` on the run.

**One first text for everyone (2026-12-28).** Every first text is one of the
saved ones (`outreachAutopilot.opener.examples`), in every county, whether the
listing is up or came down lately, and on a focus county's ping. Pierce's own
texts (since 10-26) and the recent listers' (since 11-09) went out over the
saved one, with fewer replies; they are retired and kept only so the
scoreboard can name them. A saved text with a blank we can't fill (no town)
gives way to a default that needs only the address (`opener_default`). Day 2
is follow-up 1 as saved, not one of eight.

**The texts are Matt's own (2026-10-17).** The first text, its 14-day
follow-up (`outreach_nudge`) and the plain agent check-in are fixed texts in
his voice, filled in (`shared/standard-texts.js`), not written by the model:
modelled on the Brenda and Rigo threads that became deals. First text:
"Hi Brenda, saw your listing at 14820 SE 172nd St. I'm local and fix up
houses. Is it a bit of a project, or pretty turnkey? If you've got other
fixers on your radar, I'm all ears." Which text an agent gets follows its
variant or contact id. The first-text set is `outreachAutopilot.opener.examples`
(blanks `{first}`, `{address}` = number and street, `{street}`, `{town}`,
`{county}`); `opener.mode` `"ai"` goes back to the model writing each one
(the 10/16 "plain" voice). The nudge and check-in sets are in code;
`outreachAutopilot.pulse.mode` `"ai"` goes back to the model for check-ins.
The model still writes the off-market seats (the turnkey seats have had
their own saved text since 2026-12-28, see Turnkey seats), a check-in about a
house they mentioned, the deal-thanks, the off-market listing ping and
Matt's 15. A sent first text records `style: "standard"` and
`standard: { set, index }` on the draft's outbound. The pass after a "too
nice" answer (`QUALIFY_PASSES`) is a thanks plus their other fixers, with no
list of what we buy.

**The run fills the day (2026-10-02).** A run used to stop at the first
county that yielded anyone: Pierce gave up one new agent and the day was over
with requests unspent. Now a run reads county after county, each at most
once, while it has requests left and fewer picks than 1.5 × the daily cap
(room for the agents the import finds already in GHL). Each county's agents
import into that county's own batch ("Autopilot · Pierce, WA"), the day's
cap shared across them; an agent with listings in two counties is picked in
the first. A run stops before a pull, not after one, once its requests are
spent. The turn stays on the first county left with pages and people in it;
otherwise it passes to the county after the last one read. A run stamps
`run.beatAt` on the cursor after every pull and import, and a stale run is
measured from the last beat, so a long run isn't retried while it works.
`last.tried` lists up to 12 counties with their pick counts.

**The whole state in one read (2026-10-02).** Automation → Agent texts → Setup →
"How to read them" (`outreachAutopilot.coverage`, default `"counties"`).
`"statewide"` asks RentCast for the counties' state (`state=WA`, no circle),
paged from the `statewide` place on the `outreachPages` cursor, and files each
listing under the county it names when that county is on the list
(`listingInCounty`); the rest of the state is dropped. Each county's agents
are ingested into its own "Autopilot · King, WA" batch, so Found attribution
on Flow is unchanged. "Cheap" is measured against the listing's ZIP median
when the ZIP has 15+ priced listings in the read, else its county's
(`medianIndex` in outreach-score.js) — never one median for the whole read.
One pull record carries the requests. A resumed lap starts 50 listings
before the saved place (`STATEWIDE_STEP_BACK`) because listings come and go
overnight; rows are keyed by listing and agent, so nothing is added twice. A
lap read to the end starts over the next run. Sweep pulls refresh agents'
last-message dates weekly, like the GHL match; the pull cache holds at most
40,000 listings all together. `runPull` was split into `fetchListings` and
`ingestCohort` for this; the button's pulls are unchanged.

**Who the pick can reach (2026-10-02).** The pick reads
`store.listOutreachPickable`: rows that are new, not in GHL (no contact id,
no `doc.ghl.contactId`), have a phone, and aren't imported, skipped or matched
under the same agent key in any other batch — most distressed first. It used
to read the newest 1,000 "new" rows, which agents already in GHL and agents
with no phone (both stay "new" forever) could fill. One phone is one person:
two rows with the same phone are picked once a run.

A pull fills a blank phone from what we already hold
(`store.findOutreachPhones`): the same agent key in another pull, or the same
name at the same office when no one else in the pull shares that name there.
The row carries `doc.phoneFrom` ("another pull" / "name and office"), and a
filled phone is never a source for another fill. The office's own phone
(`officePhone`) is never used for texting. GHL is asked about an agent once a
week (`GHL_RECHECK_DAYS`), not on every pull, and never about one with no
phone; the import still asks again, one at a time, before it creates anyone.

**A phone from Zillow (2026-10-02, off by default).** Automation → Agent
texts → Setup → "Find a phone on Zillow for agents RentCast has none for"
(`outreachAutopilot.zillowLookup {enabled, perRun 25}`). On the sweep's pulls
only, after the cross-fill, agents still without a phone have their hook
listing read by the Apify Zillow detail actor (`fetchZillowAgentContacts` in
rehab-scan.js, `apifyToken` from Settings, ~$0.002 a listing, at most
`perRun` per pull — one budget across a statewide pull's counties). The phone
is kept only when Zillow's agent has our agent's last name
(`sameLastName`); an email is filled only when we had none. The row carries
`phoneFrom: "zillow"`. The Zillow field names (`attributionInfo.agentName /
agentPhoneNumber / agentEmail`) were not checked against a live row when this
was built: before turning it on, `POST /api/outreach/zillow-agents/preview
{limit}` runs it on up to five no-phone agents and returns only which fields
came back and yes/no flags — never a name or a number.

**The RentCast meter (2026-10-02).** Matt moved RentCast to the Foundation
plan (1,000 requests a month) to find more agents. A run may spend what's
left of the billing month, less the reserve, divided by the workdays left —
at least one, at most `MAX_REQUESTS_PER_RUN` (40). The month is counted
from `cycleDay` in Pacific time and is summed by the store
(`sumOutreachRequests`, every pull since the cycle began); it used to read
the newest 200 pulls and undercount. The Pull button stays at ten requests a
press. `GET /api/outreach/autopilot` returns `budget {used, budget, reserve,
runsLeft, perRun, since}`; the Agent texts meter reads the same numbers. The
Activity page's meter (`GET /api/dashboard/summary` `outreach.usage`) reads
`rentcastBudget` too since 2026-11-09: from the billing day, against the plan
in Settings (it counted from the 1st against a hard-coded 50).

**When it doesn't happen (2026-09-16).** The sweep started at 10:03,
imported one agent at 10:08 and then sat "running" on a GHL request that
never answered; the tick saw a run in progress and never retried, and the
11:02 deploy wiped the job with the day stamped as done. Three fixes:

- **No GHL call waits forever** — `GHL_TIMEOUT_MS` (30s) on every request in
  `ghl.js`, so a hang throws and the retry machinery gets its turn.
- **The run lives on the cursor, not just in memory**: `doc.run` while it is
  going, `doc.last` (county, imported, candidates, already-in-GHL, error) once
  it is over. A run the cursor says is going with nothing behind it for
  `STALE_RUN_MS` (45 min) is retried as if it had failed. `GET
  /api/outreach/autopilot` returns `run`, `last`, `tries`, `failed`, `error`,
  and the Agent Outreach strip shows them when no job is in memory — so
  "what happened to outreach today?" is answered by the page.
- **A failed day comes back until the working day is out**: six tries,
  twenty minutes apart at least, 10am–5pm Pacific (`MAX_DAILY_TRIES`,
  `RETRY_WINDOW_HOURS`), not three tries by lunch.

**The listing check keeps fixers, and Slack says when a day opens few
(2026-11-09).** First texts to new agents fell from about 58 a sending day
(10/19–10/27) to about 2 a weekday. On 11/9 the sweep picked 108 agents,
102 were dropped from the check's memory, 6 were read, 1 was kept, and
nothing said so. Four changes:

- **More "needs work" wording** (`shared/listing-distress.js`). Strong now
  also reads "needs" plus up to three words plus work, repairs, updating,
  roof, floors, paint, carpet, kitchen, bath, siding, windows, furnace,
  plumbing or electrical ("needs new flooring and paint", "needs a new roof
  and some updating"), but never after doesn't / does not / won't / no /
  nothing, never "your needs", "you need" or "buyer needs to verify", and
  the words between are never and / with / including / plus / no, so
  "everything it needs including a new roof" isn't a need;
  "could use some updating / work / TLC / love"; "ready for your updates /
  renovation / remodel / ideas / vision". Soft now also reads value-add,
  original owner and "no repairs" (seller will make no repairs), plus
  "ready for your personal touch", which finished houses say too, and
  "cosmetic work / updates / repairs" (not "recent cosmetic updates",
  "seller has done cosmetic updates" or "cosmetic updates throughout").
  Cosmetic is soft because "gorgeous cosmetic updates, move-in ready" is
  work the house has had; "needs cosmetic updates" is still strong. A
  finished word still beats a soft one ("move-in ready with no repairs" is
  dropped), and "doesn't need any work", "needs no work", "needs little to
  no work", "requires no repairs", "no repairs or updates needed", "no
  cosmetic work needed" or "no repairs necessary" counts as finished.
  No remarks is still out.
- **Old misses are read again** (`outreach-sweep.js screenAddresses`). Each
  remembered read on the `outreachScreen` cursor carries the rules version
  it was made by (`v`, `SCREEN_RULES_VERSION` = 2). A "nothing says it needs
  work" drop made by older rules is read again; a "reads finished", pending
  or new-build drop still stands for 30 days (`SCREEN_REMEMBER_DAYS`). A
  "still for sale and needs work" read is trusted 3 days
  (`SCREEN_KEEP_OK_DAYS`), so a ping doesn't name a listing that went
  pending since. Re-reads count against `distressCheck.perRun` (about a
  fifth of a cent each). `last.screen` adds `reread` and `rememberedDrops`.
- **Listings that say nothing either way (2026-11-18,
  `distressCheck.keepUnsaid`, off by default).** The 11-18 sweep picked 171
  agents and the check kept 5; 76 of the rest had remarks that said nothing
  about condition. With `keepUnsaid` on, a listing still for sale whose
  remarks say neither "needs work" nor "finished" keeps its agent picked: the
  first text already asks whether it needs much work. "Reads finished",
  pending or sold, built in the last ten years, bank-owned, not on Zillow and
  no remarks are left out as before (the turnkey seats are read on their own,
  and keep "reads finished"). The read is remembered unchanged
  (`ok: false`, "nothing in the remarks…"), so switching the setting off
  needs no clean-up; while it is on, such a read is trusted only
  `SCREEN_KEEP_OK_DAYS` (3), like any listing we would text about.
  `last.screen.unsaid` counts them, and the run's summary line says how many
  were kept that way. The agent check-in's own listing read
  (`agent-pulse.js`) does not use it. Turn on: `PATCH /api/offers/settings`
  `{ outreachAutopilot: { distressCheck: { keepUnsaid: true } } }`.
- **A check that can't run fails the day.** With the check on, the sweep
  asks `screenListings` with an empty list before the pull (free: it only
  checks the Apify token). No token, or a broker that can't read Zillow,
  fails the run before a RentCast request is spent. A lookup that breaks
  partway keeps the agents it already kept, imports them, and then fails
  the run. Either way the tick tries the day again inside the window, and
  #machine gets the usual "failed its last run" line.
- **An empty day says so** (`outreachAutopilot.minNewAgentsPerDay`, default
  10, 0 = never; no Settings field yet, set it in the saved settings). When
  the day's run (not Run now, not a dry run, not a failed run) opens fewer
  new agents than that, or than the daily cap if that is lower, the run
  writes `emptyDay` on the `outreach` cursor and the next tick posts one line
  to Slack #machine (`slack-notify.js runSlackPings`, machine stream on):
  "Agent sweep opened 1 new agent today (alert below 10): picked 108,
  remembered drops 101, read 6, kept 2, budget 12 RentCast requests,
  counties with nobody new 1. Biggest reason: no sign it needs work (50)."
  New agents are the first texts the app drafted (first touch "app"), or
  the contacts the import made (first touch "ghl" or "workflow"). The
  reason is the RentCast budget, a missing workflow, no room under the
  Conversation AI's cap, nobody new, or the biggest of the check's drops,
  already-in-GHL skips and agents the check didn't reach. Once a Pacific
  day: claimed on the `slackPings` cursor and marked `lastEmptyAlertDay` on
  the `outreach` cursor; a record from an earlier day is never posted.
  Counts and reason words only, never a contact; it sends nobody anything.
- **The day is the Pacific date** (`daily-gate.js ranThisDay`). "Ran today"
  used to be "under 20 hours ago", so a retry at 2:30pm left the next 9am
  or 10am run under 20 hours and, since a fresh day may only start in its
  own hour, cost the whole next day. The outreach sweep, the gatekeeper
  sweep and every `claimDailyRun` job (follow-up, the agent check-in and
  Matt's 15, dispo, price watch, tier check, thread reads, price scorecard,
  nightly enrich, outreach follow-up, the Slack morning and evening posts)
  now compare Pacific dates; a UTC job whose window runs over midnight
  Pacific is still one run. The outreach cursor now carries `lastDaily` like
  the others. Callers' `minGapMs` is no longer read. The buyer check-in,
  investor reads and sync, the nightly audit and the coach keep their own
  20-hour gates for now.

**Who says hello** is a setting. `app`: the bot drafts the first text from
the hook listing (`outreach_open` on the agent playbook — turn on "First text
to new agents" there) and the GHL trigger tag is *not* applied, so the
workflow template cannot text them too. `ghl`: the trigger tag as before and
no bot draft. Either way the import needs `OUTREACH_IMPORTS_ENABLED=true`;
without it the sweep pulls and reports who it would have imported.

The first text is draft-only until `first text about their listing` is ticked
on the agent auto-send list — that is the shakedown. When it actually leaves,
an `outreach_sent` event lands on the contact, and that is what the
"Reached out, no reply" ladder (2/5/9/14/21/30 by default, off by default)
counts from. Any reply, an offer, a realm-yes, or a deal ends the ladder;
when it runs out the agent is counted on Reports → Activity ("N cold agents never
answered", `counts.coldNoReply`). It is not a row on Today (2026-09-17): there
is nothing for a person to do about an agent who never answered.

**The GHL workflow's cohort gets the app's follow-up (2026-10-16, off by
default).** Agents whose first text came from the GHL workflow (before
2026-10-04) carry an `outreach_enrolled` (kind `first`), not an
`outreach_sent`, so the ladder above never counted them. Their follow-up was
the GHL follow-up workflow's, and on 10/16 195 of them who never answered had
heard nothing in 15 to 45 days (about 73 workflow texts had gone out since
10/1 in all). `outreachAutopilot.nudgeGhlCohort` (default false) puts them on
the same "Reached out, no reply" ladder (`ghlCohortCandidates` in
follow-up-sweep.js):
- **Who.** A GHL first text in the last 60 days, no app first text, no offer,
  realm-yes or deal since, and no text of ours since (a check-in, a hand
  reply, an address chase, another follow-up). Counted from the GHL first
  text; any reply ends it, as for everyone.
- **GHL decides last.** Before a rung is claimed (a dry run too), their GHL
  thread is read (`afterFirstText`). Skipped, unclaimed: they wrote back
  there (a text or a call); GHL sent anything more than 6 hours after the
  first text that wasn't marked failed (the follow-up workflow did deliver,
  or a person texted); no first text in the thread; a thread that can't be
  read.
- **One system.** After the claim and before the draft starts, the contact
  is taken out of `followUpWorkflowId` (best-effort, written down as
  `workflow_left`). The GHL follow-up (`outreach-followup.js`) also skips
  anyone the app already followed up.
- **County.** The nudge names the county of their outreach row's listing
  (`doc.hook.county`), else the batch they were imported into ("Autopilot ·
  Pierce, WA"), and the listing from the enrollment.
- **Turning it on.** `nudgeGhlCohort: true` and `followUpEnabled: false`
  (keep `followUpWorkflowId` set: the removal needs it). The agent check-in
  then stops treating "the outreach follow-up workflow" as their owner.
- **Check.** `POST /api/offers/automations/conversation/follow-ups/run
  {dryRun: true}` (or the morning run), then `GET
  /api/offers/automations/conversation/follow-ups` for the job's `results`:
  rows with `ghl: true` say "would send" with the county, or why they were
  skipped. After a live run, a started row carries `ghlFollowUp: "removed"`,
  and the contact's timeline has the `follow_up_sent` (`outreach_nudge`) and
  a `workflow_left`.

**The app's first text (2026-10-04).** Matt moved the first text from the
agent-smsblast workflow to the app, so each one is written fresh in his voice:
- **Voice.** Automation → Agent texts → Setup → "How you'd write the first text"
  (`outreachAutopilot.opener.examples`, `shared/outreach-opener.js`). It
  defaults to his workflow template plus three variants. Each agent leads with
  a different example (`variant`, a hash of the contact id).
- **County.** The listing's own county from RentCast (`hook.county`), or else
  the county the sweep was reading. The text names that county and no other
  place. The "Reached out, no reply" nudge names the same county, read from
  `outreach_sent.data.county`.
- **No sign-off.** GHL's Messaging Compliance settings (Phone System →
  Messaging) add "Thanks, Matt" and "No worries if not can stop" to the
  first SMS a contact gets. The bot is told not to write either, and
  `stripSignOff` cuts any sign-off or opt-out line from the end of an
  `outreach_open`/`outreach_nudge` draft anyway. An example containing "can
  stop" is dropped, and a sign-off at the end of an example is cut. The first
  text stays under 200 characters (`OPENER_MAX_CHARS`; it was 250 until
  2026-10-15). A reply that arrives within minutes still
  matches our draft, so it isn't held as a person's thread.
- **Short, one question (2026-10-15).** The funnel review: first texts under
  about 230 characters got 54% replies, longer ones 33–36%, and the required
  other-fixers line cost about 12 points. The defaults are now four examples
  of about 150 characters with one question each and no fixers line, and the
  `outreach_open` rule asks for two short sentences and one question, with the
  county line optional. A turnkey seat is told to say it looks finished and
  ask lightly whether they ever see ones that need work. The fixers ask moves
  to the reply to their first answer. `normalizeOpener` reads a saved list of
  the old defaults (`LEGACY_DEFAULT_OPENER_EXAMPLES`) as unchanged and serves
  the new ones; an old default mixed in with Matt's own is dropped, and so is
  any saved example over 220 characters. An answer to our first text is
  recognised by its sent `outreach_open` draft (`lastLineIsOurFirstText`), not
  the words "came across your listing", which the new texts mostly don't say;
  the phrase still counts for the GHL workflow's template. Check: `POST
  /api/outreach/opener/preview` gives three samples, each at most 200
  characters, none asking for other fixers.
- **Plain, like a person (2026-10-16).** Matt: "the first text to agents look
  slightly spammy, can we make them more approachable and like a human". The
  day's batch read like a mass text: a remark about the house ("dates back to
  the 60s, always curious what's behind those walls", "surprised it's been
  sitting"), "I flip houses around Whatcom County", the full street address,
  and "project or pretty turnkey?" on most. Now the `outreach_open` rule asks
  for the street by name without the house number (`streetName`), the town
  at most (no county or region), a few plain words about who we are ("I fix
  up older homes locally"), and one plain question ("does it need much work,
  or is it pretty move-in ready?"). Nothing about the house itself, no
  compliments, no jokes, "fix up" or "renovate" rather than "flip".
  `OPENER_MAX_CHARS` is 160 (the plain text is about 120). The opening moves
  and the who-we-are lines still vary per agent; `WHAT TO NOTICE` and the
  humour line are gone (`outbound.notice` is always ""). New defaults; the
  2026-10-15 set (`PREVIOUS_DEFAULT_OPENER_EXAMPLES`) saved word for word
  reads as unchanged. "good bones" and "soft spot" join the overused phrases,
  and no opening move may say "caught my eye" any more. A cold agent's
  fresh-listing check-in gets the same plain voice. The draft and
  `outreach_sent` carry `style: "plain"`, so replies can be compared with the
  texts before. No switch: it is how the first text is written.
- **Redrafting held first texts (2026-10-16).** `POST
  /api/outreach/autopilot/first-texts/restyle {dryRun = true, since, limit}`
  (`restyleFirstTexts`): every first text you held before it went (flag "held
  by you", written since `since`, default the last day) is put aside —
  dismissed, `dismissedBy: "restyle"`, flag "restyled — not sent", which the
  coach reads as the machine binning it, not you — and the agent's first text
  starts again about the same listing through `openFirstText`. Never an agent
  with an `outreach_sent`, nor a draft held for another reason. A restyled
  draft doesn't count as the agent having a draft, so one whose new text a
  restart drops is found by the lost path of `retryFirstTexts`. These are
  drafted directly (`subject.direct`), not through the Batch API: you held them
  to send today, and a batch round can take 15 minutes for each rewrite. They
  still run on the machine lane, 24 at a time. Check: the dry run lists who.
- **Nobody is created and left untexted.** Before importing, the sweep asks how
  many machine drafts the Conversation AI's daily cap still allows after the
  reply reserve (`machineRoomToday`), and lowers the day's number to fit. A
  first text that is refused, fails, or is held with no draft is written down
  as `outreach_open_skipped`. The next sweep retries it before pulling anyone
  new, up to 3 times within 7 days (`retryFirstTexts`).
- **Personality (2026-10-05).** The bot gets the listing's town, the decade
  it was built, its beds and size, whether it's on a big lot, whether it has
  sat a while or had its price cut, and whether the agent has other listings
  out (`houseDetails`). It works ONE of these in so the agent can tell somebody
  looked. A light touch of humour about what we like is allowed, never at the
  house's expense. The examples show his range ("the uglier the better",
  original kitchens). Prices and days-on-market counts are never named.
- **Lost first texts.** A deploy restart drops first texts still queued in
  memory without recording a skip. The retry also picks up any contact the
  app created to text (`import` event with `openWith: "app"`) more than 2
  hours ago that has no draft of any kind.
- **Which first text went (2026-10-15).** `openerPlan(o)` in
  `conversation-prompt.js` makes every per-agent choice from `variant`: the
  lead example, the opening move, the way we say who we are and the one detail
  to notice. The prompt is built from it. The draft's `outbound` keeps
  `variant`, `move` (index into `OPENING_MOVES`), `who` (index into
  `WHO_WE_ARE`), `notice`, `turnkey` and `examplesHash` (which saved examples
  it was written from). The `outreach_sent` event adds `variant`,
  `openingMove`, `turnkey`, `chars` (the length that went) and `edited` (a
  person changed it). No switch. Check: an `outreach_sent` event's `data` on
  any agent texted after the deploy.
- **Agents nobody ever texted (2026-10-15, off by default).** New-agent
  supply fell from 125 a day to 2. `outreachAutopilot.neverTexted {enabled:
  false}`: inside the same daily room, after the retries, `retryFirstTexts`
  gives the first text to imported agents a pull saw in the last 3 days
  (`store.listNeverTextedOutreach`, both backends: status `imported`, a
  contact id, no `doc.ghl.lastMessageAt`). It skips anyone with
  `outreach_sent`, `outreach_enrolled`, an `outreach_open_skipped`,
  `agent_pulse_texted`, `hand_reply`, a text or call summary, a follow-up,
  check-in or address-chase text, an unsubscribe, the GHL trigger tag
  (`tag_added agent-outreach`), or any reply draft. It also skips anyone the
  app created to text, which the lost path covers. The hook is their current
  listing from the latest pull (`firstTextHook`). Each is claimed first with
  `outreach_open_queued` (one per contact, ever), so no second run starts
  another; one a deploy drops is retried by the lost path. The sweep's cursor
  `last` carries `retried`, `neverTexted` and `opened`. Check: `GET
  /api/outreach/autopilot` → `last.neverTexted` after the 10am run.
- **Listings that came off the market (2026-10-15, off by default).**
  `outreachAutopilot.expired {enabled: false, share: 25}`. Before the regular
  pull, each run reads ONE county (in turn, `outreachPages` cursor
  `expiredTurn`) for RentCast `status=Inactive` listings, which include the
  sold ones (`body.status: "Inactive"` on the pull; `rentcastPage` lets it
  override Active). The listings go into their own batch, "Autopilot ·
  Off-market · King, WA"; the county's own batch would collide on the listing
  key. `keepOffMarket` (routes/outreach.js) keeps only listings with a
  `removedDate` in the last 30 days that didn't sell
  (`offMarketListings`, outreach-score.js):
  - with an Apify token, Zillow's status decides for the freshest 40 (sold,
    pending or back for sale are dropped);
  - otherwise RentCast's history decides, which rarely shows a sale, so
    without a token a sold house can slip through.
  Coming off the market is the distress, so no distress rule applies after
  it. Each listing and hook carries `offMarket` and `removedDate`.
  `share` % of the run's RentCast requests and of the day's new agents go to
  it first (the import's `createLimit` for that batch); the regular pull gets
  the rest, inside the same monthly budget. A new agent's first text is the one
  any listing gets (the standard text, or "does it need much work?"), and
  never says it came off the market: since 2026-10-20 (Matt didn't like "saw
  your listing on … came off the market … is the seller still hoping to
  sell?"). An agent already in GHL is never told about it: since
  2026-10-19 (Matt didn't like "saw the listing on 126th come off the
  market") `freshListingFor` skips off-market listings, so the check-in is
  the ordinary one. The cursor's `last.offMarket` says what the pull found.
  Check: `GET /api/outreach/autopilot` → `last.offMarket`.
- **Samples.** "Write 3 sample first texts" under the examples box
  (`POST /api/outreach/opener/preview`) drafts texts for agents waiting in the
  autopilot batches. Nothing is imported, saved or sent.
- **Go-live config.** Set `firstTouch: "app"` and `followUpEnabled: false` (the
  GHL follow-up stands down). Turn on `outreach_open` in the agent playbook and
  put it on the auto-send list. Enable the `outreach_nudge` ladder for the
  14-day follow-up.

On Agent texts → Agent list the strip at the top says whether the sweep is on, when
it last ran, and offers "Preview today's sweep" (pull + pick, writes nothing
to GHL — a cold cache still spends RentCast requests) and "Run it now".
`GET /api/outreach/autopilot` returns the same; `POST /api/outreach/autopilot/run`
with `{ "dryRun": false }` runs it.

## Gatekeepers (estate attorneys, title, escrow)

Added 2026-10-26. This is a second supply line beside listing agents, using the same playbook: a public feed names the gatekeeper, one specific house opens the door, and the ask is the next house. It is sequenced on its own, apart from agents. The page is **Attorneys, title & escrow** (`?view=gatekeepers`), linked at the bottom of Automation → Agent texts; API `/api/gatekeepers` (`routes/gatekeepers.js`).

**Where they come from** (`gatekeeper-feed.js`):
- **Probate notices.** Every personal representative publishes a Notice to Creditors (RCW 11.40.020) naming their attorney. `shared/probate-notice.js` reads the statutory labels, in any newspaper layout. Each notice becomes an attorney (`gatekeepers`, key `wsba:<bar no>`) and an estate (`gatekeeper_hooks`, key `probate:<county>:<cause no>`).
  - The three weekly runs of one estate count once.
  - An estate with no attorney (pro se) is skipped: that's a seller, not a gatekeeper.
  - Only the counties in `outreachAutopilot.gatekeepers.counties` are kept (default King, Snohomish, Pierce).
  - Ways in:
    - paste them (`POST /notices`);
    - the statewide notice site's daily alert email (wapublicnotices.com Smart Search), read from Gmail **by its sender only** (`noticeEmailFrom`, empty = off). Each message is read once; ids are kept on job cursor `gatekeeperNoticeMail`.
- **The estate's house.** This is a best-effort match on the county owner of record. Snohomish only, through its Parcels ArcGIS `OWNERNAME` layer, residential use codes `11x`.
  - A name that fits more than one house is left unmatched.
  - King publishes no owner names in bulk, and Pierce isn't wired, so their estates come in with no house.
- **Our closings.** `POST /seed-closings` takes the title or escrow officer set on a deal or its PSA (never the Settings default) as a gatekeeper, with the closing as the hook. Title and escrow can also be added by hand.

**Rank** (`shared/gatekeeper.js` `rankGatekeepers`): estates in the last 90 days with a house ×30, estates in 90 days ×10, closings with us ×15, plus up to 10 for recency. The row opens on the newest estate that has a house.

**Import** (`POST /import`): dry unless `dryRun:false` **and** `OUTREACH_IMPORTS_ENABLED`.
- Tags `gatekeeper`, `gatekeeper-<kind>`, `gatekeeper-src-<source>`. Never the agent-outreach trigger tag.
- A contact already in GHL is tagged, with blanks filled only.
- The profile party is `gatekeeper`.
- `do_not_contact` is never imported.

**The sequence** (`gatekeeper-sweep.js`, rules in `shared/gatekeeper-sequence.js`). It's the `gatekeepers` tick job, weekdays from 9am Pacific, gated like the conversation audit (cursor `gatekeepers`, stale retry, 4 tries a day). It is off unless `outreachAutopilot.gatekeepers.enabled`.
- **Each run:**
  1. reads the notice email;
  2. imports the `dailyNew` best new gatekeepers we can reach;
  3. for every imported one, works out the step that's due.
- **Steps:**
  - **Email first**, about their estate (and its house) or our closing.
  - **Text** `textAfterDays` after the email actually *went* (the `gatekeeper_sent` event `sendReplyDraft` writes). The clock never starts from the draft.
  - **Check-in** every `checkInEveryDays` (30), and only when there's a new estate or closing since the last note. With no new reason it stays silent.
  - Each step is claimed first (`gatekeeper_queued`, keyed contact + step + hook), then written by the model from the facts alone (Matt's `voiceExamples` steer the voice).
- **Checks on every draft** (`draftFlags`): machine tells (no "reach out", no em dashes, no "!", no referral fee, no "public records"), carrier words, length, and whether it names their estate or closing. A flagged draft is written once more; if it still has flags it waits for Matt with them shown.
- **Sending.** Drafts wait in the outbox unless `autoSend` is on **and** `CARD_SENDS_ENABLED` is set **and** the draft carries no flags.
- **Replies.** The reply agent never answers a contact tagged `gatekeeper` / `gatekeeper-*` (`handsOffReason`). It won't classify one as an agent from their words or from our offer book, and no agent or buyer ladder starts a text to one. An inbound from one writes `gatekeeper_replied`, which ends their sequence. A call, Matt's own text, an email in Gmail or an opt-out also ends it.
- **Controls:** `GET /api/gatekeepers/sweep` shows the last run; `POST /api/gatekeepers/sweep/run {dryRun}` runs it now. The page's "Sequence" panel holds the switches and the "Dry run now" button.
- Gatekeeper drafts are left off Scheduled & sent (`EXCLUDED_KINDS`): they're their own line.

**Desk rows** (`shared/call-list.js`):
- `call_gatekeeper_replied` (score 97): they answered our note, within 14 days. The bot never answers one, so this row is the only thing that answers them.
- `call_gatekeeper` (65): our email went `callAfterDays` ago (2) with no answer. It stays up to 10 days after the email, then the check-in is the next touch.
- A connected call or your own text after the reason clears either row.

**The Line.** `shared/lead-source.js` `gatekeeper_brought`: an offer on a contact we'd sent a gatekeeper note to before it. Reports → Results → "How deals came to us" has a "Gatekeeper brought it" column, the pilot's scorecard.

**Not built:** a separate GHL Gatekeepers pipeline. The `gatekeeper-*` tags already segment them in GHL (a smart list); a pipeline waits until Matt creates one there.

**Rules:** no referral fees to attorneys or title (RPC 7.2, RESPA §8). Logs and results carry counts, never a decedent's, a personal representative's or an attorney's name.

## Dispositions (investor book)

**Where it is (2026-12-16).** The buyer list is More → **Buyers**
(`/?view=book`); what buyers are texted is Automation → **Buyer texts**
(`/?view=investors`). It was a separate app at `/dispo` until 2026-11-23; that
path and any GHL menu link to it open Buyers. (Its own domain: a second Netlify
site with `VITE_APP_MODE=dispo`, plus that origin in the broker's `APP_ORIGIN`.)

The acquisitions side (agents → offers → deals) finds properties; this is the
other half — who buys them. It mirrors your investor contacts out of GHL, searches
them by **buy box**, and hands a shortlist to a GHL workflow.

1. **Sync** pulls every contact carrying an investor tag (default `investor`,
   `investor-active`, `investor-stale`, `on-deal`; override in Automation →
   Buyer texts → Setup → "Buyer tags"). Read-only against GHL, safe to run any time; it prunes
   contacts that lost their tag. Re-run it after tagging new buyers, or tick
   Automation → Buyer texts → Setup → "Sync the investor list from GHL every night"
   (`dispoAutopilot.bookSync`, off by default, 4am Pacific, audit-style
   retries on the `investorBookSync` cursor; `GET /api/dispo/investors`
   returns its last run as `nightlySync`).
2. **Buy box** = the contact record's buy-box facts first, then the `buybox_*` /
   `rehab_appetite` GHL fields under them. The reply agent files what an
   investor texts as facts, and every fact learned or forgotten re-renders that
   investor's row at once (`ghl-broker/investor-row.js`), so search, the table
   and the AI ranking see it without a Sync. Rows keep GHL's fields in
   `doc.custom` and the record in `doc.record`; a re-render leaves `synced_at`
   alone, so "last synced" still means the last GHL read. A contact who isn't
   in the book (no buyer tag) is never added by a text. Edit a buy box inline on
   the Buyers page and only the fields you changed are written back to GHL —
   the sweep's other findings are never clobbered.
3. **Search** takes plain English ("cash buyers for a gut-job duplex in Tacoma
   under 400k"). The AI turns it into criteria — shown as removable chips so you
   can see and correct what it understood — then plain code drops the investors
   whose buy box contradicts it, and the AI ranks the rest with a reason each.
   A missing buy-box field never counts against an investor (nobody asked them
   yet ≠ they said no); tick **Only documented fits** to reverse that.
   Needs the Anthropic key in Settings → Connections. Without one the chips and
   filters still work — you just lose the plain-English box and the reasons.
4. **Find buyers** on a deal (Deals → open a deal) runs the same match from the
   deal's own numbers: area from the address, the price the *investor* would pay
   (contract + assignment fee), and rehab level from repairs ÷ ARV. Nobody is
   ticked when it opens, and a buyer who already got this house is marked.
   **Text N buyers** asks first: how many, whether the texts send themselves or
   wait as drafts (`dealTextMode`, read with `GET /api/dispo/waves/preview`),
   and how many would get the house a second time. **Add without texting** puts
   a buyer on the deal and sends nothing. **Already talking about this house**
   at the top asks the conversations instead of the buy boxes. A luxury lot's
   buyers are called: its Text button is off.
5. **Tag & blast** applies a per-blast tag (`<prefix>-<deal>`, prefix in
   Automation → Buyer texts → Setup) plus the `dispo-blast` trigger tag (`DISPO_TAG`). Build a GHL
   workflow on the trigger tag to send the deal. Live tagging requires
   `DISPO_BLASTS_ENABLED=true` on the broker; otherwise every blast is a
   dry-run preview.

### The blast text (2026-09-16)

One text per buyer, built from the deal — never a model call, because a blast
is one message to many people. It now carries what the deal actually knows:

    Hey Dmitriy, got 23706 138th Dr SE in Snohomish under contract — 3bd 2.5ba
    1,890 sqft, built 1978, moderate rehab. Buyer price 532k, ARV around 735k,
    rehab about 85k. Corner lot, tenant is out. Want the details?

Beds, baths, sqft and year come from the underwrite's own subject record —
the same `snapshot.comps.result.info` the dataroom and the agent offer page
read. They used to be looked for at `offer.subject`, where nothing writes
them, which is why every blast went out as a street, a rehab word and a price.
ARV and the rehab estimate come off the offer (the scope's line items when the
offer names no repair figure, so the text and the dataroom quote one number),
and the last line is the deal's **dataroom headline** — the operator's own
sentence, already written for buyers — trimmed out if it runs over 90
characters. Dollar signs and URLs are stripped whatever is typed: carrier
rules. Three phrasings still rotate per recipient.

**Only the deal's own words describe the house (2026-10-05).** The blast on
3511 NE 153rd St said "heavy rehab". Nobody had put that on the deal: the
template turned 200k of repairs on an 849k ARV into a word. Now:
- The only word a blast has for the work is the level Matt picked in the Rehab
  pane's Quick estimate (`snapshot.rehab.bucket`, Light / Medium / Heavy,
  `pickedRehabLevel`). With none picked, the text says nothing about the work,
  because "rehab about 200k" already says it. The "needs work" fallback is gone too.
- The Rehab pane went on 2026-12-16, so nobody can pick or see a level any more.
  Saving an older offer drops the one it carried (`savedRehab` in
  `offer-autosave.js`), so buyers don't hear a level nobody can change. One
  only stays on an offer nobody has saved since.
- The kind of house, septic and "incl. systems" stay. They are facts from the
  record.
- The bot's deal line carries the same words as `in our words: heavy rehab,
  "<headline>"` (`conversation-context.js`). FACTS tells it to describe a house
  only in the context's words or the buyer's own.
- The backstop is `houseWordsIn` (`shared/conversation-ai.js`), run in
  `evaluateReplyGates` on every buyer draft. A condition word ("heavy rehab",
  "gut job", "ugly", "cleanup", "turnkey", "needs work"…) that isn't in the
  deal's words or the buyer's own lines holds the draft. Our own earlier texts
  don't count, so an old blast is no licence. A machine-started text is
  redrafted once with the flag, then dropped. "Are you open to heavy rehab?"
  is about the buyer and passes.
- Matching buyers still reads repairs ÷ ARV (`rehabAppetiteFor`), because that
  is ranking, not wording.

**What a buyer may see is exactly the three figures the dataroom shows them:
the buyer price, the ARV and the rehab estimate.** The contract price and the
assignment fee are not in `dealFacts` and must never be — that is asserted in
`shared/blast-text.test.mjs`.

**A buyer who never wrote back gets Matt's plain wording (2026-11-09).** Deal
texts to strangers that said "under contract", "buy" or carried a link were
blocked (14 of 14 on 10/20), and the county opener ("saw in the county
records you've bought houses around...") was blocked on 150 of 150 numbers on
Bagley. Matt's own plain wording went through. Now:
- **The cold text.** A buyer with no reply on file (`coldBuyer` in
  `dispo-autopilot.js`: never written back, didn't ask for the deal, not a
  pre-sell) is texted `dispoAutopilot.coldDealText` instead of the three
  rotating versions: default "Hey {first}, I've got {what} at {place}.
  {numbers}. Any interest in it for your next project?". `{what}` is "a
  house", or "a lot" / "a mobile home in a park" when the kind says so. No
  link and no walkthrough question: the link goes when they answer. Edit it on
  Automation → Buyer texts ("To a buyer who has never written back"); empty is
  the built-in text. A saved text that says "under contract" is never used
  (`normalizeColdDealText`), and the editor refuses to save one. The draft
  carries `outbound.cold`, and `blast-refresh.js` writes it again in the cold
  words as it sends, priced off the deal then. An email to the same buyer is
  the normal deal text. A cold text is never folded into the combined
  two-deal text (that one says "under contract"): each deal goes on its own.
- **The county opener is gone.** A never-replied `dispo-source-county` buyer's
  text starts "Hey Dana, Matt here. I've got..." (`blastIntro`). The Facebook
  group lines are unchanged.
- **The send-time hold.** The buyer carrier check in `sendReplyDraft` (auto
  path) also holds, for a buyer who never wrote back, a deal text that opens on
  their own buying: "county records", "saw you bought / purchased / built /
  flipped", "saw your build / flip" (`coldBuyerFlags` in
  `shared/carrier-words.js`). It is not in the every-text rule list: a buyer
  who knows us can hear it. A read of the buyer that fails counts them as cold.
  So a saved deal text of Matt's that opens on their buying now waits for him
  on never-replied buyers.

### In their words — what each investor told us about how they buy (2026-11-02)

Matt, 2026-11-02: "all that information is kind of locked up in all the
investor conversations, both the text and the call transcripts." On that day
the book held 2,786 buyers. 619 had written back or talked on the phone, and
155 had a buy box on file.

**What a read is.** One per investor (`investor_reads`, shared/investor-read.js). It holds:
- **Their words.** The sentences where they said what, where and how they buy,
  word for word, each dated and marked text / email / call. Every quote is
  checked against the thread before it's kept (`verifyQuotes`). A quote that
  isn't in their own messages is dropped, and so is one found only in our texts.
  The date, channel and message id come from the message the quote was found
  in, never from the model.
- **The columns** read from those words (`READ_FIELDS`): areas they buy, areas they won't,
  kinds of house, strategy (flip / rental / BRRRR / new construction /
  ADU-DADU / land …), price band, rehab, how they pay, beds / baths / sq ft / lot
  minimums, must-haves, dealbreakers, how they run numbers, volume, buying now?,
  timing, who they are (investor / builder / wholesaler / lender …), company,
  how they want deals, how fast they close, worth knowing. A column is filled
  only where their words or their plain yes to our question support it. A
  house we pitched them never counts as an area.

**A read is evidence, not the buy box.** Deals still go out on the contact
record's facts, and a read changes nothing by itself. On the investor's row,
**Add to buy box** shows exactly what it will file, then files it on Matt's
press (`readFacts` → `POST /api/contacts/:id/facts`). It adds only list values
the record lacks, and never overwrites a scalar (price, rehab, lot) that is
already set. Those facts change which deals they're sent. "How they pay"
files as `buyer_funding` (the first way they named), and never over one
already on the record.

**How a buyer pays (2026-11-09).** It was unknown in 283 of 307 buyer
threads, and a buyer who took a contract was still lining up money three
days later.
- When a buyer texts or emails how they pay ("we use hard money", "all
  cash"), the reply files it as the `buyer_funding` fact (`fundingSaid` in
  shared/buybox.js): cash, hard money, private money, HELOC, conventional,
  DSCR or partners. Newest wins. A question ("would the seller take hard
  money?") or a no ("not a cash buyer") isn't filed, and neither is anything
  an agent says. App-only, no GHL field, no schema change.
- The Deals modal's Buyers tab shows it under each buyer who hasn't passed:
  "pays: hard money (said 10/30)" or "pays: unknown"
  (`GET /api/dispo/buyers/funding?ids=`, at most 60 record reads).
- The buyer who committed also shows "no proof of funds on file" until the
  checklist's *Proof of funds or lender approval* item is ticked.
- The assignment opens at the price the buyer agreed in the thread
  (`deal.investors[].agreedPrice`), the same price the draft-on-commit paper
  uses. What was typed into the last assignment still wins.

**An agent who buys (2026-11-09).** 70 agents told us they buy and none was
in the book; one who asked for our deals was told we had nothing, with three
deals live.
- Asking for our deals is buying: "do you have any (other / pending) deals",
  "anything you're looking to assign", "send me your deals", "add me to your
  (buyers) list" (`investor_buyer` in shared/partner-terms.js). The reply is
  held for Matt and the partner row goes up, as for any agent who says they
  buy.
- **Add to buyers** in the contact pane (a button when their held reply said
  they buy, and under ⋯ for any agent) is
  `POST /api/dispo/investors/:contactId/add-to-buyers {areas}`. It tags them
  `dispo-agent-buyer` (in the book's default tags, and added to saved
  Investor tags when those are set), files the areas they named as their buy
  box, and puts their row in the book now.
- They stay an agent: the record's party stays `agent` through deal texts,
  book syncs and buy-box edits, so check-ins, tiers and the bot keep treating
  them as one. When routing would read the tag as a buyer (a `dispo-*`
  pattern), they're tagged `agent` too.
- It stays a press (Matt, 10/09). Nothing adds anyone on its own. Pressing it
  twice writes nothing new.

**On the page (Dispositions).**
- **Column.** "In their words" shows the one-line summary, the number of
  quotes, and when they last said something. It sorts by the last time they said it.
- **Filter.** "In their words": told us how they buy, or nothing yet.
- **Search.** The search box looks through their words too (`readText` →
  `matchesText`), so "ADU" finds everyone who said ADU.
- **Expanded row.** The columns, every quote newest first with its channel
  and date, plus *Add to buy box* and *Read again* (one model call).
- **Export CSV.** `GET /api/dispo/reads/export.csv` gives one row per investor
  who told us anything, with every column and every quote in one cell.
  `?all=1` adds the rest of the book.

**Keeping it current.** Automation → Buyer texts → Setup → *Keep "In their words"
current every night at 5am* (`dispoAutopilot.reads {enabled:false, hour:5,
maxPerRun:150}`). It ships **off**.
- It runs an hour after the book sync, which is what tells it whose thread
  moved (`doc.lastMessageAt`).
- It re-reads each investor who has talked and whose thread moved past their
  read (`readIsStale`), most recent first, up to `maxPerRun`.
- Gating is investor-sync.js's: cursor `investorReads` written before the run,
  a stale run retried, 3 tries a night.
- A thread with nothing in their words is stored as an empty read with no model
  call, so it isn't asked about again until it moves.
- Model: `ENRICH_MODEL` (the enrichment sweep's), metered as `investor_read`.

**Routes.**
- `POST /reads/run {contactIds?, limit?, dryRun}`: dry by default; needs the AI key to read.
- `GET /reads/status`: settings, job, how many are due and why, last night's run.
- `POST /reads/import {reads:[{contactId, read}], by, dryRun}`: dry by default;
  only contacts in the book; at most 2,000 a call.

**The thread read** (`ghl-broker/investor-thread.js`) is the whole record, not the
prompt digest: every conversation, every page, every call transcript, and
their own words out of an email thread (`messageWords`). Every request retries
429 / 5xx / a dropped connection with backoff. A page or transcript that still
fails is counted in `stats.failures`, not read as an empty thread (the
2026-10-29 scan lost 1,524 of 2,058 threads to 429s and looked finished). GHL
answers 400 for some calls' transcripts (no recording). That is "no
transcript", not a failure.

**The backfill (2026-11-02).** It covered every thread from 2026-06-02 to
2026-11-02.
- 681 investors read (talking, replied or opted out), 0 failed.
- 475 calls, 353 of them transcribed.
- 453 had something in their own words; the other 228 had only our texts,
  reactions or untranscribed calls.
- It was read in-session in 11 batches with the same instructions and input
  format as `READ_SYSTEM` / `threadForModel`.
- Every quote went through `verifyQuotes`. The result loads with
  `POST /reads/import` (by `backfill:2026-11-02`) once this is deployed.
- Quotes under 8 characters ("yes", "Stop") aren't kept. A plain yes to our
  question can back a column with no quote shown.

### Soft commit — "I think I have a buyer for this one" (2026-09-16)

A fourth buyer standing on a deal. On screen the four read **Deciding**, **Says
yes, not signed** (this one), **Buying it** and **Passed**; stored they are still
`evaluating`, `soft_commit`, `committed` and `passed`. Picking Buying it asks
first and says what it will do: stop deal texts, move the deal to Buyer found,
draft the assignment when that setting is on (`deal-words.js commitWarning`).
Set it on the buyer in Deals → open the deal, and **outreach on that deal stops**:

- no new blast (the button, the blast on promote, and the second wave),
- no catch-up send, and the bot doesn't bring it up to a buyer who never had it.

Buyers already talking about it are still worked (2026-10-28, see "Stop
outreach on a deal" below): their `deal_followup`, the package they ask for,
and walkthrough reminders still go.

What it deliberately does **not** do: it is not `dealSpokenFor`. The deal is
still live and still priced, other buyers still see it and its numbers, and
the Conversation AI keeps working everyone on it — including the soft-commit
buyer, who is a maybe and exactly the person to keep talking to. Only
`committed` stands the bot down.

Nothing is stored. The pause is read off the buyers every time
(`dealOutreachPaused` in `shared/offer-status.js`), so putting them back to
Evaluating — or their passing — resumes outreach with no second switch to
remember. The Buyers tab says who says yes, that no new deal texts go out, and
how to start them again.

**The bot cannot set it.** Deciding a buyer is probably real is a judgement
about a person, not something a warm text should act on, so the conversation's
`setInvestorStatus` refuses `soft_commit`; it may still mark evaluating,
committed or passed.

### Stop outreach on a deal (2026-10-01)

Deals → open the deal → **Stop texts** (top right; **Resume texts** undoes it and
asks first, since it sends). Matt asked for it on
5232 S Yakima: "stop outreach on this one completely." It is the one stored
switch, `deal.outreachStopped {at, by}`. `dealOutreachPaused` returns
`{status: "stopped"}` for it before anything else, with no contactId.
**It holds back first texts only:**

- no blast, whether from the button, on promote, as a later wave or as the
  morning catch-up (the wave preview says "you stopped outreach");
- no `blast_open`, `blast_nudge` or `dataroom_nudge` to a buyer who never
  answered. The send-time guard in `sendReplyDraft` (auto path only)
  dismisses one with "you stopped outreach on … — not sent";
- the bot doesn't bring the deal up to a buyer who isn't already on it or
  blasted (`conversation-context.js`).

**Everything that answers or follows up a buyer already talking still goes**,
under the usual rules (auto-send intents, NEVER_AUTO, the reply gates). On
1146 N 77th (2026-10-27) Matt stopped the deal to catch a wrong price and
then sent the deal by hand. Every buyer who answered got nothing from the app:
13 replies were dismissed and the rest held. Matt: "The stop is really just
for initial outreach going out to these people." So a reply goes as on any
deal, a pass or thanks included, and so does the package link owed to a buyer
who answers a deal text (`blastLink: "on_reply"`). On 2026-10-28 Matt widened
this ("the outreach paused function should just be for initial outreach"):
the one `deal_followup` to a buyer who spoke up, the walkthrough reminder and
follow-up, the dataroom guard's package and the deal they ask us to email
them (`outbound.asked`) go too. The same holds for a soft commit.
`stoppedDealAction` in `reply-agent.js` is the split. The only thing that
stops the machine answering a buyer already on a deal is the deal going to
someone else (`spokenForSomeoneElse` in `shared/offer-status.js`).

Before 2026-10-27 a reply was held for you, and a pass or thanks was dropped.
Replies held then as "needs a person: you stopped outreach on …" stay on the
Desk. Nothing releases them.

Pressing Stop also pulls back what is already queued (`stopDealOutreach` in
`reply-agent.js`, `POST /api/offers/:id/deal/outreach {stopped}`). Buyer texts
whose outbound offerId (or, failing that, street) is this deal are handled
this way:
- queued deal texts (the kinds above) are dismissed;
- everything else, replies included, keeps its clock.

The listing agent's thread is not touched. The banner on the deal and the
"outreach stopped" chip on the Deals list say it's on.

**Resume** clears the switch and puts back what Stop pulled (2026-10-04).
On 9311 12th Pl SE, Matt stopped outreach right after making the deal and then
pressed Resume. All 25 first-wave texts stayed dismissed, and `deal.blasts`
still listed those buyers, so the next wave skipped them. Nobody heard about
the deal. Now (`resumeDealOutreach` in `routes/offers.js`, `resumeWave` in
`routes/dispo.js`, `resumePulledBack` in `dispo-autopilot.js`):
- **Which texts come back** (`pulledBackBlasts`): a buyer's `blast_open` for
  this deal comes back when their newest one carries Stop's "you stopped
  outreach on … — not sent" flag and none was ever sent. A text you dismissed
  yourself, or one queued again since, stays as it is.
- **Who gets them:** only buyers the wave rules still pick right now
  (`matchForDeal` without the already-sent exclusion). A buyer
  who is on the deal (passed included), unsubscribed, committed to another
  deal, or who refuses the kind is left out. The response counts them as
  `dropped`.
- **How they go:** they're queued the way a wave is (`queueBlastDrafts`). They
  go out staggered, with the same 10-minute head start as promote, priced as
  each sends, and held for anyone you stopped the bot on. Emails wait in the
  outbox as before.
- **No new send:** it's still the same send. It gets `resumedAt`. The morning
  catch-up looks at the deal again as soon as it's no longer stopped.
- **Stopped before wave 1 existed:** a deal with no wave and no blast tag
  (stopped before the blast on promote ran) gets its first wave on Resume
  (`autoBlastOnPromote`).
- **Not put back:**
  - Nudges. The nudge sweep drafts them again off the `blast_sent` once the
    deal text goes.
  - A reply the stop handed back to you. It stays with you.
- **Only after a real stop:** Resume does this only when the deal was actually
  stopped. A `{stopped: false}` call on a live deal sends nothing.

The pane says what came back: "Outreach is back on: N deal texts queued…, N
are waiting for your Send in the Companion window, N buyers left out…".

**Taking a deal back pulls its texts (2026-11-09).** One click on "Accepted,
track as deal" queues the house to every buyer in the area, and Remove deal
tracking (`DELETE /api/offers/:id/deal`) used to leave those texts queued: at
send time an offer with no deal read as "send it as written". Now the route
calls `stopDealOutreach` with `takenBack`, which dismisses the same texts Stop
does with "you took the deal back on <street> — not sent" (so Resume never
reads them as Stop's), and answers `pulled: { dismissed }`. The send-time
guard also dismisses a queued `blast_open` / `blast_nudge` /
`dataroom_nudge` whose offer no longer has a deal (not a pre-sell; a read that
fails leaves it).

**A deal Matt texts by hand counts as sent (2026-11-09).** After 10/21 about
1,140 buyers got deals through scripts on the hand-text route, which recorded
only `hand_reply`. The app's newest `blast_sent` was 10/20, so the morning
catch-up or a Resume would text the same buyers the same deal again.
- `sendHandReply` (`hand-reply.js`) with an `offerId` that is a live deal, to
  someone in the buyer book who isn't the deal's own agent, records
  `deal_hand_sent { offerId, messageId }`, once per buyer per deal. It is its
  own event type, so the pulse's after-deal group, the Slack waves post and the
  ghost penalty (all on `blast_sent`) are unchanged.
- Who already has a deal reads both (`DEAL_SENT_TYPES`, `sentTo` and
  `blastedTo` in `shared/buyer-score.js`): the picker, the morning catch-up and
  Resume skip them.
- **The backfill.** `POST /api/dispo/ledger/backfill { offerId, dryRun = true }`
  (`deal-ledger.js`) reads every thread with activity since the deal was made,
  and writes `deal_hand_sent` for each buyer we sent a text or email naming the
  deal's street. It skips the listing agent, the deal's parties, anyone outside
  the buyer book, buyers already on record and a text the carrier marked failed
  or undelivered. It is dry unless `dryRun: false`, answers with counts only,
  and `GET /api/dispo/ledger/backfill?offerId=` reads the job back. A passing
  mention of the street in our own text counts as sent.
- **Don't Resume 4334 130th Pl SE until its backfill has run with
  `dryRun: false`.** Its builders were texted by hand while it was stopped;
  without the ledger, Resume would text about 200 of them again.

### A buyer is followed up only after they speak (2026-10-05)

Buck, on 3511 NE 153rd St, never answered the deal. He still got the blast, a
walkthrough invite and, on 10/5, "Last check on this one… I'll leave it". 56
of those "last checks" were queued that morning, every one to a buyer with no
reply that week. Matt: nudge a buyer about a deal only when they showed some
interest, meaning they said something.

- **Retired:** the "Blasted, no reply" (`blast_nudge`, days 2/6) and "Opened the
  package, went quiet" (`dataroom_nudge`, days 1/4) ladders. Neither is offered
  in Settings, on the dial or by the sweep any more, and their saved ladders are
  dropped on the next save. Old rows still render and can be sent or dismissed
  by hand.
- **In their place is one follow-up, `deal_followup`** ("Spoke up on a deal,
  then went quiet").
  - **Trigger:** `investor_evaluating`, which is written when a reply about the
    deal is filed (`dealReplyFiling`: a question, interested, price, a call, a
    walkthrough, wanting it) or when you mark them evaluating.
  - **When:** `steps[0]` days (3) after their last word, once, ever, per house.
    The sweep keeps only the first day whatever is saved, so there is no ladder
    and no "last check".
  - **Skipped when:** they passed or committed on it, are soft-committed, the deal
    is over, or outreach on it is paused or stopped.
  - **Off by default** (new automation). Automation → Bot replies → Following up →
    Buyers, or the dial at Normal / Full.
- A buyer who never answered, or only opened the package, hears from us about
  **what fits them** (the pulse), not about that house again.
- **A link preview is not an open.** The page still renders for iMessage,
  Google Messages, WhatsApp, Slack and other bots, but `viewCount` and
  `dataroom_viewed` count people only. The access log records the bot visit as
  `preview` (`isLinkPreview`, `routes/dataroom.js`). On 3511, 19 of 48 "opens"
  came within two minutes of the text.
- The `blast_no_opens` row offered **Find more buyers**, not "Nudge them".

### A buyer hears from us at most once a week (2026-10-05)

Nothing counted texts to one buyer across deals, so Buck got two pulse checks,
the 3511 deal, a walkthrough invite and a "last check" in eleven days. Several
buyers got two different deal texts one to three days apart.
`dispoAutopilot.touchBudget` is **on** and only holds texts back. Rules are in
`shared/buyer-touch.js`, reads in `ghl-broker/buyer-touch.js`.

- **What counts:** sent investor drafts the machine started (`blast_open`,
  `deal_followup`, `buyer_pulse`, `showing_reminder`, `showing_followup`, the
  retired nudges) in the trailing 7 days.
  - Deals sent within 10 minutes of each other count as one.
  - Our answers to their texts and anything a person sends never count.
- **How many:**
  - 1 a week to a buyer who never wrote back (`quietPerWeek`);
  - 2 a week to one we're talking to (`talkingPerWeek`). Talking means a
    text, call, evaluating or commit in the last `talkingDays` (30).
- **A deal text over the limit:**
  - **When a wave is queued:** the buyer keeps their seat. Their text is
    scheduled for when their week opens, with the flag "waits for this buyer's
    weekly limit — goes Tue Oct 7…". The wave's result counts `waiting`.
  - **When it sends** (`sendReplyDraft`, auto path only; a person's Send
    overrides): the limit is checked again, and a text over it goes back to
    `scheduled` at the opening. This also catches texts queued before 10/5.
- **Two deals, one text:** when a deal text goes, up to `bundleMax` − 1 other
  scheduled deal texts to that buyer (other live deals, not stopped, not held
  for another buyer) go in the same text (`bundleMessage`):
  > Hey Buck, got two under contract right now. 3511 NE 153rd St in Lake Forest Park, 3bd 2ba: buyer price 421k, ARV around 849k, rehab about 200k. And 5232 S Yakima Ave in Tacoma, 3bd 1ba: buyer price 261k, ARV around 360k, rehab about 60k. Either one fit what you're buying? Happy to send photos and numbers.
  - The bundle has no link and no walkthrough question. When they answer, the
    link goes for the house they name (`linkOwed` reads `outbound.bundle`).
  - Each deal in it gets its own `blast_sent`, so waves, feedback and Flow see
    it as sent. The other texts become `superseded` with `combinedInto`, flagged
    "went out together with …".
  - The scheduler reads each text again before claiming it, so one taken into
    a bundle earlier in the tick never goes on its own.
- **The pulse and `deal_followup`** skip a buyer whose week is spent. The pulse
  seat goes to the next in line, and the follow-up waits for a later run.
- **Walkthrough reminders and follow-ups** count, but are never held: they go
  to a buyer who booked a time.
- **Emails** to buyers with no phone are not limited or combined. They wait in
  the outbox anyway.
- **A deal text that waits for days stays safe.** A queued text used to wait
  minutes; now it can wait days, so:
  - **Their texts:** a buyer's text about something else doesn't cancel it.
    Only an opt-out does.
  - **Other machine texts:** they never replace it.
  - **Your own text:** if you've texted them since it was queued, it goes back
    to you as a draft ("you've texted them yourself since…") instead of being
    binned.
  - **Walkthroughs:** a walkthrough reminder or follow-up isn't held up behind
    it (`SERVICE_KINDS` in `blockingDraft`).
  - **Combined texts:** each house in one is checked like its own text (a bot
    stop on that house, fell through, stopped, held for another buyer). Each is
    claimed (`sending`, `combinedInto`) before the send and released if the send
    fails or the house is left out.
  - **The scheduler** asks the store only for what's due, longest-due first
    (`listReplyDrafts({ dueBy })`), so deferred texts can't hide one due now.
- **The pulse slowdown** counts pulses that went (`pulse_texted`, written on
  send), not claims. Pulses sent before 10/5 have no such event, so nobody
  starts slowed.
- **`deal_followup`** goes once per house, ever: changing the day, or the
  house turning up by street instead of id, doesn't send a second.
- **Setting:** Automation → Buyer texts → Setup → Deal texts → "Limit
  how often a buyer is texted automatically".

### Market tags and buyer import (2026-09-13)

Buyers are tagged by where they have actually financed a property and how,
from borrower lists (the "enhanced borrower list builder" CSV export):

- `dispo-city-<city>` for every city they bought in, `dispo-region-<region>`
  (seattle, north-king, eastside, south-king, snohomish, pierce, kitsap-mason,
  thurston, other-wa — map in `shared/dispo-regions.js`), `dispo-oos-<st>` for
  out-of-state properties, and `dispo-type-<flip|new-construction|rental>`.
  Type: 10+ year maturity = rental; construction lender or ≥ $2.5M = new
  construction; everything else = flip.
- `city-`/`region-` sit inside the tag on purpose: a bare `dispo-<city>` is read
  as a *blast* tag by the buyer-feedback package (`blastTagsFor`).
- Each financed property is a `property_financed` event on the contact record;
  the Buyers table reads Market / Does / Last flip / Largest loan from those
  and the tags, with region → city and type filters and sortable columns.

**Retag an existing list** (tags only, never creates):
`node --env-file=.env scripts/retag-dispo-markets.mjs <csv>... [--tag disposition-seatac,dispositions-vashon] [--live] [--limit N] [--record https://offers.shepflips.com]`
— dry run by default, report CSV in `ghl-broker/tmp/`. `--record` posts the
purchases to `POST /api/dispo/purchases` (the script has no database).

**Import a new list**: Dispositions → **Import buyers**. Upload the CSV,
preview (no GHL calls), tick who to bring in, Dry run, then Import. Matches get
tags added and blanks filled; new people are created with `investor`, the
market/type tags and a `dispo-import-<batch>` tag. Live writes need
`DISPO_IMPORTS_ENABLED=true` on the broker. Run **Sync** afterwards (the page
does it when a live import finishes).

### Dispositions autopilot

Automation → Buyer texts → Setup → "Deal texts".

**Blasts from the app.** With "How a blast goes out" = *from the app* (the
default), Tag & blast on a deal ("Find buyers" → tick → Blast, with "Send
from the app" on) no longer applies the trigger tag. Each buyer gets one
outbound draft (`blast_open`, investor party) — the deal in one text:
street, size, the work, the buyer price in k, no dollar signs, no links,
three phrasings rotated. The drafts are **scheduled**, `spreadSec` apart
from the next open minute inside the auto-send hours, and the 30-second
scheduler sends them; Hold works on each. They schedule only when
`CARD_SENDS_ENABLED`, `DISPO_BLASTS_ENABLED`, and "sent them a deal"
(`blast_open`) is ticked on the investor auto-send list — otherwise they sit
in the outbox as drafts, with the reason on the row. Every send writes
`blast_sent` (with the offer id) and the buyer's `lastBlastAt`, so the
feedback package and the second wave need no scan. The deal's own blast tag
is still applied for GHL filtering; `deal.blasts` records each wave.
`POST /api/dispo/blast` with `sendWith: "app"` and `offerId`.

**Blast on promote — everyone who buys there, at once (2026-10-21).** There
are no waves. Matt: VIPs were getting bad deals first, the buyers who buy on
that street waited days or never heard, and the cap of 25 left fitting buyers
out. Now, ten minutes after promote, the deal goes to every buyer who fits its
area (`pickDealBuyers` in `shared/buyer-score.js`), best fit first, one text
every `spreadSec`, inside machine hours. A long list rolls into the next
morning on its own. A buyer fits (`rankParts.areaFit`) when they:
- bought in the deal's city (`bought_city`): a `dispo-city-*` tag, or a
  `property_financed` event in that city (`flips.cities`);
- told us its city or ZIP in their buy box (`said_city`, `said_zip`);
- told us a part of Seattle that holds it, like "North Seattle" or "Ballard"
  (`said_neighborhood`: the city plus that part's ZIPs);
- told us a region that holds it, like "South King" (`said_region`).

**Their own words come first (2026-11-09).** 26 deals since 10/21 went to
buyers whose own buy box ruled them out: a Seattle city tag sent a Green Lake
deal to a box saying "West Seattle", and "no rehabs" or "not buying right
now" kept nobody off. One reader, `areaVerdict` in shared/dispo-regions.js,
reads the areas the way they wrote them, for the deal sends and for Find
buyers alike:
- It splits on commas, `/`, `&`, "and" and "or"; drops "area", "greater",
  "metro", "county"; tries regions before cities ("Snohomish County" is the
  region, not the town); and reads "North Tacoma" as Tacoma.
- "not X", "anything but X" and "avoid X" rule X out.
- A phrase it can't place, or a loose one ("Tacoma area") that misses,
  abstains: it never rules a deal out. So does a region ("Pierce County")
  against a town the region map doesn't list (Parkland): the map lists a
  county's cities, not every town in it.
- When every area they named resolves and none holds the deal, a city tag
  doesn't send it (`areaFit` null).
- Their dealbreakers also read "no rehabs / no flips / no fix-ups" (refuses
  a house to fix), "ground-up / new construction / infill / land only"
  (refuses anything but land), and "not buying / on hold / paused / not in
  the market" (refuses every deal) (`ownWords` in shared/buybox.js). "No
  rehabs over 100k" is a limit, not a no. A deal we can't tell is a fixer
  abstains, and so does a full gut: it's the house read as a builder's, and
  "land and teardowns, no rehabs" doesn't keep a builder off it.
- (2026-11-23) A builder the book knows only as one who builds (every type
  held for them is new construction: a `dispo-type-new-construction` tag, a
  `builder` tag, found off permits) and whose buy box names no rehab
  appetite isn't sent a house to fix ("they build: lots and teardowns only").
  Lots, land and a full gut still go to them. "Hold off" and "maxed out" in
  their saved words read as not buying, like "on hold". Holding on the investor read's "buying now?" column is a
  separate call for Matt and isn't built.

**Who was left off, and why.** `GET /waves/preview` returns `leftOff`: each
buyer who buys there (they bought in its city or named its area) and won't
get the text, with the one reason: their own words, their areas elsewhere,
a STOP, no phone, committed to another deal, their price band. Find buyers
shows the list under its results, so a buy box that's out of date can be
fixed before the deal goes. Someone who already had the deal isn't listed.

A `dispo-region-*` tag with nothing else no longer sends. It is a loan
somewhere in a region of up to 28 cities, so it ranks the buyer but doesn't
send them the deal.
- **No tiers, no cap, no score floor.** VIPs are buyers like the rest. Tier,
  price, recency and engagement only set the order.
- **Still left off:** a buyer whose own buy box rules the deal out (their
  price band, with 10% either side, or a kind of house, rehab level or lot
  they said no to), their dealbreakers (the street, islands, off-market only,
  and since 2026-11-09 their own words above), a place they said no to, a
  refused kind, STOP / DND, committed to another live deal.
- **Bot-off tags hold a deal text.** A buyer carrying one of the routing
  `botOffTags` ("stop bot", "bot-off") gets their deal text as a draft that
  waits for your Send, the same as Stop on the Bot menu. It's checked when the
  text is queued (`queueBlastDrafts`) and again right before it sends
  (`sendReplyDraft`), so a tag added in between still holds it. Before
  2026-10-21 the tags held only the bot's replies. A mobile home or land deal still goes by who buys that
  kind (see "House type and mobile home buyers" below).
- **The morning catch-up.** The daily dispo sweep (`DISPO_SWEEP_UTC_HOUR`,
  default 17, `job_cursors` row `dispo`) looks at every deal under contract
  that the app has sent at least once, with nobody committed or soft-committed
  and outreach not stopped (`catchUpDue`). It sends to anyone who fits now and
  hasn't had it: a new import, a buy box they just told us. A deal nobody new
  fits sends nothing. Each send is a `deal.blasts[]` entry, with `wave` as its
  running number, so `blastedTo` never sends anyone the same deal twice.
- **The weekly limit.** A deal text no longer waits for the buyer's week
  (`touchBudget.holdDealTexts`, off; Automation → Buyer texts → Setup). It still counts
  as their machine text that week, so a check-in after it waits.
- **Gone:** `autoBlastCount`, `minMatchScore`, `secondWaveHours`,
  `secondWaveCount`, `secondWaveMinScore`, `maxWaves`. Saved values are
  dropped on the next save. `autoBlastOnPromote` still turns all of it on, and
  ships off.
- **The heads-up (2026-11-09).** Matt stopped four of four promote blasts by
  hand, two on wrong data. Right after the promote queues, one line goes to
  the #dispositions stream (`promoteHeadsUp` / `postDispoLine` in
  `ghl-broker/slack-notify.js`): "2 texts start at 1:23pm to buyers who buy in
  Kent at $442,346 (contract $412,345.67 + default $30,000 fee; the contract
  price has cents; kind of house not set). Stop on the deal to hold them." It
  flags a fee filled from Settings (`deal.assignmentFeeSource: "setting"`), a
  contract price with cents and a deal with no kind of house. With sends off it
  says how many wait in the outbox and why. No delay is added. Claimed on its
  own cursor (`slackHeadsUp`) before the post; off unless Slack and the
  dispositions stream are on.
- **A change of kind re-picks (2026-11-09).** Setting the kind of house on a
  deal (`PATCH /api/offers/:id/asset`) whose first texts are still queued
  re-runs `matchForDeal`: a queued first text to a buyer who doesn't fit the
  new kind is dismissed ("the kind of house changed to land and they don't buy
  it — not sent"), one who still fits is stamped with it, and while none of the
  deal's texts has gone (`blast_sent`), new fits are queued on the schedule the
  promote set. A buyer an earlier re-pick pulled back who fits again (a kind
  set by mistake and set back) is queued again with them. The answer carries
  `repick: { dismissed, queued, drafted }`, the Property type box says what it
  did, and #dispositions gets a line whenever it pulled back or added anyone.
  Each deal text carries the kind it was picked for (`outbound.assetType`), and
  `sendReplyDraft` holds one whose deal's kind has changed since (an unset kind
  counts as single family), in case the re-pick missed it. A text to a buyer
  who asked for the deal, or wrote in, goes whatever the kind.

**Dataroom link on its own.** `suggest_dataroom_invite` stays ask-only. A
separate `send_dataroom_invite` action — which no rule can carry — is
injected by the broker's guard when an investor already evaluating a live
deal (or being linked to it by the same reply) asks for details on it and
their stated buy box fits ≥70%, and the deal has a room. Anything short of
that becomes the usual suggestion with the reason on it. Off by default.

**Assignment on commit.** Marking a buyer committed drafts the assignment
PDF from the deal, the buyer and the company settings (`offer.assignment`),
for review. Off by default. The price on it is the one the buyer agreed in
the thread when there is one; the Assignment modal opens at that price too
(2026-11-09).

### A deal's money fields read the way they're typed (2026-11-09)

A fee typed as "15k" saved as nothing, so buyer pages and deal texts priced
the house at the contract with no fee, and "740k" cleared the price.
`parseMoney` (`shared/money.js`) reads "15k", "$450K", "4.18M", commas and
cents; empty or unreadable is `null`, never a guess. `PATCH
/api/offers/:id/deal`:
- answers 400 on a contract price or fee it can't read, and changes nothing;
- won't clear a stored price or fee from an emptied box, or a 0, unless
  `clear: true` (the Deals modal asks first);
- answers 409 with `confirm: true` on a contract price under $10,000 or more
  than 30% off our number until the request says `confirm: true` (the modal
  asks "save it anyway?"); the same figure sent back asks nothing;
- stamps `deal.assignmentFeeSource`: "setting" when promote filled the default
  fee, "you" when a person typed one. The modal says when the fee is still the
  default.

**Counters keep their newest number.** An agent who came down from 480 to 430
while the offer already read "countered" kept 480 on file: the Desk showed the
old gap and the hold clock (`callsInstead`, `shared/counter-hold.js`) never
stood down for a call. The conversation's `setOfferStatus` now re-records a
countered offer when the number differs (the `offer_countered` dedupe key is
unchanged, so the ledger keeps its one row). The status menu's "Countered"
asks "Their number?" (optional, read by `parseMoney`); the key
`countered:430000` goes to `PATCH /:id/status` as `amount`, which refuses a
number it can't read. A hand-marked counter now has a number, a call row and a
hold clock.

### Deal parties and the closing checklist (2026-09-29)

A deal opens over the list (`DealModal.jsx`). On top: what to do next, the
inspection box when a date is near or past, and the stage pills with the day it
got to each. Then two tabs (2026-12-16; there were three, saying the stage in
three places):

- **Buyers** (`DealBuyers.jsx`): Find buyers, the buyer page, who is on it with
  passed buyers folded under them, what they said, the walkthrough, getting in;
- **Closing**: price and dates, the to-do list, people, documents, notes,
  property type.

The open tab is kept in `?tab=` (`buyers` | `closing`). Old links with
`overview` or `paper` open Closing. Closing the window clears the link.

**Parties** (`shared/deal-parties.js`, stored at `offer.deal.parties`) covers five roles: title / escrow, seller's agent, buyer's agent, lender and assignee.
- Each role is picked from GHL (the `ContactSearch` typeahead) or typed in.
- Only what you set is stored. The rest is filled in when the deal is read, and says where it came from:
  - the seller's agent is the offer's contact;
  - the assignee is the committed buyer;
  - title comes from the offer's PSA fields, or from the PSA defaults in Settings.
- The lender is never pre-filled. Settings' PSA lender is ours, and on an assignment the assignee's lender is the one that matters.
- To edit a party, `PATCH /:id/deal { parties: { role: {...} | null } }`. Only the roles you name change, and `null` goes back to the default.
- `AssignmentModal` takes the assignee from `parties.assignee` first.

**The checklist** (`shared/deal-checklist.js`, stored at `offer.deal.checklist.items`) is a soft stage gate.
- Every item has:
  - a gate (`under_contract` / `buyer_found` / `assigned`);
  - an owner (`us` or one of the party roles);
  - a due date. The date comes from a rule relative to the contract date, the inspection date, the closing date, or the day the deal reached that stage. A typed date overrides the rule.
- **The template.** `CHECKLIST_TEMPLATE` is the standard WA assignment list. Promote writes a copy onto the deal. A deal promoted before this change reads the template until its first edit.
- **Editing.** `POST /:id/deal/checklist` changes one item per call. It can tick, re-date, reassign, rename, add a note, `remove`, or `add: { gate, label, owner, due }`.
- **Automatic ticks:**
  - uploading a *Purchase & sale* or *Assignment* document ticks the matching item;
  - marking a buyer's RSVP *attended* ticks the walkthrough item.
- **Moving the deal on.** Only Assigned asks, when the assignment isn't ticked as signed. It never blocks.
- **On screen** it is one list, what's open now first by date, with Later and Done folded. It says "buyer" where the template says Assignee and "signed contract" for PSA (`plainItem`); the template and stored lists are unchanged.

**Today** adds one `closing_task_due` row per live deal, for the most urgent open item, once that item is overdue or due within 2 days.
- Its ops are **Done** (`tick_task`) and **Open the deal**.
- The kind is deliberately not named `deal_*`. `rowTargets` routes any `deal*` kind to the investor pane, and this row belongs in the listing agent's thread.

**The next step (2026-12-16).** Each live deal says one thing to do, on its row and at the top of the deal (`shared/needs-where.js dealNextStep`). The first of these that is true:

1. a buyer's reply is held for you;
2. the agent is on Needs Matt;
3. the inspection ends in 3 days or less, or ended and nobody said what happened;
4. the closing date has passed;
5. there is no closing date (a short sale's waits on the lienholder);
6. nobody is on it: find buyers;
7. the assignment isn't signed (Buyer found), or what the buyer paid isn't recorded (Assigned);
8. the to-do list's next item;
9. otherwise who it is waiting on.

The first five wait on you: they sort first and count on the header (`dealsWaiting`). Today still reads the checklist's `urgent` item.

**PSA signed starts ticked (2026-12-10).** Marking a deal under contract is the signing, so promote writes the checklist with *Purchase & sale signed by both sides* done (`doneAt` = the promote). Left open it was due the day of promote and read "overdue" on every deal from the next day (audit UX10-F6: 11 and 31 days overdue on the two live deals). Untick it on the deal if the paper isn't signed yet. Deals promoted before this keep their open item: tick it once. Trimming the list is Matt's call.

#### The inspection decision gets its own row (2026-11-09)

An inspection period lapsed with no notice. The deal's one checklist row was an overdue "PSA signed", so the inspection never showed.

- `inspection_deadline` (`shared/deal-checklist.js` `inspectionDecision`, built in `shared/pipeline.js`) fires on every live deal whose inspection item is open, dated, and 3 days or fewer away (`INSPECTION_WARN_DAYS`). It stays 2 days after the date (`INSPECTION_LAPSED_DAYS`), worded as ended.
- **Past that, under contract (2026-12-05 audit, F1).** A $4M land deal sat 16 days past its date with the item open and no row. A deal still under contract now keeps the row (`lapsed`) until the inspection item is ticked or the deal moves on (Buyer found, Assigned, Closed, Fell through). Its detail asks "inspection date passed N days ago: extension on paper, or fell through?". Its title stays the one it had the day after the date, so a ping already claimed for it isn't sent again.
- It fires beside the `closing_task_due` row, whatever else is overdue. When the inspection is itself the most urgent item, only this row shows.
- Title: "Extend, re-trade or cancel 12 Elm St by Nov 12". Detail: when it ends, and whether a buyer is committed.
- Severity is `now` from 1 day out, `soon` at 2 to 3 days. Ops: **Done** (`tick_task`, ticks the inspection item) and **Open the deal**.
- It sits on the Desk under Needs you, folds with the deal's other rows, and pings like a checklist row when GHL pings are on. It does not go to the Needs Matt stage. Whether it should is Matt's call (open question 22 in the 2026-11-09 audit plan).

**No closing date (2026-12-05 audit, F1).** `closing_soon` needs a closing date, so a live deal with none had no row. `closing_date_missing` ("12 Elm St has no closing date", severity `soon`, op **Open the deal**) fires on every live deal without one, except a short sale (`datesFrom.inspection` is `psa_short_sale`: its closing waits on the lienholder). It is a row in the pipeline's actions only: it isn't one of `URGENT_KINDS` (`shared/desk.js`), so it never reaches Today and never pings. The Deals list says "Closing not set" in amber, and "Set the closing date" is the deal's next step.

#### Deal dates come from the paper, in Pacific days (2026-11-09)

Promote (`promoteToDeal`, `ghl-broker/routes/offers.js`) used to read only the generic contract, fall back to 10 days, and count from the server's UTC day, so a promote after about 5pm Pacific ended the inspection a day late.

- `promoteDates` (`shared/deal-checklist.js`) takes each date from the first of: what you typed, the PSA we generated (`psa.fields`), the generic contract (`contract.fields`), the letter's stamped terms (`offer.terms`: its inspection days and closing days), our write-up terms (`writtenTerms`). The inspection falls back to 10 days. A letter or write-up window ("10 to 14 day inspection") ends on its shortest day, so the deadline row never comes after a shorter period on the signed paper has run out. Day counts start from today in Pacific time (`pacificYmd`, `addDays`, now exported).
- A short sale's PSA leaves the inspection date blank: its feasibility starts at the lienholder's approval.
- The deal stores `earnestMoney`, `earnestDue` (`acceptance` | `feasibility`) and `datesFrom` (`{ inspection, closing, earnest }`). The Closing tab says where each date came from and asks you to check them against the signed paper. A date you change there by hand reads as yours from then on.
- With earnest due after feasibility, the checklist's earnest item is chased 3 days after the inspection ends (`checklistForTerms`), not 3 days after the contract.
- The PSA (`PsaModal.jsx`, `POST /:id/psa`) starts from the letter's earnest money and inspection days, then the write-up terms (`psaTermsPrefill`, `shared/wa-psa-template.js`). § 4 and the summary row now print `{{earnest_due}}`, one of two fixed wordings (`PSA_EARNEST_DUE`): three business days after mutual acceptance, or after the Feasibility Period expires. A PSA saved before this keeps "after mutual acceptance" when regenerated.
- Buyer found items (the assignment, the deposit) are dated from the last time the deal reached Buyer found, so a second buyer is chased from the day they committed.

#### A buyer who backs out reopens selling (2026-11-09)

Nothing moved a deal back when its committed buyer walked. It stayed Buyer found, other buyers heard it was spoken for, and the morning catch-up never ran.

- When the last committed buyer on a Buyer found deal is set to passed, evaluating or soft commit, or is taken off the deal, the deal goes back to Under contract (`reopenAfterBackOut`, `shared/offer-status.js`).
- The stage history entry carries `reason: "buyer_backed_out"` and the buyer's contact id. The buyer's record gets an `investor_backed_out` event.
- All three paths do it: the Deals modal's status menu (`PATCH /:id/deal/investors/:contactId`), unlinking (`DELETE`), and the bot (`setInvestorStatus`), which can set passed or evaluating but never soft commit.
- Another committed buyer on the deal keeps it Buyer found. A deal moved to Buyer found by hand with nobody committed is left alone.

#### What a closed deal records (2026-11-09)

None of the committed buyers had a price on file, and the fee lesson compared the setting with itself.

- **The outcome.** Moving a deal to Assigned or Closed in the Deals modal asks who bought it, what they paid in all, our fee (blank: the difference) and the date. `PATCH /:id/deal { outcome: { buyerContactId, buyerName, price, fee, closedAt } }` stores it on the offer as `deal.outcome` (no schema change). `outcome: null` takes it off. A price under 10,000 is refused as a typo. Nothing is guessed: a stage change with no outcome returns `askOutcome: true`, and a row's Mark closed says to record it. The stage event carries `price` and `fee`.
- **Closing asks again (2026-12-16, DEAL-14).** A sale recorded at Assigned kept that day as its close date. Moving to Closed now opens the form with what's recorded and today's date; **Skip for now** moves the deal and leaves the sale alone, and the deal then reads "assigned Nov 5, closed Dec 10". Reports counts a fee in the month of the sale's date, so the form says when saving moves it to another month (`feeMonthMove`).
- **Where the form starts (2026-12-05 audit, F7).** From the committed buyer and their agreed price (`outcomeDraft`, `deal-words.js`). With no agreed price (none of 323 buyer rows had one), from the assignment's total (`offer.assignment.fields.totalPrice`, on all 7 closed deals), with our fee as that total less the contract, and a line saying to check both against the signed paper. Not when the total is only the contract plus the Settings default fee (`assignmentFeeSource: "setting"`): that is the setting again, and the form stays blank. The same applies to **Edit** on a sale recorded with no price, and to a deal with nothing recorded. Nothing saves until a person presses Save.
- **A missing sale price shows (2026-12-10 audit, CG-3).** An Assigned or Closed deal whose outcome has no price, or no outcome at all, reads **Add what the buyer paid** on the Closed list and in the deal, and it opens this form. At the audit 7 deals were closed, 3 had an outcome and none had a price. Nothing is written for you: the price stays empty until you save it.
- **Pass codes.** `PATCH /:id/deal/feedback { contactId, code, to }` moves a buyer's reason to another code and keeps their words (`correctedFrom` says what it was). `{ contactId, code, remove: true }` takes it off. The buyer's own `reason` follows. The Buyers tab has **Fix a reason**.
- **What buyers said it's worth.** `PATCH /:id/deal { buyerRead: { arv, rehab, price, note } }`, typed in on the Buyers tab (**Add a buyer's number**). Money reads as people type it ("95k", "$480,000"). The scorecard shows it beside our ARV and rehab (`buyerRead.ourArvOverPct`, `ourRehabUnderPct`).
- **The scorecard** (`dealScorecard`, `shared/post-mortem.js`). `askedPrice` is contract plus the deal's fee. For a deal that sold (Buyer found, Assigned, Closed), `buyerPrice` is what the buyer paid, from `realizedSale`: the outcome, then an assignment a person generated, then the committed buyer's agreed price, then a fee a person typed (`assignmentFeeSource: "you"`, stamped by the deal-texts work). The machine's own assignment draft at commit, and a fee with no source, are not prices: `buyerPrice` is null and the deal drops out of **What buyers paid** and the 70% lesson until somebody records one. A deal that died is still scored on what buyers were asked.
- **`fee_reality`** uses `realizedFee` from sold deals only.
- **Engine mode (audit 2026-12-10, ARC-02 / L9).** With `autoUnderwriteMode: "engine"` the machine prices with `pricingV2` (`maoPct`, `targetFee`, `minFee`), not `maoPctOfArv` / `wholesaleFee`. `lessons()` then keeps what buyers paid and the engine's % apart. The `ceiling_rule` title and rule give the engine's own % as the line to compute ("Contract price + fee must sit at or under the engine's 70% of ARV minus repairs"; "Before any counter, compute 70% × ARV − repairs, the engine's walk-away line."). Every evidence line still says the % that deal's ceiling was measured at ("against a 75% ceiling of …"; 75 on most). A median of those old ceilings (72.5 on 12-10) is no setting, so it is never the line. The digest's buyer sentence comes from the data: "Buyers paid about 74.8% of ARV all-in on the deals that sold.", then "The engine walks away at 70% of ARV less rehab and the fee." It sets the deals that fell through beside it ("; the deals that fell through asked 79% all-in") only when the `allInPctOfArv` metric `separates`. On 12-10 it does not: they asked 73.15% all-in, under the 74.8% the sold deals paid, and the comparison would read as "asking more sells" (the 2026-12-05 guard). It no longer says "Buyers pay at most about 70%": every sold deal on 12-10 paid more than 70% all-in. In the calculator's mode the rule and digest read as before. Every settings recommendation carries `affects` and `affectsNote`. `mao_pct`, `fee_reality` and `underwrite_mode` are `"hand"` in engine mode ("Hand pricing only": the engine doesn't read those dials, and Apply's confirm says so). The buyer-view checks and the calibration are `"all"`: they set the ARV and rehab before the engine prices. `engineLine` sets what buyers paid all-in on the deals that sold, and their fees, beside the engine's % and fees. Results shows it only while automatic pricing is on (`autoPricing.enabled`); off, the lessons talk about your own prices and leave the engine out. The digest is the exception: the bot reads it once it's saved, so its words never follow this switch. `current.engine` is `{ maoPct, targetFee, minFee }`. A read only: nothing in Lessons changes `pricingV2`. Which dial is canonical for machine pricing is Matt's call. Saving the digest is still Matt's press.

#### The Deals page shows how each dispo is going (2026-11-23)

From the 2026-11-23 audit (D3, D4, D5, D6, D8, D11, D12, nav-5). Display only: nothing here sends.

- **The page (2026-12-16).** Agent and luxury deals are one list, with an Agent / Luxury switch when a tab holds both. Three tabs: **Active** (next step, stage, buyers, price, dates), **Closed** (buyer, what they paid, our fee, the day), **Fell through** (why, and **Why it died**, the write-up). Only a luxury lot, or a property that isn't a house, carries a tag. The header's Deals count opens Active on just the ones waiting on you.
- **List.** The Buyers cell (`DispoCell`, `shared/deal-pulse.js dispoPulse`) reads: on it, passed, coming to see it, best number, "last move Nd ago" (amber after 3 days with no committed buyer), and "Texts stopped". How many got it is on hover. **Sent** is `deal.sends`, which `GET /api/offers/deals` adds from one grouped read (`store.dealSendCounts`, both backends): distinct buyers with `blast_sent` or `deal_hand_sent` on the offer. It never reads `deal.blasts[].count`, because that is what a blast queued, including one Matt stopped. **Best number**, most trusted first: the committed buyer's agreed price, then the highest agreed price from a buyer still in it, then `buyerRead.price`, then the highest price named in the cached `feedbackPackage`, with its age. The list never rebuilds the package. One "contract → buyer · fee" cell (`moneyLine`) replaces the three money columns. It is amber over `deal.ceilingAtPromote.noFee`.
- **Inspection call.** `inspectionCall` uses `inspectionDecision`'s window (3 days before to 2 after, and on past that while the deal is under contract and the item open, 2026-12-05), so it matches the pipeline row and Slack. It puts a box at the top of the deal: the date, whether a buyer has said yes, who is on it, pass reasons (one per buyer per code), and the price range buyers named. Its three answers are buttons: **We got an extension** (type the new date there), **Going ahead** (ticks the inspection item), **It fell through** (opens the reason form). **What buyers said** opens the feedback page.
- **Promote.** Promoting from Offers opens the new deal (`DealsView focus`, `?deal_id=&confirm=1` on the standalone page) on Closing, under a **Check these before buyers are texted** card. The fee and dates that are guesses are amber. The card says what the buyer texts are really doing, read off the open drafts every 3 seconds for up to 90 (`promoteTexts`): how many go out and from when, how many wait for your Send, or that none will. **Hold the texts** is Stop texts. What wasn't checked before signing is a list to open. Property type and getting in are asked there only when nobody has said.
- **Buyers tab.** It makes one read of the buyer page when the tab opens, for who opened their link (`buyerFacts`). A deal opens on Buyers while under contract and on Closing once a buyer is found. A `?tab=` link still wins.
- **A buyer's held reply (2026-12-05 audit, UX-2).** Needs Matt leaves buyers' drafts out on purpose (`shared/needs-matt.js`), and a buyer's held price pushback on the only live house deal showed nowhere. The Deals page now makes one read of the buyers' open drafts on their own (`GET /automations/conversation?party=investor&answers=1`, `needs-view.js HELD_BUYER_READ`; `store.listReplyDrafts` `party` and `answersOnly` on both backends, 200 a status). The outbox's location-wide list stops at the newest 50 a status, and agents' drafts fill it in about a day and a half, so a held buyer reply read from it fell out while still held (`ghl-broker/held-buyer-replies.test.mjs`). It puts each held buyer reply (`party` investor, `status` draft, no `outbound`) on the live deals that buyer is on, the one whose house the draft names when it names one (`needs-view.js heldBuyerDrafts`). A draft the machine started is not a reply: a blast it couldn't schedule (blasts or sends off, an emailed deal, a pre-sell, a hold) or a delivery retry waits as a buyer `draft` too, and never marks the deal. The row gets a "Buyer replied: held" pill in `NeedsPill`'s look (`HeldBuyerPill`, `ui.jsx`). The deal opens on Buyers, where the buyer has the same pill, what they wrote, why it's held, and the draft's own reply box (`DraftComposer`): nothing goes until Send, and Send is the outbox's, gates included. Display only: no gate or hold changed.
- **No Save buttons.** Terms, buyer read, access, parties and walkthrough windows save on blur, and a pick or date saves on change (`messaging-app/src/deal-autosave.js`). Closing the modal saves what is still open. The clear and far-off (409) confirms still ask, and a no restores the field.
- **Small fixes.** A document upload answers with the offer, so the checklist line it ticked shows at once. Find buyers says "N queued / M waiting for your Send in the Companion window", or why nothing went (`blastResultLine`). It also has Select strong fits and Select all.

### Buyer walkthrough (2026-09-29)

The goal of every text to a buyer about a deal under contract is a time they
will walk it. Matt chose one **group window** per house, agreed with the
listing agent, that every blast and reply invites buyers to. Asking commits
nobody, so the machine may ask. A text that **confirms** a buyer's time is a
person's to send: `wants_walkthrough` stays in `NEVER_AUTO`.

- **The shape.** `offer.deal.showing` holds `windows` (up to 3, start/end ISO),
  `access` (`agent` | `lockbox` | `matt`, set per deal, plus a private note),
  `agentAsk` (`none` | `asked` | `confirmed`) and `rsvps` (`interested`,
  `coming`, `cant_make_it`, `attended`, `no_show`). The pure rules live in
  `shared/showing.js`. The offer doc stores it, so there is no schema change.
- **Blasts.** `dispoAutopilot.showings.askInBlast` is on by default because it
  changes copy, not sends. A blast ends on "Walkthrough is Sat Oct 3,
  10am-12pm. Can you make it?", or on "When could you get out to walk it?"
  when no window is set, followed by the package link. `blast-refresh.js`
  reads the question again at send time, so a window set after the blast was
  queued is in every text that hasn't gone out yet.
- **The listing agent.** The live-deal hold keeps the model away from the
  agent on a deal under contract, so the ask is a fixed text written straight
  to the outbox (`outbound.kind: "showing_ask"`, party agent). It asks for a
  day, an hour window, and whether they let buyers in or there's a lockbox.
  There are two ways to send it:
  - press **Ask for a time** on the deal's Buyers tab or on the Today row; it
    sends at the next open minute;
  - turn on `dispoAutopilot.showings.askAgentOnPromote` (off by default).

  The agent's answer isn't parsed. You type the window on the deal, and that
  marks the ask `confirmed`.
- **Buyer replies.** The investor context gives every deal under contract its
  window, its access line and this buyer's RSVP. `COMMITMENTS.investor` ("THE
  GOAL IS A WALKTHROUGH") tells the bot to invite them to the exact window and
  never to propose another time. The investor schema's `walkthrough` field
  (`coming` / `cant_make_it` / `interested`) is filed on the deal by
  `deps.recordShowingRsvp` before the notify-only check, whatever happens to
  the reply. A `wants_walkthrough` on a deal we hold is drafted instead of
  notify-only, and the draft waits on Today for you.
- **Today.** `showing_no_window` fires when there's no window and the agent
  hasn't been asked, or 1+ day after asking with no window set.
  `showing_soon` fires when a window starts within 36h, and says who's coming
  and whether access is set.
- **Since built.** The reminder the day before and the "what did you
  think?" after the window are the walkthrough texts below
  (`ghl-broker/showing-sweep.js`, off by default).

### Pulse check between deals (2026-09-18)

Automation → Buyer texts → Setup → "Pulse check between deals". The buyer pool only
ever heard from us when we were selling (1,326 of 1,645 buyers blasted, 484
ever replied, 85 with a buy box). A few buyers each workday get one personal
text with **no deal in it**: are you buying right now, and what's your buy
box, so what we send is relevant.

**Who** (`shared/buyer-pulse.js` `pickPulseBuyers`). Active buyers with a
phone. Left out: a do-not-text tag, on a live deal, any message either way in
the last `quietDays` (7), a draft already waiting in the outbox, or pulsed
within `everyDays` (90). Two lines: buyers who never wrote back go first, best
buyer score first; buyers we have talked with (a reply, or a pass / evaluating
/ commit on a deal) are deprioritised but keep `conversedShare` (20%) of every
day's seats, never less than one, longest-silent first. `dailyCap` 10, max 50,
and the cap is the day's — a retry or a second Run now only fills empty seats.

**What it says.** A `buyer_pulse` outbound message (investor party) through
`startProactive`, so the bot reads the thread, tags and record itself and
holds for a hands-off tag, an earlier opt-out, or a person in the thread. The
clues it is handed (`pulseSubject`): deals sent, whether they've talked with
us, the **city** of their last financed purchase in the past two years (never
the street, amount or lender), where and what they buy, and the buy box on
file — which it confirms rather than asks for again. No price, number, address
or link; the money guard holds any draft that names one. Their answer is an
ordinary `buybox_update` / `looking_for_deals` reply.

**Switches.** Two, both off, under `dispoAutopilot.pulse`: `enabled` drafts
them into the outbox at 11am Pacific on workdays; `autoSend` lets a clean
draft send itself, spread across the day like every machine-started text —
and only with `CARD_SENDS_ENABLED` and `DISPO_BLASTS_ENABLED`. It is not on
the playbook grid and the autonomy dial never touches it (like
`counter_nudge`). Each buyer is claimed with a `pulse_sent` event before
anything is drafted (`pulse_sent:<contact>:<Pacific day>`), which is also the
clock the next one counts from.

**Run / inspect.** `job_cursors` row `buyerPulse` (cursor written before the
run; a run stale after 45 min is retried, 3 tries, until 4pm).
`GET /api/dispo/pulse` → switches, gates, eligibility counts, last run.
`POST /api/dispo/pulse/run {dryRun, limit}` — a dry run (the default, and the
Preview button) lists who it would text and their clues and touches nobody.

**Relationship first (2026-10-05).** Matt: reach the buyers who haven't
answered, and ask what fits them, more often and more personally. Don't nudge
them about a house they ignored.
- **It says it's Matt.** The who-line is "It's Matt" / "This is Matt", plus how
  we found them for a Facebook-group buyer.
  - FACTS gains a rule for every reply: when asked "who is this?", the first
    words answer it.
  - Why: Buck's 9/24 "who is this?" was answered at once, but the answer opened
    "Matt, Seattle investor…". `callsThemOurName` read that as calling him Matt
    and held it. The audit's check-in redraft opened the same way and was held
    too, until Matt sent it by hand four days later. The gate is unchanged; the
    bot now introduces itself in the form the gate already passes.
- **After a deal** (`afterDeal`, on; `afterDealDays` 10). A buyer sent a deal
  10–21 days ago who never answered it, nor wrote since, gets a seat right after
  friends.
  - The house is the way in: "guessing Lake Forest Park wasn't your kind of
    house — what is?"
  - It never asks whether they want the house, and never names a number.
  - This replaces the old "blasted, no reply" nudges.
- **Personal clues** (`pulseSubject`, built from the runner's `buyerHistory` read):
  - the last house we sent and how it went;
  - their recorded pass reasons;
  - the record's "about them", "last conversation" and "next action";
  - the buy-box pieces we're missing, so the ask is for the one missing piece;
  - how we found a new buyer;
  - cities ordered by their latest purchase.

  The prompt keeps exactly one real reference (the agent check-in's rule).
- **Matt's voice** is `dispoAutopilot.pulse.voice`, fed in like the agent check-in's.
- **Two unanswered in a row** (`ignoredSlowdown` 2; 0 = off): the next pulse waits
  at least 90 days. They still get deals that fit, under the weekly limit.
- **Automation → Buyer texts → Setup → Pulse** has Voice, After a deal, the never-replied
  cadence, the preview's new groups, and **Write 3 sample pulse checks**
  (`POST /api/dispo/pulse/preview`: nothing saved or sent).

**No past deals, no apology, Matt's own home (2026-11-09).** 383 of 821
pulses opened with "sent you a couple deals, sorry they weren't a fit", and
Matt's rule since 11-09 is that a check-in never references a past property;
for a buyer that's any deal we sent them. These ship on (the pulse was
already model-written):
- the brief never mentions a house or deal we sent them, whether they
  answered, or why they passed, and has no apology; the deals sent are
  background only. The after-deal line still seats a buyer who ignored a
  deal first, but the house is no longer the way in;
- the gate holds a pulse that names a street, an address or a house we sent
  them (`pulseSubject.pastHouses`, never shown to the drafter);
- "someone in Seattle" is the city we say we're in, by where they buy;
- our last three texts to them are in the brief, so none is opened or
  worded alike; a buy box on file is confirmed in a few words, never asked
  for from scratch;
- with the composer on, the pulse is written around one thing (their words,
  their read's quotes under six months, the town they bought in) and a buyer
  with nothing new since our last pulse waits.

### The buyer greenhouse (2026-09-29)

The selling side, reviewed as one line: every live deal reaches every buyer who fits it, once, and the buyer pool stays warm between deals. What changed:

**Unsubscribed buyers are never texted.**
- The nightly book sync writes `dnd` onto each buyer from GHL, and an `unsubscribed` event counts too.
- Waves skip DND buyers and buyers with a do-not-text tag (`isBlockedBuyer`).
- The pulse reads the contact from GHL before it claims a buyer. An unsubscribed buyer is marked, skipped, and their seat goes to the next in line (`spares`).

**The luxury lane is called, never mass-texted (Matt, 2026-12-03).** "Can we
exclude the builders from the 30-day buyer check-in? All of our Luxury Lane
dispositions, we need to call individually. We can't have mass texts or
check-ins going out." RCW 19.190.060 says the same for builders found off
public records (the luxury lane's research section above).
- **The check-in skips every luxury buyer** (`shared/luxury-buyers.js`
  `callOnlyBuyer`): everyone on the Luxury → Builders list (`luxuryBuyerFit`:
  a builder, new construction, a land box, their own words) and anyone tagged
  `lot-pocket-<id>`. `counts.callOnly` says how many a run passed over. 331
  of the 2,892 in the book on the day.
- **A luxury lot is never a deal text** (`isLuxuryTarget`: the deal's asset
  is `sfr` with lane `luxury`). `pickDealBuyers` picks nobody, the wave
  preview's left-off list says "a luxury lot: you call the buyers", and
  `queueBlastDrafts` skips every buyer.
- **A builder the luxury lane found gets no deal text of any kind**
  (`laneBuilder`: tagged `lot-pocket-<id>`, `dispo-source-builder-exits` or
  `dispo-source-county-deeds`, the lot finder's imports). A builder who came
  into the book the ordinary way still gets the land and full-gut deals they
  buy (`goesToBuilders`, 1538 NW 61st St).
- A buyer who asked for the deal (`asked`) still gets it drafted, held
  ("a luxury-lane call: ring them, or send this one yourself") until Matt
  sends it. The bot still answers anyone who writes in, and a hand-sent text
  is Matt's.
- **The tag-and-workflow blast keeps the same rules (2026-12-05).**
  `POST /api/dispo/blast` without `sendWith: "app"` never tags a lane builder,
  and on a luxury lot (`offerId` names one) it leaves off every luxury buyer
  (`callOnlyBuyer`, their own words included). Each skip comes back
  `skipped` with "a luxury-lane call", the way an opt-out does. Luxury →
  Buyers shows no Tag & blast bar.

**A pulse that drafts nothing gives the claim back.** It writes `pulse_voided`. The day's cap and the cadence ignore voided claims. A buyer tried today waits for tomorrow, because the day's dedupe key is spent.

**The pulse's reach, and friends first.**
- `GET /api/dispo/pulse` counts show `passWorkdays`: how many workdays one pass through the reachable pool takes at today's cap.
- Optional `quietEveryDays` (30–365) sets the cadence for buyers who never wrote back. It defaults to `everyDays`, so the live setting is unchanged.
- Buyers who have committed on a deal with us get the first seats (`friends`).

**The ranking reads the whole buy box** (`shared/buyer-score.js`; since 2026-10-21 it only sets the order, and `areaFit` decides who gets the deal):
- *Location* matches the deal's city (35), its ZIP (35), or a region the buy box names (22): "South King" buys in Kent, and "King County" spans the county's regions (`regionsForArea`).
- A *box* part adds +10 when type, rehab appetite and lot fit, and −20 when the box rules the deal out.
- A buyer we're talking to gets +8.
- Only committed and soft-committed buyers are kept off another deal's waves. A buyer weighing one deal still hears about the next.

**Waves never repeat.** "Already sent this deal" (`blastedTo`) is the union of:
- `blast_sent` events for the offer;
- GHL-workflow blasts matched by the deal's blast tag or its street;
- anyone on one of the deal's app waves (`deal.blasts[].contactIds`, written from now on);
- and — the one that bit — a `blast_open` draft for the deal still waiting to go.

Before this, wave 2 re-drafted every wave-1 buyer whose text was still sitting in the outbox.

**A third wave** (`maxWaves`) is gone with the rest of the waves (2026-10-21, see "Blast on promote" above). A deal blasted only through a GHL workflow still gets no automatic send.
- `GET /api/dispo/waves/preview?offerId=` shows the deal's sends so far (`sends`), whether the morning catch-up still looks at it or why not (`catchUp`), how many buyers already have it, and who it would go to now (`wouldGet`, each with its `areaFit`). It reads only.

**Buyers looked, nobody's committing.** A Today row, `deal_interest_stalled`, shows when a deal under contract has package opens or a buyer evaluating, nobody soft-committed or committed, and 4 days since the last wave (`INTEREST_STALL_DAYS`). Its op is **Find more buyers**.

**A package on promote.** `dispoAutopilot.dataroomOnPromote` (off) builds the deal's dataroom the moment it's promoted, before any wave. It uses the same builder as the Build button (`buildDataroomForOffer` in `routes/dataroom.js`).
- Either way, a deal still without a live package a day after contract gets a Today row, `deal_no_dataroom`, with a **Build it** button.
- The Today route reads each live deal's rooms. A read that fails counts as having one, so the row never guesses.

**Walkthrough texts** (`ghl-broker/showing-sweep.js`, rules in `shared/showing.js` `showingTouches`):
- `showing_reminder` goes 3–6pm Pacific the afternoon before a window, to each buyer who said they're *coming* to it.
- `showing_followup` goes 2–48 hours after a window, to each buyer who came or said they would: how did it look, do they want it. A no-show, a "can't make it", or a buyer who has since committed, passed or soft-committed gets nothing. A deal somebody is taking texts nobody.
- **How it runs.** Every tick. Each text is its own claim, `showing_reminder_sent` / `showing_followup_sent`, keyed per buyer per window, so it goes once, ever.
  - A buyer with their own text waiting on you is skipped *before* the claim, and the next tick tries again once it's answered.
  - An unsubscribed buyer is marked and skipped.
- **What the model may say.** Both are investor outbound kinds that float nothing. Any number in the draft holds it; the street number and the time don't count as numbers. The prompt may say only what the deal's access lines say about getting in.
- **Switches.** `dispoAutopilot.showings.remindDayBefore`, `.followUpAfter` and `.autoSend`, all off. The texts are drafts until `autoSend` is on, and even then only with `CARD_SENDS_ENABLED` and `DISPO_BLASTS_ENABLED`. They aren't on the playbook grid, and the dial never touches them.
- Confirming a buyer's time is still yours: `wants_walkthrough` stays in `NEVER_AUTO`.
- `GET /api/dispo/showings/preview` lists who is owed a walkthrough text right now, as the tick would see it.

### House type and mobile home buyers (2026-10-01)

1510 Maple Lane, Kent was a 1978 mobile home in a park. The offer had no kind, so the deal had none, and the blast on promote went to 25 Kent flippers as a "3bd 2ba" house. None of the 20 buyers tagged `dispo-type-mobile-home` was in it: the wave needed a city match and a phone, and most of them have neither.

**The kind of house** lives in `shared/asset-type.js`:
- `offer.asset` is `{ type, land, by, at }`. `type` is `sfr`, `multi_family` or `manufactured`. `land` is `park` or `own_lot` and applies to a manufactured home only. `by` is `you` or `underwrite`.
- `assetOf(offer)` reads `offer.asset`, and falls back to Zillow's `homeType` on the underwrite's subject record. A deal older than the field still has a kind.
- A save writes what you picked. Failing that it writes Zillow's word, so the lean rows carry it. A later underwrite never overwrites your pick.
- **Where you set it:**
  - the offer editor's Property card (Property type, then Land for a mobile home);
  - the Deals modal → Overview → Property type;
  - `PATCH /api/offers/:id/asset { type, land }`. `{ type: "" }` hands it back to Zillow.
- Offers and Deals rows show a badge for anything that isn't single family.

**Where it goes:**
- `dealToQuery` puts it in the deal's `propertyTypes`. A deal with no kind still abstains, as before.
- The buy-box vocabulary has `manufactured`. "Mobile home", "single-wide" and "trailer" all file as it.
- The blast text says it ("got 1510 Maple Lane in Kent under contract — mobile home in a park, 3bd 2ba…"). Single family adds nothing, so a house's text is unchanged.
- The buyer package and the public feed show it first.
- The reply bot's deal line leads with it, and a houses-only buy box is never offered a mobile home.
- The Comps pane pulls manufactured comps when the type says so. Without it the pull keeps to houses and drops every manufactured sale.

**Who gets a mobile home** (`buyerTypeFit`, `pickWave({ manufactured })`):
- **Who counts as wanting one:** a buyer with the `dispo-type-mobile-home` tag, or `manufactured` in their buy box, or "manufactured homes only" in their exclusions.
- Location, tier and the score floor don't apply. A buyer with no area on file is in. A buyer whose areas are all elsewhere is out.
- **A stated no keeps a buyer off:**
  - "no mobile homes";
  - "no … park" on a park deal;
  - on a mobile home, a buy-box list of other kinds from someone with no tag.
  - "Manufactured homes only" or "no site-built" keeps that buyer off every house.
  - On a house, a list that leaves the kind out stays the buy box's −20, as before.
- A buyer carrying one of the deal's `blastTags` already has it, whether or not anything else recorded it. The script emails of 9/28 left only the tag.

**Email for buyers with no phone** (`dispoAutopilot.email`):
- **`draft`**, on by default: a buyer in a wave with no phone and an email gets a `channel: "email"` blast draft.
  - Subject: "Mobile home in a park, Kent — under contract, 76k" (`blastSubject`).
  - The body is the same text, rewritten at send time like the texts.
- **`autoSend`**, off by default: emailed deals schedule themselves under the same switches as texts (`CARD_SENDS_ENABLED`, `DISPO_BLASTS_ENABLED`, `blast_open` on the allowlist). Off, they wait in the outbox for you.
- An auto-sent email or text checks an opt-out on either channel (2026-11-09; see Opt-outs under Conversation AI).
- `blast_sent` records `channel`.
- A buyer tagged `dispo-source-fb-warei` who has never written back gets "found you through the WA real estate Facebook group" first.

`GET /api/dispo/waves/preview?offerId=` returns the deal's `asset` and each next buyer's `channel`.

### Deals by email, and an email they text reaches GHL (2026-10-15)

Several buyers asked for deals by email (2026-10-15). A buyer with a phone could only be texted one, and an address anyone texted us was used once (the offer `emailTo`) and never reached GHL's email field. Rules are in `shared/contact-email.js`, I/O in `ghl-broker/contact-email.js`.

**Deals by email** (`deals_by` fact, investor, app-only; GHL tag `dispo-deals-by-email` mirrors it):
- **Waves:** text first. `blastChannels` texts a buyer whose `deals_by` is `email` (the record first, the tag when the record has no answer) and also emails them, when we have an address (Matt, 2026-10-15: "default to text first and then email if asked"). No phone: the email alone. No address: the text alone. The email is flagged "they asked for deals by email too — the text goes as well". It goes when the text does, including when the text waits for the weekly limit.
- **It still waits for you.** Emailed deals schedule themselves only with `dispoAutopilot.email.autoSend`, which is off. Emails aren't counted against the weekly touch limit or combined, as before.
- **Turning it on:** the contact drawer's **Deals by email** switch (`POST /api/contacts/:id/deals-by` `{ value: "email" | "text" }`). Off writes `text`, never removes the fact, so a tombstone can't stop them asking again.
- **When a buyer asks** ("email me the details", "by email please", "I prefer email"; `wantsDealsByEmail`, a no to email doesn't count): the switch turns on whoever has the thread. When the bot reads the reply, the deal they're on (the house they named, else the only one they're on) is drafted to them as an email (email only: they already have the text) (`emailDealTo` → `routes/dispo.js emailDealToBuyer`; not a wave, so the deal's `blasts` don't move). The draft carries a warning saying so. With no address on file the warning says to ask for one. The bot's reply can't say it was emailed (`CLAIMS_EMAIL_RX` holds it).
- Only deal texts (`blast_open`) get the email copy. Pulse check-ins, walkthrough texts and `deal_followup` are texts only.

**An email they text** (agents and buyers, every text the reply agent reads, whoever has the thread; never a call):
- **GHL has none:** saved to GHL's email field, the record's profile and their Dispositions row (`email_saved`).
- **GHL has a different one:** replaced when they said it's theirs ("my email is", "email me at", a bare address). Otherwise an `email_offered` event puts a Decide row on Today: "Sam texted an email: …", with **Use it** (`POST /api/contacts/:id/email`).
- **Someone else's** ("my TC at", "her email", anything after cc): never saved, never asked about.
- **Another GHL contact has it** (`findDuplicateContact`): not saved. The Today row says so, with no Use button.
- The row goes when any email is saved for them, after 21 days, or on Dismiss.
- Logs carry the contact id only; an address in a GHL error is blanked.

### A reply about a deal goes on the deal (2026-10-01)

Kenneth Patton asked about 1510 Maple Lane's land lease, its size and its photos, and he was on no deal. There were two reasons:
- Only "wants to walk it" and "wants to buy it" put a buyer on a deal. A question never did.
- While Matt was in the thread, the bot held the reply before reading it, so nothing was filed.

A sweep of the six live deals that day found 12 replies like that.

**Now (`dealReplyFiling` / `heldDealReplyFiling` in `reply-agent.js`, filed by `linkInvestorInterest` in `routes/offers.js`):**
- **When the bot reads the reply:**
  - Interest, a question, a push on price or wanting a call puts the buyer on the deal as **evaluating**.
  - A pass marks them **passed**, with the model's `passReason` on the deal and in its feedback.
  - Walking it or buying it works as before, from anyone, and brings back a buyer who had passed.
  - The playbook's own link or pass action for that reply is dropped, so nothing is written twice.
- **When Matt has the thread** (the bot holds before the model call):
  - A buyer who isn't on the deal yet is added.
  - They go on as **passed** when the words plainly say no (`PASS_RE`, or opening on "no"), otherwise as evaluating.
  - Someone already on the deal is never changed on a guess.
  - A tapback ("Liked “…”") or a bare "ok" files nothing.
- **Which deal:**
  - The house the reply names.
  - Otherwise the live deal mentioned last in the thread. For anything short of walking or buying, that mention must be within 14 days (`DEAL_REPLY_DAYS`).
  - Either way, only for a buyer who was sent a live deal (on it, or carrying its blast tag) or who named one.
- **Never moved:** a committed or soft-committed buyer.
- Being on a deal as evaluating does not quiet the bot. Only a committed buyer holds it (`WORKING_INVESTOR_STATUSES`).

### Buyers get answers, not promises (2026-11-23)

**Why.** The 2026-11-23 buyer audit: every walkthrough and assignment came
from fast, concrete follow-through, and the bot lost buyers on promises and
wrong answers. "Pulling the package together now" went 23 hours before the
link did, on a deal that had a package. "Still waiting on the park" went three
times in two days. A buyer asking a plain question got the package link. A
buyer who gave an email was told "these go out by text". "Pulling those
photos together now" went 55 minutes after Matt sent the photo link himself.

**The reply's checks** (`shared/buyer-reply.js`, read in `evaluateReplyGates`
for investor replies). Each one only holds:

| Check | Holds a reply when |
| --- | --- |
| A promise the app can't keep | it promises a comp breakdown, a bid or an estimate, an answer from the agent, the seller, a park or anyone else, a "let me find out", or to text or add their partner |
| The package with none built | it offers the photos, the package, the comps or the scope on a deal with no active dataroom |
| The package Matt just sent | it offers them again within two hours of photos or a link Matt sent by hand |
| A second "still waiting" | it says we're still waiting on something and a text of ours said one in the last 14 days |
| "Deals go out by text" | it says deals only go by text, or not by email (deals by email has been live since 2026-10-15) |
| A question the record can't answer | they asked the address, beds and baths, the size, the lot, the year, the basement, the alley, parking, sewer, zoning or whether it's vacant, and the deal row doesn't have it |
| A walk ask with nothing on file | they asked when or how they can see it, and the deal has no upcoming window and no access method |

The last two aren't rewritten (`SITUATION_FLAG_RX`): no rewrite fixes what
isn't on file, so no second model call is paid for.

**The link goes with the reply.** A reply that offers the package on a deal
that has a room gets `send_dataroom_invite` beside it: by itself only when
the reply sends itself, they're already on the deal, and
`dispoAutopilot.autoInvite` is on (the dial's Full); otherwise as an ask for
your Send, and then the reply waits with it ("the reply offers the package
and the link waits for your Send"), so no text says "here's the package"
without the package. Never when Matt sent photos or a link in the last two
hours, and never a second link on the deal inside a day (read off the newest
invite on the room).

**What the bot is shown.** Each deal line now carries its size ("size: 3bd
2ba 1,440 sqft, built 1952, 5,000 sqft lot") from the underwrite's subject
record. The investor prompt says: answer what they asked first, in the deal's
own lines, and set needsHuman when the lines don't say; the link goes with
the reply, so never "pulling it together"; never promise anything else for
later; deals go by text and email; a partner they name is added by a person.
The no-window and no-access lines now say to set needsHuman instead of "I'll
line it up with the agent". Note: a figure the record has but the deal book
doesn't (1,440 sqft) still trips the invented-number check and waits for you;
that check wasn't loosened.

**Matt in a buyer thread.** The bot stands aside for an hour
(`BUYER_HUMAN_ACTIVE_MIN`) after any text or call of Matt's to a buyer, not
only when his was the last text of ours (`handLines` reads every line of ours
in the window; a sent draft, the offer text or a GHL template isn't his). The
stand-aside for agents is unchanged. Between one and two hours after photos
or a link of his, no package link goes by itself from any path (the blast's
link on reply, the dataroom guard, the reply's own offer), and a reply that
offers them again is held.

**A buyer's yes is a call now.** A buyer who wants to buy it
(`wants_to_buy`), says yes to the walkthrough (`walkthrough: coming`), or
asks when or how they can see it, whatever the reply read it as, writes a
`call_wanted` event with `callNow` (shared/call-words.js `callWanted`). The
#needs-matt ping opens "Call now: Rory wants to buy *9 Larchmont Pl*" or
"…wants to see…", with the day they named. A held `wants_to_buy` reply is a
call (`CALL_INTENTS`, shared/desk.js), like a walk ask: it goes to GHL's
Manual Actions while `desk.ghlCalls` is on; buyers never land on Needs Matt.
The Desk that showed it as a Call row was retired on 2026-10-20; since
2026-12-05 any held buyer reply also shows on Deals ("Buyer replied: held" on
the deal, and the reply box under the buyer on its Buyers tab). The reply
itself still waits for you, in the Companion window or under the buyer on
Deals: `wants_to_buy` and `wants_walkthrough` stay `NEVER_AUTO`.

**A partner they name.** "Send these to my partner Jo too, jo@…" or "add
my acquisitions manager" (`buyerReferral`) writes a `referral_mentioned`
event (party investor, `data.buyer`, the name, relation and the email or
phone they gave, never their words). The pipeline read carries it as a
`referral` row, "Add to the buyer list: Jo (Rory's partner)"
(shared/call-list.js), which pings Matt through GHL while `desk.ghlPings` is
on; the morning #daily post lists it under Referrals to reach, and the event
is on the buyer's record in the Companion window. The Desk that showed the
row was retired on 2026-10-20. The bot never creates the contact or
texts them, and a reply that promises to is held. Their address is never
saved as the buyer's own (`emailOwner` reads it as someone else's).

No new switch: all of it only holds or pings, and the one link that can go by
itself rides the existing `dispoAutopilot.autoInvite` (off unless the dial is
on Full). The stand-aside asks GHL who sent the newest lines, so a workflow or
the missed-call text-back is not taken for Matt.

### Rural: two acres or more (2026-10-08)

Matt: "filter out rural properties when we reach out to agents, these are harder to comp and thus investors won't want them. We need to do under 2 acres of land, and make sure we're telling agents that if the property is rural we can't do it and mark as we passed."

- **The rule.** `shared/asset-type.js` is the one definition: `isRuralLot` is true from `RURAL_LOT_SQFT` (2 × 43,560 sqft) up. `ruralHold` returns `rural — it sits on N acres (we buy houses on under 2 acres)`. A house with no lot on record goes ahead, the same way an untyped house does.
- **Outreach.** `ingestCohort` (routes/outreach.js) drops listings whose RentCast `lotSize` is rural from the qualifying pool, and says so in the pull's warnings. An agent whose only qualifying listing is rural is excluded, and a rural listing is never the hook. `listingCount` still counts the agent's whole book. `pickAgentsToImport` also refuses a stored row whose `hook.lotSize` is rural, which covers pulls made before the filter.
- **Underwrite.** Rural is held at the same point as `kindHold`, right after the subject lookup and before comps or photos are bought. An `anyKind` run (the retry route; its Underwrite anyway button is gone) and form fills skip it.
- **Pass.** `triageHeldUnderwrite` retires a rural hold to `we_passed` at the next check, with no 24h wait. The held sweep then sends `kind_pass` with `why: "rural"`: "we can't do rural — our buyers want houses on under 2 acres", and an ask for fixers in town. The Desk card that read "Rural: address" (Underwrite anyway / Pass on it) is gone: no screen offers Underwrite anyway now. Tier 1 flags it `rural` (sure), and the morning auto-kick takes it off.
- **Bot.** `agentFocusRule` tells the agent bot that we don't buy rural houses, acreage, farms or ranches. When an agent says 2+ acres, the bot says no kindly and doesn't promise numbers. A rural house we priced on purpose is named by `pricedOutsideFocus`, and lean rows carry `subjectLotSqft` for that in both store backends.

### No mobile or manufactured homes (2026-10-13)

Matt: "can we not do manufactured homes as a rule now, lets decline if someone asks if we do them."

- **The rule.** `NEVER_BUY_KINDS = ["manufactured"]` in `shared/asset-type.js`. `normalizeFocusKinds` strips it, so it can't be ticked back on in Settings (the checkbox is gone). `kindHold` holds a mobile home as `not our kind of house — a mobile home (we don't buy mobile or manufactured homes)` whatever `focusKinds` says. `MOBILE_HOLD` matches it, and the older "(single-family only right now)" wording too.
- **Pass.** Like rural, `triageHeldUnderwrite` retires a mobile-home hold to `we_passed` at the next check, with no 24h wait. The held sweep sends `kind_pass` with `why: "manufactured"`: "it's a mobile or manufactured home, and we don't buy those", plus an ask for single-family fixers. An `anyKind` run before then still prices it (no screen offers Underwrite anyway now).
- **Bot.** `agentFocusRule` has a MOBILE HOMES paragraph. If an agent asks whether we buy them, or brings one, the bot says no plainly and kindly, never "maybe" or "send it over", and asks for single-family fixers. A mobile home we priced on purpose is still named by `pricedOutsideFocus`.
- **Outreach.** `ingestCohort` drops `Manufactured` listings whatever type was asked for, with a "no mobile homes: dropped N of M" warning. `pickAgentsToImport` refuses a `Manufactured` hook. `normalizeOutreachAutopilot` drops the type, and the Settings and Agent Outreach pickers no longer offer it.
- **Unchanged.** Selling a mobile home we already hold: the buyer side, `pickWave({ manufactured })`, the mobile-home buyer tags and the Deals modal kind picker.

### Single-family focus (2026-10-01)

Matt: focus the app on single-family residences. Multi-family stays a kind an offer can carry (it will be expanded into later), but it isn't priced on its own yet. Neither are townhouses, condos, mobile homes or land.

- **`settings.focusKinds`** (default `["sfr"]`, `normalizeFocusKinds` in `shared/asset-type.js`) lists the kinds the auto-underwrite prices on its own. Set it in Settings → Pricing → "Houses we buy". Multi-family can be ticked there later (mobile/manufactured can't: see No mobile or manufactured homes).
- **The hold** (`kindHold`, `auto-underwrite.js` step 2):
  - It runs right after the subject's Zillow lookup, before the comps and the photo scan are bought.
  - Any `homeType` outside the focus is held as `not our kind of house — a townhouse (single-family only right now)`.
  - A house Zillow can't type goes ahead.
  - A run started from the offer form (`fill`) skips the hold. So does an `anyKind` run, which is what "Underwrite anyway" started (that button is gone; the retry route still takes `anyKind`).
- **Today:**
  - The held draft used to show as "Not single-family: <address>" with **Pass on it** (drop) and **Underwrite anyway**. No screen offers either now: the draft is on Offers like any other, to price in the form or pass on. The button started the auto-underwrite again (`POST /automations/underwrite/retry` with `anyKind: true` and `replaceOfferId` set to the held draft). It skips only the kind hold. Every other gate and dedupe still applies, and the result replaces the held draft. The run prices the row's house: like a run from the offer form, it skips the listing-link and thread-referee checks that can move an ordinary run to whatever house the thread moved on to (`addressSource: "anyway"`).
  - The nightly triage calls it a person's call (`shared/held-underwrites.js`) and retires it after 14 quiet days like any hold. Nobody is asked for numbers on it.
- **The agent bot** reads `agentFocusRule` beside its other rules: we buy single-family houses only. A house that is plainly a condo, townhouse, mobile home or multi-family gets a kind no (land came off that list 2026-12-10: the buy box asks the lot size instead, and `lane-holds.js` holds a no) and an ask for single-family fixers, never "let me run numbers". The exception is a house outside the focus that we chose to price (`pricedOutsideFocus` in `conversation-context.js`: its current offer has a number and the house isn't passed, withdrawn or gone). The rule names it, and the bot talks numbers on it like any other house.
- **Outreach:** the autopilot's default types are `Single Family` only (`DEFAULT_PROPERTY_TYPES`). The live setting was already that. So does the Agent list on Agent texts.
- **Seeing it:**
  - A **Single family** chip on Offers (removed 2026-10-07: single family is the kind of house, not a stage of an offer; non-SFR rows keep their pill).
  - A **Single family only** toggle on Deals (removed 2026-12-16 with the Deals rework).
  - On Line, a **Single family vs other kinds** card (removed 2026-12-16: Reports → Results doesn't draw it). `kindStats` in `shared/line.js`, built on `funnelBy` in `shared/off-market.js`, still computes the funnel by kind.
  - Lean list rows carry the kind: stored on the offer, else Zillow's `homeType`. Postgres returns `subjectHomeType` in the lean SQL for that, so older offers sort into it with no backfill.

## The buyer page (the dataroom) on screen

The app calls it the **buyer page**; the code, routes and env vars still say
dataroom. Deals → open a deal → **Buyer page** has, in order: the link anyone
can open, photos, video, what it says, then one buyer's own link. Picking a
buyer makes their link and shows the text, and sends nothing: **Send text** is
a second press (2026-12-16; it used to be one). What buyers see, extra links,
the website listing and turning links off are under **More**. Making a new link
or turning one off asks first, since links already texted stop working.

## Dataroom photos from a Google Drive folder

The dataroom photo box takes a Drive **folder** link and imports everything in
it, in filename order, instead of one photo at a time. Photo #1 becomes the
deal's cover, so name them the way you want them ordered.

**Setup** (once per location):

1. console.cloud.google.com → pick or create a project → **APIs & Services** →
   *Enable APIs* → **Google Drive API**. Skipping this is the most common
   failure; the import says so explicitly when it happens.
2. **Credentials** → *Create credentials* → **API key**. Restrict it to the
   Drive API. Do **not** add an HTTP-referrer restriction — the broker calls
   from a server, so there is no referrer to match. IP restriction works if you
   want one (Render's outbound IPs).
3. Settings → Connections → **Google Drive** → paste the key.
4. Share the folder itself as **"Anyone with the link"**. The key reads public
   folders only; it is not a sign-in.

**How it works.** Listing the folder needs the key and happens on the broker.
Downloading each photo needs nothing — if the listing worked the folder is
link-shared — so the key never reaches the browser. The broker answers with
plain image URLs and the client pulls each one back through the same
`/photos/from-url` endpoint a dragged image uses: one fetch path, one set of
SSRF guards (`ghl-broker/fetch-image.js`), one place that decides sizes.

Downloads go through Drive's thumbnail endpoint rather than the raw file. That
is what makes an **iPhone HEIC importable** (Drive re-encodes to JPEG, which a
browser canvas can actually decode), caps resolution server-side instead of
shipping a 6MB photo only to downscale it to 1600px anyway, and dodges the
virus-scan interstitial Drive serves for large files.

**Limits and behaviour.** 100 photos per import, then it says it truncated.
Subfolders are not descended into. Non-photos (a PSA PDF filed alongside) are
counted and reported, not silently dropped, so "32 things in the folder, 30
photos imported" reconciles. Nothing is stored server-side during expansion.

**Also fixed by this:** a single-file `drive.google.com/file/d/<id>/view` link
pasted anywhere that accepts a URL — the photo box and the PSA exhibit fields —
now resolves to the file instead of failing as "not a direct image". Exhibits
ask for the original bytes rather than a thumbnail, since a thumbnail of a PDF
is a picture of its first page.

## Zillow comp capture (bookmarklet)

For comps found by eye on Zillow rather than pulled from the comps API.

1. Settings → Connections → **Grab comps from Zillow** → *Make the button*. This mints a
   per-location `captureToken` server-side and returns a `javascript:` href.
2. **Drag** the "Grab comp" button to the browser's bookmarks bar (clicking
   it inside the app does nothing but show a hint — it only works on Zillow).
3. On a Zillow property page it grabs that one comp; on a search-results page
   it offers to grab every result. Captures are stamped with the offer open
   in the app (`captureTarget`), and that offer's Comps & ARV pane claims
   them — on focus, and every 4s while the app is on screen beside Zillow
   without focus — ticks them, and the editor saves them like any edit.
   The toast on Zillow names the offer they went to.

   If they vanish after landing, check the house doesn't have two rows for
   the agent: until 2026-10-28 a draft save on such a house swapped the
   editor onto the other row and dropped what was on screen. `POST /draft`
   now saves the draft you're typing in and returns the other row as
   `houseRow` (the editor's "You already have a draft on this house").

Notes for whoever maintains this:

- The bookmarklet is only a **loader** — it fetches
  `GET /api/offers/comps/zgrab.js` fresh on every click. When Zillow changes
  its page structure, fix `ghl-broker/zgrab.js` and redeploy the broker; nobody
  has to re-drag their bookmark.
- The capture POST needs CORS for `zillow.com`, handled per-route in
  `routes/offers.js` (the global middleware in `broker.js` only covers
  `APP_ORIGIN`). If Zillow's CSP blocks the direct POST, the script falls back
  to opening `messaging-app/public/zcapture.html`, which relays the payload
  from our own origin. The payload travels in the URL fragment so the capture
  token never reaches a server log or a Referer header.
- `APP_ORIGIN` must be set on the broker for that fallback to have somewhere to
  go — it's the origin baked into the served script.
- **The bookmarklet can't be tested against localhost**: zillow.com is https,
  so a request to `http://localhost:3000` is blocked as mixed content. Test
  against the deployed broker or an https tunnel. To iterate on the extraction
  logic alone, paste the body of the served script into devtools on a Zillow
  page with the `fetch` call stubbed.
- The token is scoped to appending to the comp inbox and nothing else.
  *Regenerate* revokes it — the old bookmark 403s immediately.

## Safety rails

- **SMS sends are dry-run by default.** `POST /api/offers/:id/send` returns a
  preview unless the request passes `dryRun:false` AND the broker has
  `CARD_SENDS_ENABLED=true`.
- **Agent Outreach imports are dry-run by default** — same double gate via
  `OUTREACH_IMPORTS_ENABLED`.
- **Dispositions blasts are dry-run by default** — same double gate via
  `DISPO_BLASTS_ENABLED`. Syncing the investor book only reads from GHL, so it
  is deliberately not gated; the buy-box editor writes only changed fields.
- **The Conversation AI sends only what its tab allows** — per-party
  auto-send switches and intent allowlists, `NEVER_AUTO` above them, and the
  broker's `CARD_SENDS_ENABLED` gate above that. Every auto-send is scheduled
  minutes out with a Hold button. See "Conversation AI" above.
- **The drivers and the investor band ship off** (2026-09-17):
  `conversationAi.driver.promises / daytime / timers`, the `hot_push` ladder and
  `parties.investor.priceBand`. The dial turns the drivers and the ladder on at
  Normal and the investor band at Full only. Adding them makes a location that
  was at Normal or Full read **Custom** until the mode is pressed again, which
  is the rollout: nothing new runs until then. None of them reads or sets an
  environment switch, and everything they start is a draft in the ordinary
  lane, under the same gates, allow-lists, caps and `CARD_SENDS_ENABLED`.
- **Auto-underwrites are dry-run by default** — same double gate via
  `AUTO_UNDERWRITE_ENABLED`. A dry run still does all the work (and spends the
  Apify/Anthropic money); it just saves a draft instead of publishing an offer.
  Three further rails, because this is the one feature that spends money with
  nobody watching: the endpoint **requires** a credential — the
  `AUTO_UNDERWRITE_SECRET` in the webhook, or a `GHL_LOCATION_KEYS` entry for
  the location (corrected 2026-12-10, audit CG-1: this said only the location
  key) — a per-location daily cap (Settings, default 25) counted
  from the database rather than memory so a crash loop can't reset it, and a
  24-hour dedupe on contact + address. The underwrite itself sends nothing; the
  offer it makes goes to the agent when Playbooks → "send the offer after a
  clean underwrite" is on (and, for the offer engine, grade A is live), the
  way any clean underwrite does (corrected 2026-12-10, audit SIA-2).
  Addresses past the cap wait in `job_cursors` row `uwQueue` and the tick
  starts them when there's room — **one house per agent per tick**: two from
  the same agent in one pass collide with each other's in-flight run and the
  second came back `deduped`, was counted as started and dropped (Colin
  Foote's 15605 NE 1st, 2026-09-15). A deduped start now stays in line.
- **The reply agent sends on its own only where the dial and the auto-send
  lists allow** (the intents ticked per party, the gates, `NEVER_AUTO`), and
  only with `CARD_SENDS_ENABLED=true` on the broker; everything else is a
  draft that waits for a person. The webhook needs the same credential as the
  underwriter, drafts are capped per day from the database, and a draft
  naming a dollar figure that isn't in the offer book is flagged before anyone
  sees it. (This line said "never sends on its own" until 2026-10-02 — true
  before auto-send shipped in September.)
- The broker rejects any `location_id` that doesn't match `GHL_LOCATION_ID`.
- Generated documents are stored in Postgres and served at /api/offers/:id/doc.(pdf|jpg) — no storage config needed; links survive redeploys. Setting the R2_* vars switches storage to R2.
- Offer creation degrades gracefully: if a GHL write fails (fields/note/tag),
  the offer + documents still save and the response lists per-step warnings.

## Shared modules

`shared/` is the source of truth. After editing `shared/offer-calc.js` (or the
template schema), run `node scripts/sync-shared.mjs` to refresh the vendored
copies in `ghl-broker/shared/` and `cardgen/shared/`, then redeploy the
affected service. The frontend imports `shared/` directly via the `@shared`
Vite alias. Nothing is written straight into `ghl-broker/shared/`: the county
lookup (`us-counties.js` and the data file it reads beside itself,
`us-counties.json`) was, until 2026-12-05; both now live in `shared/` and the
sync copies the JSON as-is, without the banner. `ghl-broker/shared-copies.test.mjs`
fails on any file git tracks there with no `shared/` source, not in the sync
list, or not matching its source. It reads the tracked list (`git ls-files`), so
an untracked `.DS_Store` or editor swap file in the folder doesn't trip it.

Two of them are load-bearing for the auto-underwrite and are easy to forget:

- `shared/arv.js` — the ARV derivation. It was client-only until the broker
  needed to compute an ARV without a browser; it is now vendored too.
- `shared/rehab-scope.js` — the rehab scope's state shape, what an AI photo
  scan does to it, and what it costs. Extracted out of the old rehab pane for
  the same reason. **If you change the pricing, change it here** — the
  scope-of-work PDF and the automation both read this one function, so they
  can't quote different repair numbers.

## The cold ladder ends on one honest text (2026-11-24)

Matt: "some agents we've just been blasting with no reply, and the ones with
no reply are only going to flag the 'any fixers' kind of messaging... hey
sorry I've been reaching out so much, do you work with investors or not,
happy to take off list if not." The 11-23 audit: to agents who never
answered, generic check-ins ("any houses around Kent that need real work?",
"any distressed or value-add properties…") got 3% replies over 1,712 sends,
area asks 2%; the day-2 nudge about their listing 11–15%.

- **The ladder:** first text, day 2 (names the street), then ONE last text
  at the first repeat (day 16 with `steps [2]`, `repeatEvery 14`,
  `maxRepeats 1`), then nothing. `maxRepeats` now stops the cold ladder
  (follow-up-sweep.js `capped`, as it already did the offer nudge); until
  now it only picked which rung said it was the last, and the texts ran on
  to day 58. The sweep passes `maxRepeats` to the rung so `repeatOf` marks it
  the last. After the ladder a cold agent hears only about a fresh listing
  of theirs (agent-pulse, `coldMaxUnanswered`), as before.
- **The last text** (shared/outreach-opener.js `COLD_LAST_RUNG_TEXTS`, picked
  by shared/standard-texts.js, never a generic check-in in its place):
  "Hey {first}, sorry for all the texts. Do you ever work with buyers who fix
  houses up? If not, happy to take you off my list." and three more like it,
  plus one with no name. No "investor" (carriers block it,
  shared/carrier-words.js), the yes/no question first so "yes" means they do,
  and never "I'll take you off": once sent that reads as their opt-out
  (shared/opt-out.js `promisesToStop`).
- **Their answer:** a plain no to it ("no", "nope", "not really", "please
  do", "take me off"…; `noToTakingYouOff`) when that text is the newest we
  sent them, inside 21 days (reply-agent.js `lastSentIsLastWord`), gets the
  STOP handling: silence, the opt-out tags, no model call. "No but I have one
  coming", "No worries" and "Yes" go to the model as any reply.
- **The agents whose ladder ran before this** get it once from a queue
  (ghl-broker/last-word.js, cursor `lastWord`, tick area "last-word"):
  `POST /api/outreach/last-word { contactIds, perDay, notBefore, dryRun }`
  (dryRun unless `dryRun: false`), `GET /api/outreach/last-word`,
  `POST /api/outreach/last-word/clear`. Workdays 9am–3pm Pacific, not on
  `autoSend.offDays`, from `notBefore`, 25 a tick up to `perDay` (default
  160, 10–400). Each is claimed as a `follow_up_sent` at step 999
  (`LAST_WORD_STEP`, `data.lastWord`) and started with `startProactive`
  (every machine guard: Stop, dead number, opt-out, one voice, the lane
  breaker, the spread). Someone who wrote back since is skipped. The ladder
  never sends a rung after it. Nothing queued, nothing happens.
- **Settings that go with it (live, 2026-11-24):**
  `conversationAi.parties.agent.followUp.ladders.outreach_nudge.maxRepeats`
  2 → 1; `outreachAutopilot.checkInEmail.enabled` → false (the check-in
  email only ever went to agents who never answered, every 14 days with the
  cold texts). The day-2 intro email stays.
- **Check:** `GET /api/outreach/last-word` (queued, today's count, started,
  skipped, the last results by contact id); replies by `outbound.lastWord`
  on the sent drafts; the lane breaker covers `outreach_nudge`.
