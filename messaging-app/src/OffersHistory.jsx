// OffersHistory.jsx — the Offers page, where the day is worked: what needs a
// person, then every other offer by how far along it is. One list under four
// tabs, one search box over everything. Which tab a row is in, its status word
// and its next step are decided in offer-place.js; OfferList.jsx draws them.
//
// Clicking an offer opens the split (2026-10-01, Matt: the offer and the
// person were "2-3 separate pages"): the list shrinks to a rail of the rows
// it was showing, and the offer is worked in the same pane everywhere: the
// offer on the left, the conversation and a reply box on the right
// (OfferPane.jsx). The row above them is the one way to move: Back to list
// (Esc), and the arrows (K and J) through the rail's rows. Details opens the
// full offer window. The open offer is kept in `?offer=<id>`.
//
// Luxury mounts it too: its sellers (LuxuryDirectory.jsx), with every luxury
// offer as a plain searchable list behind "All luxury offers".

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { annotateCurrent, houseKey } from "@shared/current-offer.js";
import { effectiveStatus, toListOffer } from "@shared/offer-status.js";
import {
  getLocationId, getOffer, getOfferBook, getSettings, ghlContactUrl, listOffers, promoteDeal, setOfferStatus, MAKE_CURRENT, requoteOffer,
} from "./api.js";
import SendModal from "./SendModal.jsx";
import AnotherLook from "./AnotherLook.jsx";
import { SellerDirectory } from "./LuxuryDirectory.jsx";
import { useOpenContact } from "./ContactLink.jsx";
import ContractModal from "./ContractModal.jsx";
import PsaModal from "./PsaModal.jsx";
import AssignmentModal from "./AssignmentModal.jsx";
import NetSheetModal from "./NetSheetModal.jsx";
import OfferPageModal from "./OfferPageModal.jsx";
import OfferDetailModal from "./OfferDetailModal.jsx";
import OfferRail from "./OfferRail.jsx";
import OfferPane from "./OfferPane.jsx";
import OfferEditorSheet from "./OfferEditorSheet.jsx";
import { REPLY_BOX_ID } from "./ConversationPanel.jsx";
import { runPaneKey } from "./PaneParts.jsx";
import { offerKey, siblingsKey } from "./OfferPanel.jsx";
import { forget, forgetPrefix } from "./work-data.js";
import { onOfferChanged, onReplied, repliesHere } from "./offer-sync.js";
import { MAX_CONTACT_REREADS, applyLean, openBook } from "./offers-refresh.js";
import { bookIsQuiet, bookOpen, bookRead, keepBook, keptBook, lastOfferSave } from "./offers-book.js";
import { useLightPoll } from "./light-poll.js";
import { opensInSplit, railStep, readOfferParam, readTableParams, splitKey, writeOfferParam, writeTableParams } from "./offers-split.js";
import { ALL, FRESH_DAYS, TABS, askOf, byNeed, isRecent, matches, needsYou, negotiating, orderOf, placeOf, statusWord } from "./offer-place.js";
import { ListHead, OfferRow, PeopleFound, PersonRow } from "./OfferList.jsx";
import { starOf } from "./StarButton.jsx";
import { BTN, BTN_PRIMARY, EmptyState, ErrorBar, SearchInput, SkeletonRows, compareBy, passNoteLine } from "./ui.jsx";
import "./offers-list.css";

const PAGE = 50;

// What a click on each heading sorts by, and which way round it starts: money
// on the biggest, names A to Z, the next step on the soonest.
const STATUS_ORDER = ["needs_price", "check", "priced", "sent", "hot", "countered", "accepted", "deal", "no_response", "passed", "we_passed", "unavailable", "replaced"];
const SORTS = {
  property: { natural: "asc", of: (l) => l.offer?.address || l.person?.name },
  cash: { natural: "desc", of: (l) => Number(l.offer?.cashAmount) || null },
  status: { natural: "asc", of: (l, ctx) => (l.offer ? STATUS_ORDER.indexOf(statusWord(l.offer, ctx).key) : null) },
  next: { natural: "asc", of: (l) => l.ask?.since || Date.parse(l.offer?.nextFollowUp?.at || "") || null },
};

const NOTHING = {
  needs: ["Nothing needs you right now.", "active", "See active offers"],
  negotiating: ["No offer is hot or countered right now.", "active", "See active offers"],
  notsent: ["Every offer you've priced has gone out."],
  active: ["No offer is out with an agent right now.", "notsent", "See what isn't sent yet"],
  done: ["No offer has finished yet."],
  all: ["No offers here yet."],
};

// Search results: what's still open first, then finished, deals and replaced ones.
const FOUND_ORDER = ["needs", "negotiating", "active", "notsent", "done"];
const foundRank = (place, o) => (place ? FOUND_ORDER.indexOf(place) : o.deal ? 4 : 5);

// A ★ (StarButton.jsx: a star is Hot) puts the offer at the top of its tab,
// each tab's own order kept under it. A column you sort by wins over it.
const starred = (l) => (l.offer && starOf(l.offer)?.on ? 1 : 0);
const starredFirst = (cmp) => (a, b) => starred(b) - starred(a) || cmp(a, b);

const urlSlice = () => readTableParams(typeof window !== "undefined" ? window.location.search : "");
const samePerson = (a, b) => (a.contactId ? a.contactId === b.contactId : !b.contactId && (a.contactName || "") === (b.contactName || ""));

/**
 * <OffersHistory … />
 *   only          narrows the book to one lane (shared/asset-type.js isLuxuryLot)
 *   needs, heldReplies   who is waiting on a person (api.js getNeedsMatt; OfferApp reads it once)
 *   onBook(offers) the book as read, each time it changes: the header counts its
 *                 Offers chip from it the way Needs you does (offer-place.js
 *                 offersNeedCount), and keeps it after the page closes
 *   focusNeeds    opens Needs you once (the header's chip was pressed)
 *   sellerView, leads, owners, ownersMore, reloadSellers   the Luxury page's sellers
 *   initialOffers a book handed in (the tests' static render); the page loads its own
 */
export default function OffersHistory({ sellerView = false, leads = [], owners = [], ownersMore = 0, reloadSellers = null, onNew = null, onDeal, settings: appSettings = null, only = null,
  needs = [], heldReplies = [], onBook = null, focusNeeds = false, onNeedsFocused = null, initialOffers = null }) {
  const contacts = useOpenContact();
  const [allLuxury, setAllLuxury] = useState(false);
  // The book this page had the last time it was open, if any: shown at once (offers-book.js).
  const [offers, setOffers] = useState(() => initialOffers || keptBook(getLocationId()));
  // The split: the offer open beside the rail, and the rail's rows: the
  // list's order, frozen when it opened so recording an outcome doesn't
  // renumber it under you.
  const [openId, setOpenId] = useState(() => (typeof window !== "undefined" ? readOfferParam() : null));
  const [railIds, setRailIds] = useState(null);
  const [closedId, setClosedId] = useState(null);   // scroll back to it in the list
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
  // The full editor, over the list rather than in place of it: { offer } to
  // edit one, { offer: null, contactId, address } to start one.
  const [sheet, setSheet] = useState(null);
  const [ownSettings, setOwnSettings] = useState(null); // only when the app handed none in
  const settings = appSettings || ownSettings;
  const [slice] = useState(urlSlice);
  const [q, setQ] = useState(slice.q);
  // null until you pick one: the page opens on Needs you, then Negotiating, then Active when
  // nothing does. A tab in the URL wins, so a reload or Back keeps your place.
  const [tab, setTab] = useState(slice.tab);
  const [older, setOlder] = useState(slice.older);
  const [sort, setSort] = useState(null);   // null: the tab's own order
  const [pageSize, setPageSize] = useState(PAGE);
  const [statusBusy, setStatusBusy] = useState(null);
  const [promoting, setPromoting] = useState(null);
  const [requoting, setRequoting] = useState(false);
  const [answered, setAnswered] = useState(repliesHere);   // who you just replied to: their row is settled (offer-sync.js)

  /* ---------- the book, each row in its tab ---------- */

  const ctx = { now: Date.now(), settings };
  // Every row told whether it is its house's current offer, and what a person
  // owes on it. Derived, not stored, so a status patched into `offers` re-reads.
  const book = useMemo(() => {
    if (!offers) return null;
    const scoped = annotateCurrent(typeof only === "function" ? offers.filter(only) : offers);
    const { rows, people } = needsYou(scoped, needs, heldReplies, { replied: answered, now: ctx.now });
    const lines = rows.map((offer) => ({ key: offer.id, offer, place: placeOf(offer, ctx), ask: askOf(offer, ctx) }));
    const asks = people.map((person) => ({ key: `p:${person.contactId}`, person, place: "needs", ask: person.ask }));
    const of = (place) => lines.filter((l) => l.place === place).sort(starredFirst((a, b) => orderOf(place, ctx)(a.offer, b.offer)));
    const drafts = of("notsent");
    return {
      rows, lines, asks,
      needs: [...lines.filter((l) => l.place === "needs"), ...asks].sort(starredFirst((a, b) => byNeed(a.ask, b.ask))),
      notsent: drafts.filter((l) => isRecent(l.offer, ctx)), older: drafts.filter((l) => !isRecent(l.offer, ctx)),
      // Every hot or countered offer, the ones on Needs you too.
      negotiating: lines.filter((l) => negotiating(l.offer)).sort(starredFirst((a, b) => orderOf("negotiating", ctx)(a.offer, b.offer))),
      active: of("active"), done: of("done"),
    };
  }, [offers, needs, heldReplies, answered, only, settings]);   // eslint-disable-line react-hooks/exhaustive-deps

  const needsCount = book ? book.needs.length : null;
  useEffect(() => {
    if (!offers) return;
    onBook?.(offers);
    if (!initialOffers) keepBook(getLocationId(), offers);
  }, [offers]);   // eslint-disable-line react-hooks/exhaustive-deps

  const needle = q.trim();
  const view = sellerView ? ALL.key : tab || (needsCount !== 0 ? "needs" : book?.negotiating.length ? "negotiating" : "active");
  const listed = useMemo(() => {
    if (!book) return [];
    let lines;
    if (needle || view === ALL.key) {
      const low = needle.toLowerCase();
      const people = needle ? book.asks.filter(({ person: p }) => [p.name, p.address].some((v) => (v || "").toLowerCase().includes(low))) : [];
      lines = [...people, ...book.lines.filter((l) => matches(l.offer, needle))
        .sort((a, b) => foundRank(a.place, a.offer) - foundRank(b.place, b.offer) || String(b.offer.createdAt || "").localeCompare(String(a.offer.createdAt || "")))];
    } else lines = view === "notsent" && older ? [...book.notsent, ...book.older] : book[view];
    return sort ? lines.slice().sort(compareBy(sort.key, sort.dir, (l) => SORTS[sort.key].of(l, ctx))) : lines;
  }, [book, needle, view, older, sort]);   // eslint-disable-line react-hooks/exhaustive-deps
  // The rail walks offers; a line about a person opens their record instead.
  const listedIds = listed.filter((l) => l.offer).map((l) => l.key);

  function pickTab(key) { setQ(""); setTab(key); setOlder(false); setSort(null); }
  const onSort = (key) => setSort((s) => {
    const { natural } = SORTS[key];
    if (s?.key !== key) return { key, dir: natural };
    return s.dir === natural ? { key, dir: natural === "asc" ? "desc" : "asc" } : null;
  });
  useEffect(() => { setPageSize(PAGE); }, [needle, view, sort]);
  useEffect(() => { writeTableParams({ tab: sellerView ? null : tab, q }); }, [tab, q]);   // eslint-disable-line react-hooks/exhaustive-deps

  // "Needs you · N" in the header: this page, on that tab.
  useEffect(() => {
    if (!focusNeeds) return;
    pickTab("needs");
    setOpenId(null); setRailIds(null); writeOfferParam(null);
    onNeedsFocused?.();
  }, [focusNeeds]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- the split ---------- */

  // Opened from a link (?offer=): once the book is here, show the tab that
  // offer is in and freeze the rail. One that no longer exists is let go of.
  useEffect(() => {
    if (!openId || !book || railIds !== null) return;
    const line = book.lines.find((l) => l.key === openId);
    if (!line) { setOpenId(null); writeOfferParam(null); return; }
    const key = line.place || ALL.key;
    if (!listedIds.includes(openId) && !sellerView && (needle || view !== key || (key === "notsent" && !older))) {
      setQ(""); setSort(null); setTab(key); setOlder(key === "notsent");
      return;
    }
    setRailIds(listedIds);
  }, [book, openId, railIds, listed]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Who needs a person is read after the book, so a link opened before that
  // knew only some of Needs you ("offer 2 of 10"). Once, when it arrives and
  // you haven't moved: which tab, and the rail, again.
  const linked = useRef(Boolean(openId));
  useEffect(() => {
    if (!linked.current || !(needs.length || heldReplies.length)) return;
    linked.current = false;
    setRailIds(null);
  }, [needs, heldReplies]);
  // Back in the list: the row you left from, in view.
  useEffect(() => {
    if (!closedId || openId) return;
    try { document.querySelector(`[data-offer-row="${CSS.escape(closedId)}"]`)?.scrollIntoView({ block: "center" }); } catch { /* old browser */ }
  }, [closedId, openId]);

  // The split's keys (offers-split.js splitKey). Read through a ref: the rail
  // and the open offer are worked out below the early returns.
  const splitNav = useRef(null);
  useEffect(() => {
    function onKey(e) {
      const nav = splitNav.current;
      if (!nav) return;
      const intent = splitKey(e, { blocked: nav.blocked });
      if (!intent) return;
      e.preventDefault();
      if (intent === "next") nav.go(1);
      else if (intent === "prev") nav.go(-1);
      else if (intent === "close") nav.close();
      else runPaneKey(intent);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // "Reply" on a row: the cursor lands in the box once the conversation has
  // loaded, unless you've started on something else by then.
  const [replyTo, setReplyTo] = useState(null);
  useEffect(() => {
    if (!replyTo) return undefined;
    let tries = 0;
    const timer = setInterval(() => {
      const box = document.getElementById(REPLY_BOX_ID);
      if (!box && ++tries < 60) return;
      const idle = !document.activeElement || document.activeElement === document.body;
      if (box && idle) box.focus();
      setReplyTo(null);
    }, 150);
    return () => clearInterval(timer);
  }, [replyTo]);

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
  // A reply sent or dismissed, here or in the window beside GHL: their line
  // leaves Needs you now (offer-place.js needsYou), and their rows are re-read.
  useEffect(() => onReplied((contactId) => { setAnswered(repliesHere()); refreshRef.current(contactId); }), []);

  // One patcher for every copy of an offer we're holding. The list keeps the
  // lean row it was loaded with; whatever is open keeps the whole document.
  function patchOffer(updated) {
    if (!updated) return;
    // The split's pane reads its own copies (work-data.js): they're stale now.
    forget(offerKey(updated.id), siblingsKey(updated.contactId));
    forgetPrefix(`timeline:${updated.contactId}:`);
    const patch = (o) => (o && o.id === updated.id ? updated : o);
    // The per-request columns aren't on the document: keep the agent's last
    // activity, and say the schedule is being updated rather than show one
    // worked out for the old status.
    setOffers((list) => (list || []).map((o) => (o.id === updated.id
      ? { ...toListOffer(updated), lastActivity: o.lastActivity, floatedAt: o.floatedAt,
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
  const openEdit = (o) => openWith(o, (full) => setSheet({ offer: full }));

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

  const byId = new Map(book.rows.map((o) => [o.id, o]));
  const openOffer = openId ? byId.get(openId) || null : null;
  // Frozen at open: recording an outcome moves that offer to another tab, and
  // a rail that re-read itself would renumber under you and skip the next one.
  const openSplit = (o) => { setRailIds(listedIds.includes(o.id) ? listedIds : null); setOpenId(o.id); setClosedId(null); writeOfferParam(o.id); };
  const railRows = (railIds || listedIds).map((id) => byId.get(id)).filter(Boolean);
  const railIndex = openOffer ? railRows.findIndex((o) => o.id === openId) : -1;
  const goTo = (id) => { if (id) { linked.current = false; setOpenId(id); writeOfferParam(id); } };
  const closeSplit = () => { linked.current = false; setClosedId(openId); setOpenId(null); setRailIds(null); setReplyTo(null); writeOfferParam(null); };
  splitNav.current = openOffer ? {
    go: (dir) => goTo(railStep(railRows, openId, dir)),
    close: closeSplit,
    blocked: Boolean(selected || sending || psaing || contracting || assigning || netSheeting || offerPaging || sheet),
  } : null;

  const openRow = (o) => (opensInSplit(o) ? openSplit(o) : openEdit(o));
  const openPerson = (id, name, party = "agent") => {
    if (contacts?.open) contacts.open(id, { party, name });
    else window.open(ghlContactUrl(id), "_blank", "noreferrer");
  };
  // The row's one button. It only opens things: the sending and the approving
  // are inside, where you can see what goes.
  function act(action, o) {
    if (action === "price" || action === "edit") openEdit(o);
    else if (action === "send") openWith(o, setSending);
    else if (action === "deal-open") onDeal?.(o);
    else {
      openSplit(o);
      if (action === "reply") setReplyTo(o.id);
    }
  }
  const startOffer = () => {
    const address = /^\d/.test(needle) ? needle : "";
    if (contacts?.newOffer) contacts.newOffer({ address });
    else onNew?.("");
  };

  // The windows the list and the split share (Details, Send, the generators).
  const modals = (
    <>
      {selected && (
        <OfferDetailModal offer={selected}
          // The agent's other offers, newest first and unfiltered: the popout
          // is where you go to see the whole relationship.
          siblings={(sellerView ? book.rows : annotateCurrent(offers)).filter((o) => samePerson(o, selected))}
          onSelect={openDetail}
          onClose={() => setSelected(null)}
          onEdit={(o) => { setSelected(null); setSheet({ offer: o }); }}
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
          onClose={() => setSheet(null)}
          onSaved={() => {}}
          onOpenOffer={(o) => setSheet({ offer: o })}
          onDeal={() => { setSheet(null); onDeal?.(); }} />
      )}
    </>
  );
  const notes = (
    <>
      {error && <div className="mb-3"><ErrorBar>{error}</ErrorBar></div>}
      {cardNote && <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{cardNote}</div>}
    </>
  );

  /* ---------- one offer open: the rail beside it ---------- */

  const tabLabel = TABS.find((t) => t.key === view)?.label || (sellerView ? "All luxury offers" : ALL.label);
  if (openOffer) {
    const prevId = railIndex > 0 ? railStep(railRows, openId, -1) : null;
    const nextId = railStep(railRows, openId, 1);
    return (
      <div className="sf-work">
        <div className="sf-back">
          <button type="button" onClick={closeSplit} title="Back to the list (Esc)"><ChevronLeft size={15} aria-hidden="true" /> Back to list</button>
          <span aria-live="polite">{needle ? "Search results" : tabLabel}{railIndex >= 0 && ` · offer ${railIndex + 1} of ${railRows.length}`}</span>
          {/* The one way to step through the list, at every width. */}
          {railRows.length > 1 && (
            <span className="sf-step">
              <button type="button" aria-label="Previous offer" title="Previous offer (K)" disabled={!prevId} onClick={() => goTo(prevId)}><ChevronLeft size={16} aria-hidden="true" /></button>
              <button type="button" aria-label="Next offer" title="Next offer (J)" disabled={!nextId} onClick={() => goTo(nextId)}><ChevronRight size={16} aria-hidden="true" /></button>
            </span>
          )}
        </div>
        {notes}
        <div className="sf-both">
          <div className="hidden w-80 shrink-0 lg:block">
            <OfferRail rows={railRows} selectedId={openId} onSelect={goTo} ctx={ctx} />
          </div>
          <OfferPane key={openId} offer={openOffer}
            onDeleted={closeSplit} onDetails={openDetail} onSend={(o) => setSending(o)}
            onChanged={(o) => refreshContact(o?.contactId)}
            onStatusChanged={(r) => { if (r?.offer) patchOffer(r.offer); if (r?.promoted) onDeal?.(r.offer, { fresh: true, warnings: r.warnings || [] }); }}
            onDeal={onDeal} settings={settings} />
        </div>
        {modals}
      </div>
    );
  }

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

  const limit = Math.max(pageSize, closedId ? listed.findIndex((l) => l.key === closedId) + 1 : 0);
  const [nothing, elseTab, elseLabel] = NOTHING[view];
  const tabbed = !needle && TABS.some((t) => t.key === view);
  return (
    <>
      <div className="sf-bar">
        {sellerView
          ? <button type="button" className={BTN} onClick={() => { setAllLuxury(false); setQ(""); }}><ChevronLeft size={13} aria-hidden="true" /> Sellers</button>
          : (
            <div className="sf-tabs" role="group" aria-label="Offers">
              {TABS.map((t) => (
                <button type="button" key={t.key} aria-pressed={tabbed && view === t.key} onClick={() => pickTab(t.key)}>
                  {t.label} <b>{book[t.key].length}</b>
                </button>
              ))}
            </div>
          )}
        <SearchInput value={q} onChange={setQ} className="sf-search" placeholder="Search address or person" label="Search address or person" />
      </div>
      {notes}
      {needle ? listed.length > 0 && <p className="sf-hint" role="status"><b>{listed.length} result{listed.length === 1 ? "" : "s"} for “{needle}”</b>, finished offers and deals included.</p>
        : <p className="sf-hint">{tabbed ? TABS.find((t) => t.key === view).hint : <><b>{tabLabel} · {listed.length}</b> {ALL.hint}</>}</p>}
      {tabbed && !sellerView && ["needs", "notsent"].includes(view) && <AnotherLook onPerson={openPerson} />}

      {listed.length > 0 ? (
        <div className={`sf-list sf-offers ${tabbed && view === "needs" ? "sf-asks" : ""}`}>
          <ListHead sort={sort} onSort={onSort} />
          <ul aria-label={needle ? "Offers found" : tabLabel}>
            {listed.slice(0, limit).map((l) => (l.offer ? (
              <OfferRow key={l.key} offer={l.offer} ctx={ctx} busy={opening === l.key} onOpen={() => openRow(l.offer)} onAct={act}
                onStar={changeStatus} starBusy={statusBusy === l.offer.id} />
            ) : (
              <PersonRow key={l.key} person={l.person} onOpen={() => openPerson(l.person.contactId, l.person.name)}
                onAct={(p) => setSheet({ offer: null, contactId: p.contactId, address: p.address })} />
            )))}
          </ul>
          {listed.length > limit && <button type="button" className="sf-more" onClick={() => setPageSize(limit + PAGE)}>Show more · {limit} of {listed.length}</button>}
        </div>
      ) : !needle && !(view === "notsent" && book.older.length) && (
        <EmptyState action={elseTab && <button type="button" className={BTN} onClick={() => pickTab(elseTab)}>{elseLabel}</button>}>
          <span className="text-slate-600">{offers.length ? nothing : "No offers yet. Press New offer to make the first one."}</span>
        </EmptyState>
      )}
      {!needle && view === "notsent" && book.older.length > 0 && (
        <button type="button" className="sf-older" aria-expanded={older} onClick={() => setOlder(!older)}>
          {older ? "Hide the older ones" : `Show ${book.older.length} older`} <span>Nothing has changed on them in {FRESH_DAYS} days</span>
        </button>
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
