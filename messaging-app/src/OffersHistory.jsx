// OffersHistory.jsx — the Offers page: a plain list of every offer (Matt,
// 2026-12-30: "the only thing that helps is the ability to see/organize
// offers in list view"). Tabs by status, a filter by type, one search box,
// the rows. Which tab a row is in, its status word and its next step are
// decided in offer-place.js; its type comes with the row from the broker
// (shared/offer-type.js); OfferList.jsx draws them.
//
// Clicking a row opens the offer in its editor, over the list
// (OfferEditorSheet.jsx): see it, change it, send it, record what happened.
// Conversation, in the editor's header, opens the person's record with the
// thread and a reply box. The open offer is kept in `?offer=<id>`, so a link
// or a reload opens the same one. A deal's row goes to its deal.
//
// Nothing else is on the page. Until 2026-12-31 it also had a Needs you tab,
// a "We took another look" list, a split view with a rail, and hint text over
// every tab; what those were for is said on the row, or done by the app.
//
// Sellers (under More) mounts it too: its sellers (LuxuryDirectory.jsx), with
// every luxury offer as a plain searchable list behind "All luxury offers".

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { annotateCurrent, houseKey } from "@shared/current-offer.js";
import { effectiveStatus, toListOffer } from "@shared/offer-status.js";
import { OFFER_TYPES, OFFER_TYPE_LABEL, offerTypeOf } from "@shared/offer-type.js";
import {
  getLocationId, getOffer, getOfferBook, getSettings, ghlContactUrl, listOffers, promoteDeal, setOfferStatus, MAKE_CURRENT, requoteOffer,
} from "./api.js";
import SendModal from "./SendModal.jsx";
import { SellerDirectory } from "./LuxuryDirectory.jsx";
import { useOpenContact } from "./ContactLink.jsx";
import ContractModal from "./ContractModal.jsx";
import PsaModal from "./PsaModal.jsx";
import AssignmentModal from "./AssignmentModal.jsx";
import NetSheetModal from "./NetSheetModal.jsx";
import OfferPageModal from "./OfferPageModal.jsx";
import OfferDetailModal from "./OfferDetailModal.jsx";
import OfferEditorSheet from "./OfferEditorSheet.jsx";
import { offerKey, siblingsKey } from "./OfferPanel.jsx";
import { forget, forgetPrefix } from "./work-data.js";
import { onOfferChanged, onReplied, repliesHere } from "./offer-sync.js";
import { MAX_CONTACT_REREADS, applyLean, openBook } from "./offers-refresh.js";
import { bookIsQuiet, bookOpen, bookRead, keepBook, keptBook, lastOfferSave } from "./offers-book.js";
import { useLightPoll } from "./light-poll.js";
import { readOfferParam, readTableParams, writeOfferParam, writeTableParams } from "./offers-split.js";
import { ALL, TABS, askOf, matches, needsYou, offerDates, orderOf, placeOf, statusWord } from "./offer-place.js";
import { ListHead, OfferRow, PeopleFound } from "./OfferList.jsx";
import { starOf } from "./StarButton.jsx";
import { BTN, BTN_PRIMARY, EmptyState, ErrorBar, FilterChips, SearchInput, SkeletonRows, compareBy, passNoteLine } from "./ui.jsx";
import "./offers-list.css";

const PAGE = 50;

// What a click on each heading sorts by, and which way round it starts: money
// on the biggest, names A to Z, the newest date, the next step on the soonest.
// The date is the one the row shows in bold: sent when it went, made when it hasn't.
const STATUS_ORDER = ["needs_price", "check", "priced", "sent", "hot", "countered", "yes", "accepted", "deal", "no_response", "passed", "we_passed", "unavailable", "replaced"];
const dateOf = (o) => { const d = offerDates(o); return Date.parse(d.sent || d.made || "") || null; };
export const SORTS = {
  property: { natural: "asc", of: (l) => l.offer.address },
  date: { natural: "desc", of: (l) => dateOf(l.offer) },
  cash: { natural: "desc", of: (l) => Number(l.offer.cashAmount) || null },
  status: { natural: "asc", of: (l, ctx) => STATUS_ORDER.indexOf(statusWord(l.offer, ctx).key) },
  next: { natural: "asc", of: (l, ctx) => askOf(l.offer, ctx)?.since || Date.parse(l.offer.nextFollowUp?.at || "") || null },
};

const NOTHING = {
  negotiating: "Nobody has said yes or countered, and nothing is hot.",
  active: "No offer is out with anyone right now.",
  notsent: "Every offer you've priced has gone out.",
  done: "No offer has finished yet.",
  all: "No offers here yet.",
};

// All, and search results: what's still open first, then finished, deals and replaced ones.
const FOUND_ORDER = ["negotiating", "active", "notsent", "done"];
const foundRank = (place, o) => (place ? FOUND_ORDER.indexOf(place) : o.deal ? 4 : 5);
const byFound = (a, b) => foundRank(a.place, a.offer) - foundRank(b.place, b.offer) || String(b.offer.createdAt || "").localeCompare(String(a.offer.createdAt || ""));

// A ★ (StarButton.jsx: a star is Hot) puts the offer at the top of its tab,
// each tab's own order kept under it. A column you sort by wins over it.
const starred = (l) => (starOf(l.offer)?.on ? 1 : 0);
const starredFirst = (cmp) => (a, b) => starred(b) - starred(a) || cmp(a, b);

const NO_TYPE = "all";   // the type filter's "every type" chip
const urlSlice = () => readTableParams(typeof window !== "undefined" ? window.location.search : "");
const samePerson = (a, b) => (a.contactId ? a.contactId === b.contactId : !b.contactId && (a.contactName || "") === (b.contactName || ""));

/**
 * <OffersHistory … />
 *   only          narrows the book (Sellers: shared/asset-type.js isLuxuryLot). Offers passes none
 *   needs, heldReplies   GHL's Needs Matt list (api.js getNeedsMatt; OfferApp reads it once):
 *                 only so a row can say in words what its agent is waiting for
 *   sellerView, leads, owners, ownersMore, reloadSellers   the Sellers page
 *   initialOffers a book handed in (the tests' static render); the page loads its own
 */
export default function OffersHistory({ sellerView = false, leads = [], owners = [], ownersMore = 0, reloadSellers = null, onNew = null, onDeal, settings: appSettings = null, only = null,
  needs = [], heldReplies = [], initialOffers = null }) {
  const contacts = useOpenContact();
  const [allLuxury, setAllLuxury] = useState(false);
  // The book this page had the last time it was open, if any: shown at once (offers-book.js).
  const [offers, setOffers] = useState(() => initialOffers || keptBook(getLocationId()));
  // The offer a link names (?offer=): opened in the editor once, when the book is here.
  const [linkId, setLinkId] = useState(() => (typeof window !== "undefined" ? readOfferParam() : null));
  const [error, setError] = useState("");
  // A pass that left the agent's GHL card where it was: which house holds it.
  const [cardNote, setCardNote] = useState("");
  const [selected, setSelected] = useState(null); // the OPEN offer, hydrated (see openDetail)
  const [opening, setOpening] = useState(null);   // offer id being hydrated
  const [sending, setSending] = useState(null);
  const [psaing, setPsaing] = useState(null);
  const [contracting, setContracting] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const [netSheeting, setNetSheeting] = useState(null);
  const [offerPaging, setOfferPaging] = useState(null);
  // The full editor, over the list rather than in place of it: { offer }.
  const [sheet, setSheet] = useState(null);
  const [ownSettings, setOwnSettings] = useState(null); // only when the app handed none in
  const settings = appSettings || ownSettings;
  const [slice] = useState(urlSlice);
  const [q, setQ] = useState(slice.q);
  // null until you pick one: the page opens on Negotiating, or on the first tab
  // with anything in it. A tab in the URL wins, so a reload or Back keeps your place.
  const [tab, setTab] = useState(slice.tab);
  // Agent, Direct to seller or Luxury; null is every type. Kept in ?type=.
  const [type, setType] = useState(slice.type);
  const [sort, setSort] = useState(null);   // null: the tab's own order
  const [pageSize, setPageSize] = useState(PAGE);
  const [statusBusy, setStatusBusy] = useState(null);
  const [promoting, setPromoting] = useState(null);
  const [requoting, setRequoting] = useState(false);
  const [answered, setAnswered] = useState(repliesHere);   // who you just replied to: their row is settled (offer-sync.js)

  /* ---------- the book, each row in its tab ---------- */

  const ctx = { now: Date.now(), settings };
  // Every row told whether it is its house's current offer, what its agent is
  // waiting for, its tab and its type. Derived, not stored, so a status
  // patched into `offers` re-reads.
  const book = useMemo(() => {
    if (!offers) return null;
    const scoped = annotateCurrent(typeof only === "function" ? offers.filter(only) : offers);
    const { rows } = needsYou(scoped, needs, heldReplies, { replied: answered, now: ctx.now });
    // The type comes with the row; a row patched in before its next read is worked out here.
    const lines = rows.map((offer) => ({ key: offer.id, offer, place: placeOf(offer, ctx), type: offer.type || offerTypeOf(offer) }));
    const of = (place) => lines.filter((l) => l.place === place).sort(starredFirst((a, b) => orderOf(place, ctx)(a.offer, b.offer)));
    return { rows, lines, negotiating: of("negotiating"), active: of("active"), notsent: of("notsent"), done: of("done"), all: lines.slice().sort(byFound) };
  }, [offers, needs, heldReplies, answered, only, settings]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (offers && !initialOffers) keepBook(getLocationId(), offers);
  }, [offers]);   // eslint-disable-line react-hooks/exhaustive-deps

  const needle = q.trim();
  const typed = (lines) => (type ? lines.filter((l) => l.type === type) : lines);
  const view = sellerView ? ALL.key : tab || (book && TABS.find((t) => typed(book[t.key]).length)?.key) || TABS[0].key;
  // What the tab (or the search) holds before the type filter: the type chips count from it.
  const inView = useMemo(() => {
    if (!book) return [];
    return needle ? book.lines.filter((l) => matches(l.offer, needle)).sort(byFound) : book[view];
  }, [book, needle, view]);
  const listed = useMemo(() => {
    const lines = typed(inView);
    return sort ? lines.slice().sort(compareBy(sort.key, sort.dir, (l) => SORTS[sort.key].of(l, ctx))) : lines;
  }, [inView, type, sort]);   // eslint-disable-line react-hooks/exhaustive-deps

  function pickTab(key) { setQ(""); setTab(key); setSort(null); }
  // A type chip narrows the tab you are looking at: it stays put, even when it
  // was the one the page chose for you and the type has nothing on it.
  function pickType(key) { if (!tab && !needle) setTab(view); setType(key === NO_TYPE ? null : key); }
  const onSort = (key) => setSort((s) => {
    const { natural } = SORTS[key];
    if (s?.key !== key) return { key, dir: natural };
    return s.dir === natural ? { key, dir: natural === "asc" ? "desc" : "asc" } : null;
  });
  useEffect(() => { setPageSize(PAGE); }, [needle, view, type, sort]);
  useEffect(() => { if (!sellerView) writeTableParams({ tab, type, q }); }, [tab, type, q]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- keeping the rows fresh ---------- */

  // One person's rows again, with what's next: after a send, a status, a Stop
  // or a pace from the pane. The list keeps everything else.
  async function refreshContact(contactId) {
    if (!contactId) return;
    try {
      const rows = await listOffers({ contactId, lean: true, next: true, limit: 50 });
      const byId = new Map((rows || []).map((o) => [o.id, o]));
      setOffers((list) => {
        const had = new Set((list || []).map((o) => o.id));
        // A row started in another window joins the list; a stray draft the
        // editor folded into the house's row leaves it (offer-sync.js).
        const added = [...byId.values()].filter((o) => !had.has(o.id));
        const kept = (list || []).filter((o) => o.contactId !== contactId || byId.has(o.id) || o.status !== "draft");
        return [...added, ...kept.map((o) => (byId.has(o.id) ? { ...byId.get(o.id), lastActivity: o.lastActivity } : o))];
      });
    } catch { /* the row says "Updating…" until then */ }
  }
  // Every few minutes while the tab shows, the light re-read (offers-
  // refresh.js): what the bot changed shows without a reload, and the next
  // step is re-read for the few agents whose rows moved, one at a time.
  const offersRef = useRef(null);
  offersRef.current = offers;
  const refreshRef = useRef(refreshContact);
  refreshRef.current = refreshContact;
  // Every offer for the location, as lean rows (~1KB each, so the whole book
  // fits). A fat field is fetched on demand by hydrate(). Two reads at once,
  // whichever lands first is shown (offers-refresh.js openBook): the rows as
  // they are now, and the broker's kept answer with each row's next step.
  // Back on the page within a minute of a read, nothing is read at all.
  useEffect(() => {
    if (initialOffers) return undefined;
    bookOpen(true);
    let live = true;
    if (!bookIsQuiet(getLocationId())) {
      openBook({
        get: () => offersRef.current,
        put: (rows) => { offersRef.current = rows; setOffers(rows); },
        readRows: () => listOffers({ limit: 2000, lean: true }),
        readBook: getOfferBook,
        reread: (contactId) => refreshRef.current(contactId),
        savedAt: lastOfferSave,
        onRead: () => bookRead(getLocationId()),
        alive: () => live,
      }).catch((e) => { if (live) setError(e.message); });
    }
    return () => { live = false; bookOpen(false); };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useLightPoll(async () => {
    const base = offersRef.current;
    if (!base) return;
    const fresh = await listOffers({ limit: 2000, lean: true });
    if (!Array.isArray(fresh)) return;
    // Matt changed something while it was out: this read is older (applyLean).
    const merged = applyLean(base, offersRef.current, fresh);
    if (!merged) return;
    setOffers(merged.rows);
    for (const c of merged.contacts.slice(0, MAX_CONTACT_REREADS)) await refreshRef.current(c);
  }, { enabled: offers !== null });

  // An offer saved or deleted anywhere (the editor in this window or another)
  // lands in its agent's rows as it happens.
  useEffect(() => onOfferChanged((msg) => {
    if (msg.deleted) setOffers((list) => list && list.filter((o) => o.id !== msg.id));
    // A send announces the offer alone: its row here knows whose it is.
    const whose = msg.contactId || offersRef.current?.find((o) => o.id === msg.id)?.contactId;
    if (whose) refreshRef.current(whose);
  }), []);
  // A reply sent or dismissed, here or in the window beside GHL: their row
  // stops saying it waits on one (offer-place.js needsYou), and is re-read.
  useEffect(() => onReplied((contactId) => { setAnswered(repliesHere()); refreshRef.current(contactId); }), []);

  // One patcher for every copy of an offer we're holding. The list keeps the
  // lean row it was loaded with; whatever is open keeps the whole document.
  function patchOffer(updated) {
    if (!updated) return;
    // The person's record reads its own copies (work-data.js): they're stale now.
    forget(offerKey(updated.id), siblingsKey(updated.contactId));
    forgetPrefix(`timeline:${updated.contactId}:`);
    const patch = (o) => (o && o.id === updated.id ? updated : o);
    // The per-request columns aren't on the document: keep the row's type and
    // the agent's last activity, and say the schedule is being updated rather
    // than show one worked out for the old status.
    setOffers((list) => (list || []).map((o) => (o.id === updated.id
      ? { ...toListOffer(updated), type: o.type, lastActivity: o.lastActivity, floatedAt: o.floatedAt,
          nextFollowUp: o.nextFollowUp && effectiveStatus(o) !== effectiveStatus(updated) ? { stale: true } : o.nextFollowUp }
      : o)));
    setSelected(patch);
    setSending(patch);
    setContracting(patch);
    setAssigning(patch);
    setNetSheeting(patch);
  }

  // The rows are the lean projection. Anything that reads a fat field (the
  // popout, the editor, every generator) takes the real document. A bare { id }
  // is a stub too: without createdAt the editor would restore an empty form.
  async function hydrate(o) {
    if (!o?.id || (!o.listOnly && o.createdAt)) return o;
    return (await getOffer(o.id)) || o;
  }
  // Fetch first, then hand over. The row marks itself busy meanwhile, so a
  // slow fetch reads as loading, not as a dead click.
  async function openWith(o, use) {
    if (opening) return;
    setOpening(o.id);
    try { use(await hydrate(o)); }
    catch (e) { setError(e.message); }
    setOpening(null);
  }
  const openDetail = (o) => openWith(o, setSelected);
  // The editor, over the list. The address names the offer while it is open.
  const showSheet = (offer) => { setSheet({ offer }); writeOfferParam(offer?.id || null); };
  const closeSheet = () => { setSheet(null); writeOfferParam(null); };
  const openEdit = (o) => openWith(o, showSheet);

  // A link that names an offer (?offer=, from a person's record, Automation or
  // an old split-view link): its editor opens once the book is here. One that
  // isn't in the book is read by id; one that no longer exists is let go of.
  useEffect(() => {
    if (!linkId || !book) return;
    const id = linkId;
    setLinkId(null);
    const row = book.rows.find((o) => o.id === id);
    if (row) openEdit(row);
    else getOffer(id).then((full) => { if (full) showSheet(full); else writeOfferParam(null); }).catch(() => writeOfferParam(null));
  }, [book, linkId]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Promote an accepted offer into an active deal, then jump to Deals.
  async function promote(o) {
    if (promoting) return;
    setPromoting(o.id);
    try {
      const r = await promoteDeal(o.id);
      patchOffer(r.offer);
      // Onto the new deal, to confirm its fee, dates and kind.
      onDeal?.(r.offer || o, { fresh: true, warnings: r.warnings || [] });
    } catch (e) {
      if (e.status === 409) onDeal?.(o); // already a deal: just go there
      else setError(e.message);
    }
    setPromoting(null);
  }

  // Record an outcome from Details. "accepted" promotes server-side and comes
  // back flagged, so the one action lands you on the deal it just created.
  async function changeStatus(o, status) {
    if (statusBusy) return;
    setStatusBusy(o.id);
    setError("");
    setCardNote("");
    try {
      const r = await setOfferStatus(o.id, status);
      setCardNote([r.card?.text, passNoteLine(r)].filter(Boolean).join(" "));
      // A pin moves: the server cleared it on this row's siblings, so do the
      // same to our copies before the row itself lands.
      if (status === MAKE_CURRENT && r.offer) {
        const k = `${r.offer.contactId}|${houseKey(r.offer.address || "")}`;
        setOffers((list) => (list || []).map((x) => (x.id !== r.offer.id && x.pin && `${x.contactId}|${houseKey(x.address || "")}` === k ? { ...x, pin: undefined } : x)));
      }
      patchOffer(r.offer);
      // Leaving the popout open over Deals would strand you on top of the
      // thing you just landed on.
      if (r.promoted) { setSelected(null); onDeal?.(r.offer || o, { fresh: true, warnings: r.warnings || [] }); }
    } catch (e) { setError(e.message); }
    setStatusBusy(null);
  }

  // "Re-quote at 400K" from the held-paper banner: re-priced in place, sent
  // by nobody. Send is the next press.
  async function requote(o, amount) {
    if (!o?.id || requoting) return;
    setRequoting(true);
    setError("");
    try { patchOffer((await requoteOffer(o.id, amount)).offer); } catch (e) { setError(e.message); }
    setRequoting(false);
  }

  // A live send appends to offer.sends and can advance the status. The server
  // returns those as loose fields, not a whole offer, so they merge onto the
  // copies we hold, keyed by the id the caller passes.
  function handleSent(id, sends, fields) {
    const patch = (o) => (o && o.id === id ? { ...o, sends, ...(fields || {}) } : o);
    setOffers((list) => (list || []).map(patch));
    setSelected(patch);
    setSending(patch);
  }

  // The documents' prefills (buyer entity, names, commission) come from
  // settings; read them when the app couldn't.
  const withSettings = (open) => (offer) => {
    open(offer);
    if (!settings) getSettings().then(setOwnSettings).catch(() => {});
  };

  if (error && !offers) return <ErrorBar>{error}</ErrorBar>;
  if (!offers) return <SkeletonRows cols={4} rows={8} />;

  /* ---------- opening things ---------- */

  // A row opens its offer; a deal's row (All and search list them) goes to the deal.
  const openRow = (o) => (o.deal && onDeal ? onDeal(o) : openEdit(o));
  const openPerson = (id, name, party = "agent") => {
    if (contacts?.open) contacts.open(id, { party, name });
    else window.open(ghlContactUrl(id), "_blank", "noreferrer");
  };
  const startOffer = () => {
    const address = /^\d/.test(needle) ? needle : "";
    if (contacts?.newOffer) contacts.newOffer({ address });
    else onNew?.("");
  };

  // The windows over the list (the editor, and Details with Send and the generators).
  const modals = (
    <>
      {selected && (
        <OfferDetailModal offer={selected}
          // The agent's other offers, newest first and unfiltered: the popout
          // is where you go to see the whole relationship.
          siblings={(sellerView ? book.rows : annotateCurrent(offers)).filter((o) => samePerson(o, selected))}
          onSelect={openDetail}
          onClose={() => setSelected(null)}
          onEdit={(o) => { setSelected(null); showSheet(o); }}
          onSend={(o) => setSending(o)}
          onPsa={withSettings(setPsaing)}
          onContract={withSettings(setContracting)}
          onAssignment={withSettings(setAssigning)}
          onNetSheet={withSettings(setNetSheeting)}
          onOfferPage={(o) => setOfferPaging(o)}
          onPromote={(o) => { setSelected(null); promote(o); }}
          onStatus={changeStatus}
          onRequote={requote} requoting={requoting}
          onUpdated={patchOffer}
          statusBusy={statusBusy === selected.id} settings={settings}
          onDealNav={onDeal} />
      )}
      {sending && <SendModal offer={sending} onClose={() => setSending(null)} onSent={handleSent} />}
      {offerPaging && <OfferPageModal offer={offerPaging} onClose={() => setOfferPaging(null)} />}
      {psaing && <PsaModal offer={psaing} settings={settings} onClose={() => setPsaing(null)} onGenerated={patchOffer} />}
      {contracting && <ContractModal offer={contracting} settings={settings} onClose={() => setContracting(null)} onGenerated={patchOffer} />}
      {assigning && <AssignmentModal offer={assigning} settings={settings} onClose={() => setAssigning(null)} onGenerated={patchOffer} />}
      {netSheeting && <NetSheetModal offer={netSheeting} settings={settings} onClose={() => setNetSheeting(null)} onGenerated={patchOffer} />}
      {sheet && (
        // Each save lands in the agent's rows as it's typed (the listener
        // above re-reads them), so closing only has to put the list back.
        <OfferEditorSheet offer={sheet.offer} settings={settings} contactId={sheet.offer?.contactId || sheet.contactId || null} address={sheet.address || ""}
          onClose={closeSheet}
          onSaved={() => {}}
          onOpenOffer={showSheet}
          onConversation={contacts?.open ? (id, name) => openPerson(id, name, null) : null}
          onDeal={() => { closeSheet(); onDeal?.(); }} />
      )}
    </>
  );
  const notes = (
    <>
      {error && <div className="mb-3"><ErrorBar>{error}</ErrorBar></div>}
      {cardNote && <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{cardNote}</div>}
    </>
  );

  if (sellerView && !allLuxury) {
    return (
      <>
        {error && <ErrorBar>{error}</ErrorBar>}
        <SellerDirectory leads={leads} offers={book.rows} owners={owners} more={ownersMore} reload={reloadSellers}
          onOpen={openDetail} onNew={onNew} opening={opening} onAdvanced={() => setAllLuxury(true)} />
        {modals}
      </>
    );
  }

  /* ---------- the list ---------- */

  const tabbed = !needle;
  const listLabel = needle ? "Offers found" : sellerView ? "All luxury offers" : [...TABS, ALL].find((t) => t.key === view).label;
  const typeOptions = [
    { key: NO_TYPE, label: "All", count: inView.length },
    ...OFFER_TYPES.map((key) => ({ key, label: OFFER_TYPE_LABEL[key], count: inView.filter((l) => l.type === key).length })),
  ];
  return (
    <>
      <div className="sf-bar">
        {sellerView
          ? <button type="button" className={BTN} onClick={() => { setAllLuxury(false); setQ(""); }}><ChevronLeft size={13} aria-hidden="true" /> Sellers</button>
          : (
            <div className="sf-tabs" role="group" aria-label="Status">
              {TABS.map((t) => (
                <button type="button" key={t.key} aria-pressed={tabbed && view === t.key} title={t.hint} onClick={() => pickTab(t.key)}>
                  {t.label} <b>{typed(book[t.key]).length}</b>
                </button>
              ))}
              <button type="button" aria-pressed={tabbed && view === ALL.key} title={ALL.hint} onClick={() => pickTab(ALL.key)}>{ALL.label}</button>
            </div>
          )}
        <SearchInput value={q} onChange={setQ} className="sf-search" placeholder="Search address or person" label="Search address or person" />
      </div>
      {!sellerView && (
        <div className="sf-types">
          <span id="sf-type-label">Type</span>
          <FilterChips value={type || NO_TYPE} onChange={pickType} options={typeOptions} label="Offer type" />
        </div>
      )}
      {notes}
      {needle && listed.length > 0 && <p className="sf-hint" role="status"><b>{listed.length} result{listed.length === 1 ? "" : "s"} for “{needle}”</b>, finished offers and deals included.</p>}

      {listed.length > 0 ? (
        <div className="sf-list sf-offers">
          <ListHead sort={sort} onSort={onSort} />
          <ul aria-label={listLabel}>
            {listed.slice(0, pageSize).map((l) => (
              <OfferRow key={l.key} offer={l.offer} type={sellerView ? null : l.type} ctx={ctx} busy={opening === l.key} onOpen={() => openRow(l.offer)}
                onStar={changeStatus} starBusy={statusBusy === l.offer.id} />
            ))}
          </ul>
          {listed.length > pageSize && <button type="button" className="sf-more" onClick={() => setPageSize(pageSize + PAGE)}>Show more · {pageSize} of {listed.length}</button>}
        </div>
      ) : !needle && (
        <EmptyState action={type && inView.length > 0 && <button type="button" className={BTN} onClick={() => setType(null)}>Show every type</button>}>
          <span className="text-slate-600">{!offers.length ? "No offers yet. Press New offer to make the first one."
            : type ? `No ${OFFER_TYPE_LABEL[type]} offer here.` : NOTHING[view]}</span>
        </EmptyState>
      )}

      {needle && listed.length === 0 && (
        <EmptyState action={onNew && <button type="button" className={BTN_PRIMARY} onClick={startOffer}>New offer</button>}>
          <span className="text-slate-600">No offer matches “{needle}”.</span>
        </EmptyState>
      )}
      {needle.length >= 2 && <PeopleFound q={needle} onOpen={(c) => openPerson(c.id, c.name, null)} />}
      {modals}
    </>
  );
}
