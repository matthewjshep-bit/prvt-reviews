// SendModal.jsx — send an offer's documents to the contact via text and/or
// email through GHL. One screen (2026-12-16): the message and the letter as
// they'll go, checked by the server's dry run on opening and again after each
// change. Send waits for the check of exactly what's on screen, and live sends
// still require CARD_SENDS_ENABLED=true on the server.

import React, { useEffect, useRef, useState } from "react";
import { Check, Link2, Loader2, Mail, MessageSquare, Send, X } from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import { offerMath, mathSentence } from "@shared/offer-breakdown.js";
import { offerSendText } from "@shared/offer-send-text.js";
import Dialog from "./Dialog.jsx";
import { createOfferPage, getContactDetail, listOfferPages, sendOffer } from "./api.js";
import { defaultAgentNote } from "./OfferPageModal.jsx";
import { BTN } from "./ui.jsx";

const INPUT_CLS =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";
const LABEL_CLS = "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500";

const DOC_OPTIONS = [
  { key: "pdf", label: "Offer letter (PDF)", urlKey: "pdfUrl" },
  { key: "psa", label: "Purchase & sale agreement", urlKey: "psaPdfUrl" },
  { key: "scope", label: "Rehab scope of work", urlKey: "scopePdfUrl" },
  { key: "comps", label: "Comparable sales analysis", urlKey: "compsPdfUrl" },
  { key: "netsheet", label: "Seller net comparison", urlKey: "netSheetPdfUrl" },
  { key: "image", label: "Offer letter (image)", urlKey: "imageUrl" },
];

export const CHANNEL_LABELS = { sms: "text", email: "email" };

// The covering message: what this is, on what property, for how much. The
// offer page carries the reasoning — its own note does the talking there
// (defaultAgentNote in OfferPageModal.jsx) — so this one stays a delivery
// note. The words are the server's fallback's (shared/offer-send-text.js,
// 2026-11-09): no "cash" or "as-is" (the carriers blocked 13 of 67 that said
// it), no dash, no dollar sign, the street not the full address.
// How we got the number rides along as one sentence (shared/offer-breakdown.js)
// — the offer's own math on a lean row, or worked out from its calc — unless
// the offer was priced with the pricing math switched off.
const pricingLine = (offer) =>
  offer?.calc?.settings?.showPricingMath === false ? "" : mathSentence(offer?.math || offerMath(offer));
export const defaultSendMessage = (offer) => offerSendText({
  first: offer.contactName || "", address: offer.address || "", amount: offer.cashAmount, math: pricingLine(offer),
});

// The offer-page link rides at the end of the message rather than as a
// separate field, so the textarea stays the whole truth about what goes out —
// the operator can move it, wrap words around it, or delete it by hand.
const withLink = (text, url) =>
  !url || text.includes(url) ? text : `${text.replace(/\s+$/, "")}\n\n${url}`;
const withoutLink = (text, url) =>
  !url ? text : text.split(url).join("").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");

// "a", "a and b", "a, b and c".
const sentenceList = (parts) =>
  parts.length < 2 ? parts[0] || "" : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/**
 * sendRequest({ message, emailSubject, channels, docs, available }) → what the server is asked to
 * check, then to send. A text carries only the letter's picture, so on a text-only send the PDF
 * rides in the request unseen: the server refuses a send that names no document.
 */
export function sendRequest({ message = "", emailSubject = "", channels = {}, docs = new Set(), available = [] }) {
  const going = Object.keys(channels).filter((c) => channels[c]);
  const ticked = available.filter((k) => docs.has(k));
  const carrier = available.includes("pdf") ? "pdf" : available.find((k) => k !== "image");
  return {
    message, emailSubject, channels: going,
    docs: channels.email ? ticked : [...ticked.filter((k) => k === "image"), ...(carrier ? [carrier] : [])],
  };
}

/** checkProblem(check) → why nothing can go out, from the server's dry run; "" when at least one channel can. */
export function checkProblem(check) {
  if (!check) return "";
  if (check.error) return `Couldn't check it: ${check.error}`;
  const r = check.preview || {};
  if (r.sendsEnabled === false) return "Sending is turned off, so nothing will go out.";
  const ch = Object.values(r.previews || {});
  return ch.length && ch.every((c) => c.error) ? ch.map((c) => c.error).join("; ") : "";
}

function ChannelChip({ icon: Icon, label, detail, active, disabled, onClick }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={active && !disabled}
      className={`min-w-0 flex-1 rounded-xl border px-3 py-2 text-left transition ${
        disabled
          ? "cursor-not-allowed border-slate-200 opacity-60"
          : active
          ? "border-blue-600 bg-blue-600 text-white"
          : "border-slate-300 hover:bg-slate-50"
      }`}>
      <span className="flex items-center gap-2 text-sm font-semibold">
        <Icon size={15} /> {label}
        {active && !disabled && <Check size={14} className="ml-auto" />}
      </span>
      <span className={`mt-0.5 block truncate text-xs ${active && !disabled ? "text-blue-50" : "text-slate-500"}`}>{detail}</span>
    </button>
  );
}

// Each check reads the contact in GHL, so it waits for the typing to stop.
const CHECK_DELAY_MS = 800;
const SENT_CLOSE_MS = 1800;

export default function SendModal({ offer, onClose, onSent }) {
  const available = DOC_OPTIONS.filter((d) => offer[d.urlKey]);
  const first = (offer.contactName || "").split(" ")[0] || "them";

  const [contact, setContact] = useState(null);
  const [contactLoading, setContactLoading] = useState(true);
  const [channels, setChannels] = useState({ sms: true, email: false });
  const [docs, setDocs] = useState(() => new Set(available.filter((d) => d.key === "image" || d.key === "pdf").map((d) => d.key)));
  const [message, setMessage] = useState(() => defaultSendMessage(offer));
  // The agent-facing offer page — the "why" the message points at. Loaded
  // rather than assumed: most offers have one, and the ones that don't can
  // have it built from here rather than in another window.
  const [page, setPage] = useState(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [pageBusy, setPageBusy] = useState(false);
  const [includeLink, setIncludeLink] = useState(true);
  const [emailSubject, setEmailSubject] = useState(`Cash offer — ${offer.address || "your property"}`);
  const [check, setCheck] = useState(null);     // { key, preview, error }: the dry run, and what it was for
  const [recheck, setRecheck] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);   // live-send response

  useEffect(() => {
    // An offer has at most one page; only a live one has a link worth sending.
    listOfferPages(offer.id)
      .then((list) => {
        const p = (list || [])[0] || null;
        setPage(p);
        if (p?.status === "active" && p.shareLink) setMessage((m) => withLink(m, p.shareLink));
      })
      .catch(() => { /* the link is optional — never block the send on it */ })
      .finally(() => setPageLoading(false));
  }, [offer.id]);

  useEffect(() => {
    getContactDetail(offer.contactId)
      .then((c) => {
        setContact(c);
        // Steer toward a channel that can actually deliver.
        if (!c.phone) setChannels({ sms: false, email: Boolean(c.email) });
      })
      .catch(() => { /* the check below reads the contact too, and says what's wrong */ })
      .finally(() => setContactLoading(false));
  }, [offer.contactId]);

  const pageLink = page?.status === "active" ? page.shareLink || "" : "";
  const toggleLink = () => {
    const next = !includeLink;
    setIncludeLink(next);
    setMessage((m) => (next ? withLink(m, pageLink) : withoutLink(m, pageLink)));
  };

  // No page yet: build one with the standard sections (everything but our
  // arithmetic) rather than sending the operator to another window mid-send.
  async function buildPage() {
    setPageBusy(true);
    setError("");
    try {
      const p = await createOfferPage(offer.id, { note: defaultAgentNote(offer.contactName) });
      // A build that comes back without a link is a failure wearing a success:
      // say so rather than leaving the operator clicking a button that does
      // nothing visible.
      if (!p?.shareLink) throw new Error("the page was built but came back without a link");
      setPage(p);
      setIncludeLink(true);
      setMessage((m) => withLink(m, p.shareLink));
    } catch (e) { setError(`The offer page wasn't built: ${e.message}`); }
    setPageBusy(false);
  }

  const toggleDoc = (key) =>
    setDocs((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const request = sendRequest({ message, emailSubject, channels, docs, available: available.map((d) => d.key) });
  const key = JSON.stringify(request);
  const missing = !request.channels.length ? "Pick text or email."
    : !message.trim() ? "Write a message to send."
    : !request.docs.length ? "Tick at least one attachment." : "";
  const loading = contactLoading || pageLoading;
  const checked = check?.key === key ? check : null;

  useEffect(() => {
    if (loading || missing || sending || result) return undefined;
    let live = true;
    const t = setTimeout(() => {
      sendOffer(offer.id, { ...request, dryRun: true })
        .then((preview) => { if (live) setCheck({ key, preview, error: "" }); })
        .catch((e) => { if (live) setCheck({ key, preview: null, error: e.message }); });
    }, check ? CHECK_DELAY_MS : 0);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loading, missing, recheck]);

  const problem = missing || checkProblem(checked);
  const ready = Boolean(checked) && !problem && !sending;

  async function send() {
    if (!ready) return;
    setSending(true);
    setError("");
    try {
      const r = await sendOffer(offer.id, { ...request, dryRun: false });
      if (r.sent !== true) {
        // Server gate downgraded the send to a dry run — never claim success.
        setError("Sending is turned off, so nothing went out.");
      } else {
        setResult(r);
        // A live send can also advance the offer's status server-side.
        onSent?.(offer.id, r.sends, { status: r.status, statusHistory: r.statusHistory });
      }
    } catch (e) { setError(`Nothing was sent: ${e.message}`); }
    setSending(false);
  }

  // Sent on every channel: say so and get out of the way. A channel that failed stays up to be read.
  const outcomes = Object.entries(result?.results || {});
  const allSent = Boolean(result) && outcomes.every(([, r]) => r.ok);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!allSent) return undefined;
    const t = setTimeout(() => closeRef.current?.(), SENT_CLOSE_MS);
    return () => clearTimeout(t);
  }, [allSent]);

  const image = docs.has("image") && offer.imageUrl ? offer.imageUrl : "";
  const previews = checked?.preview?.previews || {};
  const by = sentenceList(request.channels.map((c) => CHANNEL_LABELS[c]));
  const riding = [
    ...(channels.email ? available.filter((d) => docs.has(d.key)).map((d) => d.label) : image ? ["the letter as a picture"] : []),
    ...(includeLink && pageLink ? ["the offer page link"] : []),
  ];

  return (
    <Dialog label={`Send offer to ${first}`} onClose={onClose}>
      <div className="mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-bold">Send offer to {first}</h2>
          <div className="text-sm text-slate-600">{offer.address || "Offer"} · {fmtMoney(offer.cashAmount)}</div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1.5 text-slate-500 hover:bg-slate-100">
          <X size={18} />
        </button>
      </div>

      {result ? (
        <div className="space-y-2" role="status">
          {outcomes.map(([ch, r]) => (
            <div key={ch} className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${r.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}>
              {r.ok ? <Check size={15} className="mt-0.5 shrink-0" /> : <X size={15} className="mt-0.5 shrink-0" />}
              <span>{r.ok ? `Sent to ${first} by ${CHANNEL_LABELS[ch]}` : `The ${CHANNEL_LABELS[ch]} didn't go: ${r.error}`}</span>
            </div>
          ))}
          {!allSent && (
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold hover:bg-slate-50">Close</button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex gap-2" role="group" aria-label="Send by">
            <ChannelChip icon={MessageSquare} label="Text" active={channels.sms} disabled={contactLoading || (Boolean(contact) && !contact.phone)}
              detail={contactLoading ? "…" : contact ? contact.phone || "no phone on file" : ""}
              onClick={() => setChannels((ch) => ({ ...ch, sms: !ch.sms }))} />
            <ChannelChip icon={Mail} label="Email" active={channels.email} disabled={contactLoading || (Boolean(contact) && !contact.email)}
              detail={contactLoading ? "…" : contact ? contact.email || "no email on file" : ""}
              onClick={() => setChannels((ch) => ({ ...ch, email: !ch.email }))} />
          </div>

          <div className={channels.sms && image ? "grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]" : ""}>
            <label className="block">
              <span className={LABEL_CLS}>Message</span>
              <textarea rows={8} value={message} onChange={(e) => setMessage(e.target.value)} className={INPUT_CLS} />
            </label>
            {channels.sms && image && (
              <div>
                <span className={LABEL_CLS}>Letter, as a picture</span>
                <a href={image} target="_blank" rel="noreferrer" title="Open the letter full size" className="block">
                  <img src={image} alt="The offer letter" className="h-44 w-full rounded-lg border border-slate-200 object-cover object-top" />
                </a>
              </div>
            )}
          </div>
          {/* The server sends what's typed; if it ever wouldn't, its version is the one to read. */}
          {previews.sms?.message && previews.sms.message !== message && (
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <span className={LABEL_CLS}>The text will say</span>
              <p className="whitespace-pre-wrap">{previews.sms.message}</p>
            </div>
          )}
          {!problem && Object.entries(previews).filter(([, p]) => p.error).map(([ch, p]) => (
            <p key={ch} className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">The {CHANNEL_LABELS[ch]} won't go: {p.error}.</p>
          ))}

          {channels.email && (
            <div className="space-y-2">
              <label className="block">
                <span className={LABEL_CLS}>Email subject</span>
                <input value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} className={INPUT_CLS} />
              </label>
              {previews.email && !previews.email.error && (
                <div className="rounded-lg border border-slate-200 p-3 text-sm">
                  <span className={LABEL_CLS}>The email as it will go</span>
                  <div className="[&_a]:break-all [&_a]:underline [&_p]:mb-2 [&_ul]:list-inside [&_ul]:list-disc"
                    /* HTML is composed server-side from escaped values — safe to render */
                    dangerouslySetInnerHTML={{ __html: previews.email.html }} />
                </div>
              )}
            </div>
          )}

          <details className="rounded-xl border border-slate-200 px-3 py-2 text-sm">
            <summary className="cursor-pointer select-none"><strong>Attachments:</strong> {riding.length ? sentenceList(riding) : "none"}</summary>
            <div className="mt-2 space-y-2 border-t border-slate-100 pt-2">
              {available.filter((d) => channels.email || d.key === "image").map((d) => (
                <label key={d.key} className="flex cursor-pointer items-center gap-2.5">
                  <input type="checkbox" checked={docs.has(d.key)} onChange={() => toggleDoc(d.key)} className="h-4 w-4 accent-blue-600" />
                  {d.key === "image" && !channels.email ? "Attach the letter as a picture" : d.label}
                </label>
              ))}
              {!channels.email && <p className="text-xs text-slate-600">PDFs only go by email.</p>}
              {pageLink ? (
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input type="checkbox" checked={includeLink} onChange={toggleLink} className="mt-0.5 h-4 w-4 accent-blue-600" />
                  <span className="min-w-0">Link to the offer page<span className="block truncate text-xs text-slate-500">{pageLink}</span></span>
                </label>
              ) : page ? (
                <p className="text-slate-600">This offer's page is switched off. Turn it back on from the offer window to send its link.</p>
              ) : !pageLoading && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-600">No offer page yet. It's one link with the comps and what the seller nets.</span>
                  <button type="button" className={BTN} disabled={pageBusy} onClick={buildPage}>
                    {pageBusy ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />} Build it
                  </button>
                </div>
              )}
            </div>
          </details>

          <div className="sticky -bottom-2 -mx-4 -mb-4 rounded-b-2xl border-t border-slate-100 bg-white px-4 py-3 sm:-bottom-8 sm:-mx-5 sm:-mb-5 sm:px-5">
            {error && <div role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <span role="status" className="min-w-0 flex-1 text-sm text-slate-600">
                {problem || (checked ? "" : "Checking it can go…")}
                {checked?.error && <> <button type="button" onClick={() => { setCheck(null); setRecheck((n) => n + 1); }} className="font-semibold text-blue-700 underline">Check again</button></>}
              </span>
              <button type="button" onClick={send} disabled={!ready}
                className="flex shrink-0 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40">
                {sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
                {sending ? "Sending…" : `Send ${by || "offer"}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
