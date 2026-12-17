# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Real-estate wholesalers running "The Agent Method" — sending high-volume lowball cash offers on listed properties and building listing-agent relationships. Primary user is the operator (Matt, and now a small team, some on their first day) working inside GoHighLevel (GHL): the app's pages are embedded as GHL custom-menu iframes and every session arrives with a `?location_id=`. Secondary audience: the listing agents who receive the generated offer documents. (Inferred from repo + prior sessions; not re-confirmed this session.)

## Product Purpose

Generate professional cash-offer packages (offer PDF, scope of work, comps) in seconds, log every offer per agent contact, and track accepted offers through disposition (Deals board), buy luxury lots from owners to sell to builders (Luxury), and run the automatic texts behind both (Automation). Success = volume with credibility: ~10 offers/day, ~120 offers per contract, ~$15K assignment fee per deal.

## Operating Context

- Runs inside GHL iframes (wide desktop frames, ~1300–1600px); also opened straight to a page (`/deals`, `/luxury`, `/autopilot`…) from GHL menu links.
- One Vite/React SPA (`messaging-app/`) is the whole console, one shell with one list of pages (`src/app-nav.js`); Netlify deploy; backend is the `ghl-broker` service.
- Contacts, conversations, and custom fields live in GHL; the app deep-links back to GHL contact records.

## Capabilities and Constraints

- Working pages: Offers (houses through listing agents), Deals (under contract to closed, buyers, fees), Luxury (Sellers, Builders). New offer is a button. Under More: Buyers, Automation, Reports, Settings, and the side window for GoHighLevel.
- Offer documents are generated server-side and attached to GHL contact records.
- Desktop-first: users operate it inside GHL on desktop; mobile is a fallback, not a primary scene.
- Data volumes are modest (hundreds of offers, tens of deals) — tables, not virtualized grids.

## Product Principles

- Speed over ceremony: the operator does this dozens of times a day; fewer clicks beats more explanation.
- Scanability: Offers and Deals are worked as lists — dense rows, clear money figures, obvious status.
- Trust artifacts: anything an agent sees (offer PDFs) must look professional; internal UI can be utilitarian.
- Plain words: no page needs the history of the app to read it. One thing has one name everywhere (a buyer is never an investor on screen), and a page says only what someone can act on.
- One system: every page shares one visual language (see DESIGN.md).
