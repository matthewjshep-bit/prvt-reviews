// OfferApp.jsx — the console's one shell: the header, and which page shows.
//
// The pages, their names and their old links are one list in app-nav.js:
//   Offers    houses through listing agents. The landing page.
//   Deals     every deal under contract, both kinds.
//   Luxury    lots: Sellers, Builders, and a quiet link to the Lot finder.
//   More      Buyers, Automation (five tabs), Reports (two), Settings, and the
//             side window to keep beside GoHighLevel.
// New offer is the header's button, not a tab.
//
// /autopilot, /reports, /agents, /dispo and /dashboard are old GHL menu
// links: links.js movedTo sends each to its page here. /contact is the side
// window on its own.

import React, { useEffect, useState } from "react";
import { ChevronDown, PanelRight, Plus } from "lucide-react";
import { brandMarkSvg } from "@shared/brand-mark.js";
import { Workspace } from "./Desk.jsx";
import "./desk.css";
import NewOffer from "./NewOffer.jsx";
import OffersHistory from "./OffersHistory.jsx";
import Notice from "./Notice.jsx";
import DealsView from "./DealsView.jsx";
import AgentOutreach from "./AgentOutreach.jsx";
import BuyersPage from "./BuyersPage.jsx";
import Dispositions from "./Dispositions.jsx";
import DispoImport from "./DispoImport.jsx";
import SettingsView from "./SettingsView.jsx";
import ConversationAi from "./ConversationAi.jsx";
import FlowView from "./FlowView.jsx";
import LineView from "./LineView.jsx";
import FollowUpView from "./FollowUpView.jsx";
import AutopilotView from "./AutopilotView.jsx";
import AgentsTab from "./AgentsTab.jsx";
import GatekeepersTab from "./GatekeepersTab.jsx";
import LotsTab from "./LotsTab.jsx";
import { sellersChipTitle, useAnsweredOwners } from "./OwnersAnswered.jsx";
import { isLuxuryLot } from "@shared/asset-type.js";
import InvestorsTab from "./InvestorsTab.jsx";
import ContactDrawer from "./ContactDrawer.jsx";
import CompanionView from "./CompanionView.jsx";
import { COMPANION_WINDOW } from "./companion.js";
import { appHref, movedTo } from "./links.js";
import { ContactDrawerContext } from "./ContactLink.jsx";
import { getLocationId, getNeedsMatt, getOffer, getSettings } from "./api.js";
import { COMPANION_LABEL, MORE, PILLS, activePill, documentTitle, historyUrl, isCompanionPath, laneFilter, moreItem, resolveView, routeOf, startOf } from "./app-nav.js";
import { useLightPoll } from "./light-poll.js";
import { Menu, NeedsChip } from "./ui.jsx";
import { dealsChipTitle, offersChipTitle, shellNeedCounts } from "./needs-view.js";
import { offersNeedCount } from "./offer-place.js";
import { onReplied, repliesHere } from "./offer-sync.js";

// A page that moved (links.js movedTo): the GHL menu links still say
// /autopilot, /reports, /agents, /dispo and /dashboard. A forced mode is its
// own deploy and stays where it is.
const FORCED = (() => { try { return import.meta.env.VITE_APP_MODE || ""; } catch { return ""; } })();
(() => {
  if (FORCED) return;
  try {
    const to = movedTo(window.location.pathname, window.location.search);
    if (to) window.location.replace(to);
  } catch { /* stay where we are */ }
})();

// The companion window beside GHL (CompanionView.jsx) is its own page.
const IS_COMPANION = (() => { try { return isCompanionPath(window.location.pathname); } catch { return false; } })();

// VITE_APP_MODE can still force one product onto a dedicated-domain deploy
// (RUNBOOK "Step 3"). Outreach and Dispositions keep their old tabs there;
// none is set on the Netlify site today.
const LEGACY_NAV = FORCED === "outreach"
  ? [{ view: "outreach", label: "Agents" }, { view: "settings", label: "Settings" }]
  : FORCED === "dispo"
  ? [{ view: "dispo", label: "Investors" }, { view: "import", label: "Import buyers" }, { view: "settings", label: "Settings" }]
  : null;

const LEGACY_TITLE = FORCED === "outreach" ? "Agent Outreach" : "Dispositions";

function readParam(name) {
  try {
    return new URLSearchParams(window.location.search).get(name) || "";
  } catch {
    return "";
  }
}

// What the address asked for, read once: the first render rewrites it.
const START = (() => { try { return startOf(window.location.pathname, window.location.search); } catch { return { route: { lane: "agents", view: "history" }, offerId: "", formContactId: "", drawerId: "" }; } })();

function initialRoute() {
  if (LEGACY_NAV) {
    const v = readParam("view");
    return { lane: "agents", view: LEGACY_NAV.some((n) => n.view === v) ? v : LEGACY_NAV[0].view };
  }
  if (FORCED === "autopilot" && !readParam("view")) return resolveView("agents", "advanced");
  if (FORCED === "reports" && !readParam("view")) return resolveView("agents", "flow");
  return START.route;
}

// Which notices each working page carries (Notice.jsx).
const noticePage = ({ lane, view }) => (view === "new" ? "" : lane === "luxury" ? "luxury" : view === "deals" ? "deals" : view === "history" ? "offers" : "");

const writeParam = (k, v) => {
  try {
    const p = new URLSearchParams(window.location.search);
    if (v) p.set(k, v); else p.delete(k);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${p}`);
  } catch { /* noop */ }
};
const legacyUrl = (view) => { const p = new URLSearchParams(window.location.search); p.set("view", view); return `${window.location.pathname}?${p}`; };
const sameRoute = (a, b) => a?.lane === b?.lane && a?.view === b?.view;

// The console wears the same lockup as the investor pages — the operator's
// mark and wordmark, in their colors, from the same settings blob. It keeps
// its own tabs: this is the tool, not the shopfront.
function BrandLockup({ settings, fallback }) {
  const co = settings?.company || {};
  const wordmark = (co.wordmark || co.name || "").trim();
  if (!wordmark) return <span className="text-sm font-bold tracking-tight">{fallback}</span>;
  const primary = co.brandPrimary || "#16294A";
  return (
    <span className="flex items-center gap-2" title={fallback}>
      {co.logoUrl
        ? <img src={co.logoUrl} alt="" height={22} className="h-[22px] w-auto" />
        : <span className="flex items-center"
            dangerouslySetInnerHTML={{
              __html: brandMarkSvg({ primary, accent: co.brandAccent, height: 22 }),
            }} />}
      <span className="whitespace-nowrap text-[13px] font-bold uppercase leading-none tracking-[0.14em]"
        style={{ color: primary }}>
        {wordmark.split("·").map((part, i, all) => (
          <React.Fragment key={i}>
            {part}
            {i < all.length - 1 && <span style={{ color: co.brandAccent || "#B8922E" }}>·</span>}
          </React.Fragment>
        ))}
      </span>
    </span>
  );
}

const PILL = "whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors";
const pillTone = (on) => (on ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100");

export default function OfferApp() {
  const [route, setRouteState] = useState(initialRoute);
  const { lane, view } = route;
  const here = React.useRef(route);   // the page showing now, for the callbacks below
  const [initialContactId, setInitialContactId] = useState(START.formContactId);
  const [initialAddress, setInitialAddress] = useState("");
  const [initialContactName, setInitialContactName] = useState("");   // known already by the page that started the offer
  const [editing, setEditing] = useState(null); // draft/offer being reopened in the form
  // The deal to open when the Deals view mounts (2026-11-23): a promote lands
  // on the new deal to confirm its fee, dates and kind, not on the list.
  const [dealFocus, setDealFocus] = useState(null); // null | { id, fresh, warnings }
  const openDeal = (x, extra = {}) => {
    const id = typeof x === "string" ? x : x?.id || null;
    setDealFocus(id ? { id, fresh: Boolean(extra.fresh), warnings: extra.warnings || [] } : null);
    go({ view: "deals" });
  };
  const [formNonce, setFormNonce] = useState(0); // bump to remount NewOffer blank
  const [offerNonce, setOfferNonce] = useState(0); // bump to remount Offers on the ?offer= in the address
  const [botDirty, setBotDirty] = useState(false); // Bot replies has edits nobody saved
  const leaveBot = React.useRef(false);
  leaveBot.current = botDirty && view === "bot";

  // Go to a page. Its address is pushed before it mounts and reads it; the
  // entry being left keeps its own parameters, so Back lands on the same slice
  // (app-nav historyUrl). `set` puts some on the new address: ?offer_id= for
  // the editor, so a reload opens the same offer.
  const go = React.useCallback(({ lane: toLane, view: toView, set }) => {
    const from = here.current;
    const r = LEGACY_NAV ? { lane: "agents", view: toView } : resolveView(toLane ?? from.lane, toView);
    const moved = !sameRoute(from, r);
    if (moved && leaveBot.current && !window.confirm("Leave without saving your changes to Bot replies?")) return;
    if (!moved && !set) return;
    // Another offer in the form is its own step back too.
    const push = moved || (r.view === "new" && (set.offer_id || "") !== readParam("offer_id"));
    try {
      const url = LEGACY_NAV ? legacyUrl(r.view) : historyUrl(r, window.location, from, set);
      if (url) window.history[push ? "pushState" : "replaceState"]({ ...r }, "", url);
    } catch { /* the GHL iframe can refuse history calls */ }
    here.current = r;
    if (moved) setRouteState(r);
  }, []);

  const scrollUp = () => { try { window.scrollTo({ top: 0 }); } catch { /* noop */ } };
  // The form, on an offer or blank.
  const editOffer = React.useCallback((o, at = null) => {
    setEditing(o);
    go({ lane: at || undefined, view: "new", set: { offer_id: o?.id || "", contact_id: "" } });
  }, [go]);
  const blankForm = React.useCallback(({ contactId = "", name = "", address = "", lane: at = null } = {}) => {
    setEditing(null);
    setInitialContactId(contactId || "");
    setInitialContactName(name || "");
    setInitialAddress(address || "");
    setFormNonce((n) => n + 1);
    go({ lane: at || undefined, view: "new", set: { offer_id: "", contact_id: contactId || "" } });
    scrollUp();
  }, [go]);
  const resetForm = () => blankForm();
  const [settings, setSettings] = useState(null);
  const [settingsError, setSettingsError] = useState("");
  // The contact drawer: one person's whole record, opened from any name in
  // any view. Lives here, outside the view switch, so every host has it.
  // ?contact=<id> deep-links to it, and so does the app link saved on a GHL
  // contact (app-nav startOf).
  const [contact, setContact] = useState(() => (START.drawerId ? { id: START.drawerId, party: null } : null));
  const drawer = React.useMemo(() => {
    const open = (id, { party = null, name = null } = {}) => {
      setContact({ id, party, name });
      writeParam("contact", id);
    };
    const close = () => { setContact(null); writeParam("contact", ""); };
    return {
      open,
      close,
      // Offers, with that offer open in the list's pane. A luxury lot opens in
      // Luxury, whose book it is in; an id alone is read first to know.
      openOffer: async (x) => {
        const o = typeof x === "string" ? await getOffer(x).catch(() => null) : x;
        const id = o?.id || (typeof x === "string" ? x : "");
        if (!id) return;
        close();
        go({ lane: isLuxuryLot(o) ? "luxury" : "agents", view: "history", set: { offer: id } });
        setOfferNonce((n) => n + 1);
      },
      // The form, for this person. A lot owner's is the lot form, and so is
      // anyone's opened from Luxury unless they're known to be an agent.
      newOffer: ({ contactId = "", address = "", party = null } = {}) => {
        close();
        blankForm({ contactId, address, lane: party === "owner" || (!party && here.current.lane === "luxury") ? "luxury" : "agents" });
      },
    };
  }, [go, blankForm]);

  useEffect(() => {
    getSettings()
      .then(setSettings)
      .catch((e) => setSettingsError(e.message));
  }, []);

  // Who is on GHL's Needs Matt stage (needs-view.js): one cursor read on load
  // and a light re-read now and then while the tab shows. The pages put the
  // reason on each row. The header's chips read the same on every page and
  // move with every read (2026-12-16 review: the Offers chip froze at the
  // number Offers last reported):
  //   Offers  counted here the way Offers → Needs you counts, from the book
  //           Offers last read (kept when it closes, patched by the editor's
  //           saves) and the live lists and replies (offersNeedCount). Until
  //           Offers has opened, from the lists alone.
  //   Deals   the Deals page's own Needs you number while it is open; else
  //           the list's. Leaving Deals after changing a deal re-reads the
  //           list at once, so what you dealt with doesn't come back.
  const shell = !LEGACY_NAV && !IS_COMPANION;
  const [needs, setNeeds] = useState([]);
  const [held, setHeld] = useState({ heldBuyers: 0, heldBuyerDeals: null, heldReplies: [], dealsWaiting: [] });
  const heldBuyers = held.heldBuyers;
  const [dealNeeds, setDealNeeds] = useState(null); // the open Deals page's count; null when it isn't open
  const [offersBook, setOffersBook] = useState(null); // the agents' book as Offers last read it
  const [replied, setReplied] = useState(repliesHere);
  useEffect(() => onReplied(() => setReplied(repliesHere())), []);
  const [needsFocus, setNeedsFocus] = useState(null); // "offers" | "deals": filter that page to them once
  const loadNeeds = ({ fresh = false } = {}) => getNeedsMatt({ fresh }).then((r) => { setNeeds(r.needs); setHeld({ heldBuyers: r.heldBuyers, heldBuyerDeals: r.heldBuyerDeals, heldReplies: r.heldReplies || [], dealsWaiting: r.dealsWaiting || [] }); }).catch(() => { /* the rows just carry no reason */ });
  const offersNeeds = React.useMemo(() => offersNeedCount(offersBook, needs, held.heldReplies, { only: laneFilter("agents", isLuxuryLot), replied, settings }),
    [offersBook, needs, held.heldReplies, replied, settings]);
  const chips = shellNeedCounts(needs, { reported: { offers: offersNeeds, deals: view === "deals" ? dealNeeds : null }, ...held });
  useEffect(() => { if (shell) loadNeeds(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useLightPoll(loadNeeds, { enabled: shell });
  const reportBook = React.useCallback((book) => setOffersBook(book), []);
  const reportDealNeeds = React.useCallback((n) => setDealNeeds(n), []);
  const dealsChanged = React.useRef(false);
  const dealChanged = React.useCallback(() => { dealsChanged.current = true; }, []);
  useEffect(() => {
    if (view === "deals") return;
    setDealNeeds(null);
    if (dealsChanged.current && shell) { dealsChanged.current = false; loadNeeds({ fresh: true }); }
  }, [view]);   // eslint-disable-line react-hooks/exhaustive-deps
  // The editor saved or sent one of the book's offers: the chip goes by it now.
  const patchBook = (o) => setOffersBook((book) => (book && o?.id && book.some((r) => r.id === o.id) ? book.map((r) => (r.id === o.id ? { ...r, ...o } : r)) : book));
  const needsFocused = React.useCallback(() => setNeedsFocus(null), []);
  // Owners who answered a lot text (OwnersAnswered.jsx): read here so the
  // Luxury pill can count them; again each time Luxury opens.
  const answered = useAnsweredOwners(shell, lane);

  // The lane is the path (/, /luxury, /deals), the page is ?view=. The first
  // page's address is tidied in place (there's nothing to go back to yet); go()
  // pushes every page after, and popstate restores whatever the user came
  // from. The side window (/contact) is left alone: the extension finds its
  // tab by that path, and a reload must bring it back.
  useEffect(() => {
    if (IS_COMPANION) return;
    try {
      // A person's record opened off ?contact_id= is ?contact= from here on.
      const set = contact && !START.formContactId ? { contact: contact.id, contact_id: "" } : {};
      // The editor's own address names its offer; the page under it doesn't.
      if (view !== "new") set.offer_id = "";
      const url = LEGACY_NAV ? legacyUrl(view) : historyUrl(route, window.location, null, set);
      window.history.replaceState({ ...route }, "", url);
    } catch { /* iframe history can be restricted — the app still works */ }
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  // ?offer_id= opens that offer in the editor once it loads: the link on a GHL
  // contact's note, and the editor's own address after a reload or Back.
  const loadOffer = (id) => getOffer(id).then((o) => { if (o) editOffer(o); })
    .catch(() => { /* wrong location or deleted offer — stay where we are */ });
  useEffect(() => { if (!LEGACY_NAV && !IS_COMPANION && START.offerId) loadOffer(START.offerId); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const editingId = React.useRef(null);
  editingId.current = editing?.id || null;
  useEffect(() => {
    if (IS_COMPANION) return undefined;
    const onPop = (e) => {
      let r;
      if (LEGACY_NAV) {
        const v = e.state?.view || readParam("view");
        if (!LEGACY_NAV.some((n) => n.view === v)) return;
        r = { lane: "agents", view: v };
      } else r = e.state?.view ? resolveView(e.state.lane, e.state.view) : routeOf(window.location.pathname, window.location.search);
      here.current = r;
      setRouteState(r);
      // Back to the form shows the offer its address names, not the last one open.
      const id = r.view === "new" ? readParam("offer_id") : "";
      if (id && id !== editingId.current) loadOffer(id);
      else if (r.view === "new" && !id) setEditing(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const isEditing = Boolean(editing);
  useEffect(() => {
    if (IS_COMPANION) return;
    document.title = LEGACY_NAV ? LEGACY_TITLE : documentTitle(route, { editing: isEditing });
  }, [route, isEditing]);

  if (!getLocationId()) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-center text-slate-600">
        <div>
          <div className="text-lg font-semibold text-slate-900">Missing location</div>
          <p className="mt-1 text-sm">Open this page from its GHL menu link so ?location_id= is set.</p>
        </div>
      </div>
    );
  }

  // The companion window is its own page: no tabs, no drawer (the record is
  // on the page), the location gate above all the same.
  if (IS_COMPANION) return <CompanionView settings={settings} />;

  const only = laneFilter(lane, isLuxuryLot);
  const pill = activePill(route);
  const more = LEGACY_NAV ? null : moreItem(view);
  const openCompanion = () => window.open(appHref("/contact"), COMPANION_WINDOW, "popup,width=560,height=900");
  const moreItems = [
    ...MORE.map((m) => ({ key: m.view, label: m.label, selected: more === m, onSelect: () => go({ lane: "agents", view: m.view }) })),
    { key: "companion", label: COMPANION_LABEL, icon: <PanelRight size={13} aria-hidden="true" />,
      title: "Opens a window to keep beside GoHighLevel: it shows whoever you open there", onSelect: openCompanion },
  ];
  const focusNeeds = (page) => {
    setNeedsFocus(page);
    go(page === "deals" ? { view: "deals" } : { lane: "agents", view: "history" });
  };

  // New Offer keeps a centered cap (the form reads better constrained); the
  // table-heavy views run full-bleed to use the GHL iframe's width. Header and
  // content share the class so their edges always align.
  const containerWidth = view === "new" ? "mx-auto max-w-7xl" : "";

  return (
    <ContactDrawerContext.Provider value={drawer}>
    <div className="sf-workspace">
      {contact && <ContactDrawer contactId={contact.id} party={contact.party} onClose={drawer.close} />}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
        {/* Wraps on a phone: the lockup and New Offer on the first line, the
            pages on a line of their own below (nav-11). */}
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6 lg:px-8 ${containerWidth}`}>
          <button type="button" className="mr-1 flex min-w-0 items-center" aria-label="Shep Flips: go to Offers"
            onClick={() => go({ lane: "agents", view: LEGACY_NAV ? LEGACY_NAV[0].view : "history" })}>
            <BrandLockup settings={settings} fallback={LEGACY_NAV ? LEGACY_TITLE : "Shep Flips"} />
          </button>
          <nav aria-label="Pages" className="order-last flex w-full min-w-0 items-center gap-1.5 overflow-x-auto sm:order-none sm:w-auto sm:overflow-visible">
            {LEGACY_NAV ? LEGACY_NAV.map((n) => (
              <button key={n.view} type="button" onClick={() => go({ view: n.view })}
                aria-current={n.view === view ? "page" : undefined} className={`${PILL} ${pillTone(n.view === view)}`}>
                {n.label}
              </button>
            )) : (<>
              {PILLS.map((p) => (
                <span key={p.key} className="inline-flex shrink-0 items-center gap-1.5">
                  <button type="button" onClick={() => go({ lane: p.lane, view: p.view })}
                    aria-current={pill === p.key ? "page" : undefined} className={`${PILL} ${pillTone(pill === p.key)}`}>
                    {p.label}
                  </button>
                  {p.key === "offers" && <NeedsChip count={chips.offers} page="Offers" title={offersChipTitle(chips)} onClick={() => focusNeeds("offers")} />}
                  {p.key === "deals" && <NeedsChip count={chips.deals} page="Deals" title={dealsChipTitle(chips, heldBuyers)} onClick={() => focusNeeds("deals")} />}
                  {p.key === "luxury" && <NeedsChip count={answered.waiting} page="Luxury" title={sellersChipTitle(answered.waiting)} onClick={() => go({ lane: "luxury", view: p.view })} />}
                </span>
              ))}
              <Menu label="More pages" align="left" items={moreItems}
                trigger={<span className={`inline-flex shrink-0 items-center gap-1 ${PILL} ${pillTone(Boolean(more))}`}>
                  {/* A phone has no room for the page's name here; the heading under it says it. */}
                  {more ? <><span className="sr-only sm:not-sr-only">{more.label}</span><span className="sm:hidden" aria-hidden="true">More</span></> : "More"} <ChevronDown size={13} aria-hidden="true" />
                </span>} />
            </>)}
          </nav>
          {!LEGACY_NAV && (
            <button
              type="button"
              // On a blank form already, pressing it keeps what's typed.
              onClick={() => { if (view !== "new" || editing) blankForm({ lane: lane === "all" ? "agents" : lane }); }}
              aria-current={view === "new" ? "page" : undefined}
              className="ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white"
            >
              <Plus size={15} aria-hidden="true" /> New offer
            </button>
          )}
        </div>
      </header>
      <div className={`px-4 py-4 sm:px-6 lg:px-8 ${containerWidth}`}>
        {!LEGACY_NAV && <Workspace lane={lane} view={view} go={go} />}
        {!LEGACY_NAV && noticePage(route) && <Notice page={noticePage(route)} go={go} />}
        {settingsError && (
          <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
            Couldn't load saved settings ({settingsError}) — using defaults.
          </div>
        )}
        {view === "new" && !settings && !settingsError && <div className="text-sm text-slate-500">Loading your settings…</div>}
        {view === "new" && (settings || settingsError) && (
          <NewOffer
            key={editing?.id || `blank-${formNonce}`}
            settings={settings}
            initialContactId={initialContactId}
            initialContactName={initialContactName}
            initialAddress={initialAddress}
            restore={editing}
            onReset={resetForm}
            onSettingsSaved={(s) => setSettings(s)}
            // Switching to another of the agent's offers remounts the form on
            // that offer (the key is the offer id), so the outgoing form
            // still flushes its draft on unmount.
            onOpenOffer={(o) => { editOffer(o); scrollUp(); }}
            // A save in place keeps the same id, so the key doesn't change and
            // the form isn't remounted — this only re-points `restore` at the
            // saved row, which is what the Offer details popout reads.
            onOfferSaved={(o) => { setEditing((cur) => (cur && cur.id === o.id ? o : cur)); patchBook(o); }}
            onDeal={openDeal}
            // On the Luxury page a new offer starts as a luxury lot, priced by the lot.
            startLane={lane === "luxury" ? "luxury" : ""}
          />
        )}
        {/* Luxury → Builders: the book narrowed to builders and lot buyers, by
            neighborhood, each with a disposition stage (BuilderDirectory.jsx);
            All tools opens the full book (Dispositions lane="luxury"). */}
        {view === "buyers" && lane === "luxury" && <Dispositions lane="luxury" />}
        {view === "history" && (
          <OffersHistory desk sellerView={lane==="luxury"} key={`${lane}-${offerNonce}`}
            leads={lane === "luxury" ? answered.leads : []} owners={lane === "luxury" ? answered.owners : []}
            ownersMore={lane === "luxury" ? answered.more : 0} reloadSellers={answered.reload}
            onNew={(contactId, name = "") => blankForm({ contactId, name })}
            onDeal={openDeal} settings={settings} only={only}
            needs={lane === "agents" ? needs : []} heldReplies={lane === "agents" ? held.heldReplies : []}
            onBook={lane === "agents" ? reportBook : null}
            focusNeeds={lane === "agents" && needsFocus === "offers"} onNeedsFocused={needsFocused} />
        )}
        {view === "deals" && (
          <DealsView settings={settings} only={only} onEdit={editOffer}
            focus={dealFocus} onFocused={() => setDealFocus(null)}
            needs={needs} onNeedsCount={reportDealNeeds} onDealChanged={dealChanged}
            focusNeeds={needsFocus === "deals"} onNeedsFocused={needsFocused} />
        )}
        {view === "book" && <BuyersPage />}
        {view === "advanced" && <AutopilotView settings={settings} go={go} />}
        {view === "bot" && <ConversationAi settings={settings} onDirty={setBotDirty} />}
        {view === "agents" && <AgentsTab go={go} settings={settings} onSettingsSaved={(s) => setSettings(s)} />}
        {view === "gatekeepers" && <GatekeepersTab onSettingsSaved={(s) => setSettings(s)} />}
        {view === "lots" && <LotsTab onSettingsSaved={(s) => setSettings(s)} />}
        {view === "investors" && <InvestorsTab go={go} settings={settings} onSettingsSaved={(s) => setSettings(s)} />}
        {view === "flow" && <FlowView />}
        {view === "line" && <LineView go={go} onSettingsSaved={(s) => setSettings(s)} />}
        {view === "followup" && <FollowUpView />}
        {view === "outreach" && <AgentOutreach settings={settings} />}
        {view === "dispo" && <Dispositions />}
        {view === "import" && <DispoImport />}
        {view === "settings" && (
          <SettingsView settings={settings} onSaved={(s) => setSettings(s)} mode={LEGACY_NAV ? FORCED : "offers"} />
        )}
      </div>
    </div>
    </ContactDrawerContext.Provider>
  );
}
