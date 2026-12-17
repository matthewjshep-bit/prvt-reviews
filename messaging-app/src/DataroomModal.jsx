// DataroomModal.jsx — the buyer page for one deal: photos, video and numbers
// at a link. The shared link first (it's the one that goes out), then what's
// on the page, then one buyer's own link to text. Everything else is under More.
//
// The thing to understand about a buyer's own link: its token exists only in
// the response that mints it. The server keeps a hash, so nothing here can show
// it again later — a new one has to be made, which kills the old one. That's
// why a link just made stays on the screen until it's dismissed.

import React, { useEffect, useRef, useState } from "react";
import {
  Eye, ImagePlus, Loader2, Play, Plus, RefreshCw, Send, ShieldOff,
  Star, Trash2, Video, X,
} from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import {
  beginOfferVideo, completeOfferVideo, createDataroom, createDataroomInvite, deleteOfferPhoto,
  deleteOfferVideo, expandDriveFolder, fetchOfferPhotoFromUrl, getDataroom, getDataroomPortfolio,
  listDatarooms, listOfferPhotos, listOfferVideos, offerPhotoUrl, offerVideoPosterUrl,
  offerVideoStreamUrl, reissueDataroomInvite, reorderOfferPhotos,
  revokeDataroom, revokeDataroomInvite, rotateDataroomShareLink,
  sendDataroomInvite, updateDataroom, uploadOfferPhoto, uploadOfferVideoPart,
} from "./api.js";
import { propertyPhotoVariants } from "./image.js";
import { probeVideo } from "./video.js";
import ContactSearch from "./ContactSearch.jsx";
import { BTN_PRIMARY, CopyButton } from "./ui.jsx";

// One ceiling for every way photos arrive — picked, dropped, pasted, or named
// by a Drive folder. Uploads are sequential, so this is a patience limit.
const MAX_PHOTOS_PER_IMPORT = 100;

// Client-side twin of parseDriveFolderId in ghl-broker/drive-folder.js, and
// only a shape check: it decides whether a link is worth asking the broker to
// expand. The broker re-parses and is the one that actually decides.
const isDriveFolderUrl = (u) =>
  /^https?:\/\/(www\.)?drive\.google\.com\/(.*\/)?folders\/[A-Za-z0-9_-]{10,}/.test(String(u).trim());

const LABEL_CLS = "mb-1 block text-xs font-semibold text-slate-600";
const HEAD_CLS = "text-sm font-semibold text-slate-900";
const INPUT_CLS =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60";
const BTN_CLS =
  "flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50";

// Order here is the order the toggles appear. feeBreakdown is last and framed
// as a warning — it shows the buyer our contract price and our fee.
const SECTIONS = [
  ["summary", "Headline numbers", "Price, value fixed up, rehab"],
  ["property", "Property details", "Beds, baths, sqft, year"],
  ["equity", "Room in the deal", "Value fixed up, less price and rehab"],
  ["comps", "Comparable sales", "The sales behind the value"],
  ["scope", "Rehab scope of work", "Line-item budget"],
  ["terms", "Terms", "Closing and inspection dates"],
  ["documents", "Documents", "Comps and rehab PDFs"],
  ["feeBreakdown", "Price breakdown", "Shows buyers your contract price and fee"],
];

// What can go on the tokenless public teaser page. Documents and the price
// breakdown aren't offered — the server locks them off no matter what.
const PUBLIC_SECTIONS = [
  ["summary", "Headline numbers"],
  ["equity", "Room in the deal"],
  ["photos", "Photos & video"],
  ["comps", "Comparable sales"],
  ["scope", "Rehab scope"],
  ["terms", "Terms"],
];

const shortDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const shortDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
/**
 * freshLinkLine(item) → { text, tone } | null — what happened to a link just
 * made for one buyer. Making it only previews the text; `asked` is that Send
 * text was pressed, and only then can one have gone.
 */
export function freshLinkLine(item = {}) {
  const r = item.sendResult;
  if (!r) return null;
  const failed = r.error || r.results?.link?.error;
  if (r.sent) return { text: `Texted to ${item.phone}.`, tone: "ok" };
  if (failed) return { text: /no phone/i.test(failed) ? "No phone number saved for them: copy the link instead." : `The text didn't go: ${failed}`, tone: "error" };
  if (item.asked && r.dryRun) return { text: "Texts are off on the server, so nothing was sent. Copy the link instead.", tone: "error" };
  return null;
}

// One buyer's new link, with the text that would go and the button that sends
// it. Nothing is texted until Send text is pressed, once per buyer.
export function FreshLink({ item, onSend, onDismiss, busy }) {
  const line = freshLinkLine(item);
  const first = item.name?.split(" ")[0] || "them";
  const message = item.sendResult?.preview?.message;
  return (
    <div className="mb-3 rounded-xl border border-emerald-300 bg-emerald-50 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="text-sm font-semibold text-emerald-900">{item.name || "This buyer"}'s own link is ready</div>
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="rounded p-1 text-emerald-800 hover:bg-emerald-100">
          <X size={14} />
        </button>
      </div>
      {!item.sendResult?.sent && message && <p className="mt-1 whitespace-pre-wrap rounded-lg bg-white px-3 py-2 text-sm text-slate-800">{message}</p>}
      {line && <p role="status" className={`mt-2 text-xs font-semibold ${line.tone === "ok" ? "text-emerald-800" : "text-red-700"}`}>{line.text}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {item.phone && !item.sendResult?.sent && (
          <button type="button" disabled={busy} onClick={onSend} className={BTN_PRIMARY}><Send size={13} /> Send text to {first}</button>
        )}
        <CopyButton value={item.link} className={`${BTN_CLS} bg-white`} />
        <span className="text-xs text-emerald-900">{item.sendResult?.sent ? "" : "Not sent yet. "}This link is shown once: copy it now if you want it.</span>
      </div>
    </div>
  );
}

// The three figures on the buyer's headline strip, editable right here. Each
// follows the offer until the operator types a number, which pins it on the
// room: the offer can move and the room keeps saying what was typed. "Follow
// the offer" unpins it. Spread is never typed — it's the other three, and
// showing it live is how the operator sees what a change does before an
// buyer does. Contract price isn't offered: that's the signed agreement,
// and a pinned purchase price moves the fee, not the contract.
const HEADLINE_FIGURES = [
  ["investorPrice", "Buyer pays", "Contract price plus our fee"],
  ["arv", "Worth fixed up", ""],
  ["repairs", "Rehab", ""],
];

function MoneyField({ value, pinned, disabled, onSave, onUnpin, label, hint }) {
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);
  const shown = editing ? text : (value > 0 ? fmtMoney(value) : "");
  const commit = () => {
    setEditing(false);
    const v = Math.round(Number(String(text).replace(/[^0-9.]/g, "")));
    if (!Number.isFinite(v) || v === Math.round(Number(value) || 0)) return;
    onSave(v);
  };
  return (
    <div>
      <span className={LABEL_CLS}>{label}</span>
      <input aria-label={label} className={`${INPUT_CLS} tabular-nums`} inputMode="numeric" value={shown} disabled={disabled}
        placeholder="—"
        onFocus={() => { setText(value > 0 ? String(Math.round(value)) : ""); setEditing(true); }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } if (e.key === "Escape") { setEditing(false); e.target.blur(); } }} />
      <span className="mt-0.5 block text-xs text-slate-500">
        {pinned ? (
          <>
            <span className="font-semibold text-amber-700">Set here</span>
            {" · "}
            <button type="button" disabled={disabled} onClick={onUnpin} className="text-blue-700 hover:underline disabled:opacity-50">
              Follow the offer
            </button>
          </>
        ) : (hint || "Follows the offer")}
      </span>
    </div>
  );
}

function HeadlineNumbers({ room, busy, onSave }) {
  const n = room?.snapshot?.numbers || {};
  const pins = room?.snapshot?.overrides || {};
  const spread = Math.round((Number(n.arv) || 0) - (Number(n.investorPrice) || 0) - (Number(n.repairs) || 0));
  return (
    <div className="mt-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {HEADLINE_FIGURES.map(([key, label, hint]) => (
          <MoneyField key={key} label={label} hint={hint} value={n[key]} pinned={pins[key] > 0} disabled={busy}
            onSave={(v) => onSave({ numbers: { [key]: v } })}
            onUnpin={() => onSave({ numbers: { [key]: null } })} />
        ))}
        <div>
          <span className={LABEL_CLS}>Room in the deal</span>
          <div className={`rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold tabular-nums ${spread > 0 ? "text-emerald-700" : "text-slate-500"}`}>
            {n.arv > 0 && n.investorPrice > 0 ? fmtMoney(spread) : "—"}
          </div>
          <span className="mt-0.5 block text-xs text-slate-500">Value less price and rehab</span>
        </div>
      </div>
      {n.contractPrice > 0 && (
        <p className="mt-1.5 text-xs text-slate-500">
          Contract price {fmtMoney(n.contractPrice)} · our fee {fmtMoney(n.assignmentFee)}. Typing what the buyer pays moves the fee, not the contract.
        </p>
      )}
    </div>
  );
}

// Videos for one deal — the walkthrough the operator shot on their phone. They
// belong to the offer like photos do, and the buyer page reads them live,
// where they sit in the gallery as poster tiles and play inside the viewer.
//
// A clip is a few hundred MB, so it goes up in parts: one request per part,
// which means a flaky connection retries a part rather than the file, and the
// bar below shows real progress rather than a spinner.
const VIDEO_ACCEPT = "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";
const fmtClock = (secs) => {
  const t = Math.max(0, Math.round(Number(secs) || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

function VideosPane({ offerId, busy, setBusy, onError }) {
  const [videos, setVideos] = useState(null);
  const [progress, setProgress] = useState(null); // { name, pct } | { name, label }
  const fileRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setVideos(null);
    listOfferVideos(offerId)
      .then((v) => { if (!cancelled) setVideos(v); })
      .catch(() => { if (!cancelled) setVideos([]); });
    return () => { cancelled = true; };
  }, [offerId]);

  async function addFile(file) {
    if (!file) return;
    setBusy(true);
    onError("");
    let started = null;
    try {
      setProgress({ name: file.name, label: "Reading the video…" });
      const meta = await probeVideo(file);
      // Safari reports .mov as video/quicktime; some browsers report nothing
      // at all for it, so fall back to the extension.
      const contentType = file.type
        || (/\.mov$/i.test(file.name) ? "video/quicktime" : /\.webm$/i.test(file.name) ? "video/webm" : "video/mp4");
      const { video, partBytes } = await beginOfferVideo(offerId, { name: file.name, contentType, sizeBytes: file.size });
      started = video;
      const total = Math.ceil(file.size / partBytes);
      const parts = [];
      for (let n = 1; n <= total; n++) {
        const slice = file.slice((n - 1) * partBytes, Math.min(file.size, n * partBytes));
        // One retry per part: a dropped connection mid-upload is the common
        // failure, and recovering costs one part, not the file.
        let etag;
        try { etag = await uploadOfferVideoPart(offerId, video.id, n, slice); }
        catch { etag = await uploadOfferVideoPart(offerId, video.id, n, slice); }
        parts.push({ n, etag });
        setProgress({ name: file.name, pct: Math.round((n / total) * 100) });
      }
      setProgress({ name: file.name, label: "Finishing…" });
      await completeOfferVideo(offerId, video.id, { parts, ...meta });
      started = null;
      setVideos(await listOfferVideos(offerId));
    } catch (e) {
      // A half-sent video is worse than none: the list would show a ghost.
      if (started) await deleteOfferVideo(offerId, started.id).catch(() => {});
      onError(e.message);
    } finally {
      setProgress(null);
      setBusy(false);
    }
  }

  const remove = async (id) => {
    setBusy(true);
    onError("");
    try { setVideos(await deleteOfferVideo(offerId, id)); } catch (e) { onError(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="mb-4 rounded-xl border border-slate-200 p-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className={HEAD_CLS}>Video</h3>
        <span className="text-xs text-slate-500">
          {progress ? (progress.label || `Uploading ${progress.name} · ${progress.pct}%`)
            : videos?.length ? `${videos.length} video${videos.length === 1 ? "" : "s"} · shown with the photos`
            : ""}
        </span>
      </div>
      {progress?.pct != null && (
        <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-blue-600 transition-[width]" style={{ width: `${progress.pct}%` }} />
        </div>
      )}
      {videos === null ? (
        <div className="flex justify-center py-4"><Loader2 size={16} className="animate-spin text-slate-400" /></div>
      ) : (
        <>
          {videos.length > 0 && (
            <div className="mb-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
              {videos.map((v) => (
                <div key={v.id} className="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                  {v.status === "ready" ? (
                    <a href={offerVideoStreamUrl(offerId, v.id)} target="_blank" rel="noopener noreferrer" title="Play in a new tab">
                      <img src={offerVideoPosterUrl(offerId, v.id, "thumb")} alt="" loading="lazy"
                        className="block aspect-[3/2] w-full object-cover" />
                      <span className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-slate-900/85 px-1.5 py-0.5 text-xs font-bold tabular-nums text-white">
                        <Play size={9} className="fill-current" />{v.durationS ? fmtClock(v.durationS) : "Video"}
                      </span>
                    </a>
                  ) : (
                    <div className="flex aspect-[3/2] items-center justify-center px-2 text-center text-xs font-semibold uppercase tracking-wide text-slate-400">
                      Upload didn't finish
                    </div>
                  )}
                  <div className="absolute inset-x-0 top-0 flex justify-end bg-slate-900/70 p-1 transition focus-within:opacity-100 group-hover:opacity-100 lg:opacity-0">
                    <button type="button" disabled={busy} title="Delete this video" aria-label="Delete this video" onClick={() => remove(v.id)}
                      className="rounded px-1 text-white hover:bg-red-500/70 disabled:opacity-30"><Trash2 size={12} /></button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy} className={BTN_CLS} onClick={() => fileRef.current?.click()}>
              {progress ? <Loader2 size={13} className="animate-spin" /> : <Video size={13} />}
              {videos.length ? "Add another video" : "Add a video"}
            </button>
            <input ref={fileRef} type="file" accept={VIDEO_ACCEPT} className="hidden"
              onChange={(e) => { addFile(e.target.files?.[0]); e.target.value = ""; }} />
            <span className="text-xs text-slate-500">MP4, MOV or WebM · up to 500 MB</span>
          </div>

          <p className="mt-2 text-xs text-slate-500">
            iPhone: film in "Most Compatible", or export as MP4, so it plays on every buyer's phone.
          </p>
        </>
      )}
    </div>
  );
}

// Photos for one deal. They belong to the OFFER, so they survive rebuilding or
// re-sending the page — and the buyer page reads them live, which is why
// a delete here disappears from every link immediately.
//
// Order is the whole interface: photo #1 is the hero on the deal page and the
// thumbnail on the all-deals page. There's no separate "hero" flag to drift.
function PhotosPane({ offerId, busy, setBusy, onError }) {
  const [photos, setPhotos] = useState(null);
  const [uploading, setUploading] = useState(null); // {done, total}
  const [dragging, setDragging] = useState(false);
  const [photoUrl, setPhotoUrl] = useState("");
  const fileRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setPhotos(null);
    listOfferPhotos(offerId)
      .then((p) => { if (!cancelled) setPhotos(p); })
      .catch(() => { if (!cancelled) setPhotos([]); });
    return () => { cancelled = true; };
  }, [offerId]);

  const guard = async (fn) => {
    setBusy(true);
    onError("");
    try { setPhotos(await fn()); } catch (e) { onError(e.message); } finally { setBusy(false); }
  };

  async function addFiles(files) {
    const list = [...files].filter((f) => f.type.startsWith("image/")).slice(0, MAX_PHOTOS_PER_IMPORT);
    if (!list.length) return;
    setBusy(true);
    onError("");
    setUploading({ done: 0, total: list.length });
    const failures = [];
    // Sequential: each photo is its own request, and a phone photo set is big
    // enough that firing them all at once just makes the broker queue anyway.
    for (const [i, file] of list.entries()) {
      try {
        await uploadOfferPhoto(offerId, await propertyPhotoVariants(file));
      } catch (e) {
        failures.push(`${file.name}: ${e.message}`);
      }
      setUploading({ done: i + 1, total: list.length });
    }
    try { setPhotos(await listOfferPhotos(offerId)); } catch { /* keep what we have */ }
    setUploading(null);
    setBusy(false);
    if (failures.length) onError(`${failures.length} photo(s) failed — ${failures[0]}`);
  }

  // A Google Drive FOLDER link stands for every photo inside it, so it has to
  // be expanded into ordinary image links before we know how big this import
  // even is. Expansion is the one step needing the Google API key, which is why
  // it happens on the broker. Anything that isn't a folder link passes through.
  //
  // A folder that won't expand is reported and skipped rather than aborting the
  // batch — a drop can carry several links, and one bad one shouldn't cost the
  // others.
  async function expandFolders(urls, notes) {
    const out = [];
    for (const url of urls) {
      if (!isDriveFolderUrl(url)) { out.push(url); continue; }
      try {
        const r = await expandDriveFolder(offerId, url);
        out.push(...r.files.map((f) => f.url));
        if (r.skipped) notes.push(`${r.skipped} item(s) in that folder aren't photos and were left behind`);
        // r.files.length, not our own cap: either end can be the one that
        // truncated, and quoting the wrong number is worse than no number.
        if (r.truncated) notes.push(`that folder holds more than ${r.files.length} photos — only the first ${r.files.length} came in`);
      } catch (e) {
        notes.push(e.message);
      }
    }
    return out;
  }

  // Images dragged in from another browser tab, pasted as links, or named
  // wholesale by a Drive folder link. A cross-origin drag hands over a URL
  // rather than the file, and the browser can't fetch that URL itself (CORS),
  // so the broker pulls the bytes and we resize them through the very same
  // path a picked file takes.
  async function addUrls(urls) {
    const given = [...new Set(urls.map((u) => u.trim()).filter(Boolean))];
    if (!given.length) return;
    setBusy(true);
    onError("");

    // Reading a folder is a network round trip of its own, and a silent pause
    // before a progress bar appears reads as a hang.
    const notes = [];
    if (given.some(isDriveFolderUrl)) setUploading({ done: 0, total: 0, label: "Reading the Drive folder…" });
    const expanded = [...new Set(await expandFolders(given, notes))];
    const list = expanded.slice(0, MAX_PHOTOS_PER_IMPORT);
    if (expanded.length > list.length) {
      notes.push(`${expanded.length} photos is more than the ${MAX_PHOTOS_PER_IMPORT} this takes at once — the rest were left behind`);
    }

    if (!list.length) {
      setUploading(null);
      setBusy(false);
      onError(notes[0] || "nothing to import from that link");
      return;
    }

    setUploading({ done: 0, total: list.length });
    const failures = [];
    for (const [i, url] of list.entries()) {
      try {
        const dataUrl = await fetchOfferPhotoFromUrl(offerId, url);
        const blob = await (await fetch(dataUrl)).blob();
        await uploadOfferPhoto(offerId, await propertyPhotoVariants(blob));
      } catch (e) {
        failures.push(e.message);
      }
      setUploading({ done: i + 1, total: list.length });
    }
    try { setPhotos(await listOfferPhotos(offerId)); } catch { /* keep what we have */ }
    setUploading(null);
    setBusy(false);
    // One bad link is the common case (an album page, a private photo), so lead
    // with why rather than a count. Folder notes ride along behind it — they
    // explain a smaller-than-expected import, which otherwise looks like a bug.
    if (failures.length) {
      notes.unshift(failures.length === 1 ? failures[0] : `${failures.length} links failed — ${failures[0]}`);
    }
    if (notes.length) onError(notes.join(" · "));
  }

  // A drop can carry real files (from the desktop) or just a URL (from another
  // tab). Prefer files; fall back to whatever URL the browser exposed.
  function onDrop(e) {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    const dt = e.dataTransfer;
    if (dt.files?.length) { addFiles(dt.files); return; }
    const uriList = dt.getData("text/uri-list") || "";
    const plain = dt.getData("text/plain") || "";
    const fromHtml = [...(dt.getData("text/html") || "").matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);
    const urls = [
      ...uriList.split(/\r?\n/).filter((l) => l && !l.startsWith("#")),
      ...fromHtml,
      ...(plain.startsWith("http") ? [plain] : []),
    ];
    if (urls.length) addUrls(urls);
    else onError("That drop didn't carry an image or a link — try dragging the photo itself.");
  }

  const move = (id, delta) => guard(() => {
    const ids = photos.map((p) => p.id);
    const i = ids.indexOf(id);
    const to = i + delta;
    if (i < 0 || to < 0 || to >= ids.length) return Promise.resolve(photos);
    ids.splice(to, 0, ids.splice(i, 1)[0]);
    return reorderOfferPhotos(offerId, ids);
  });
  const makeHero = (id) => guard(() =>
    reorderOfferPhotos(offerId, [id, ...photos.map((p) => p.id).filter((x) => x !== id)]));

  return (
    <div className="mb-4 rounded-xl border border-slate-200 p-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className={HEAD_CLS}>Photos</h3>
        <span className="text-xs text-slate-500">
          {uploading ? (uploading.label || `Uploading ${uploading.done}/${uploading.total}…`)
            : photos?.length ? `${photos.length} photo${photos.length === 1 ? "" : "s"} · first one is the cover`
            : ""}
        </span>
      </div>

      {photos === null ? (
        <div className="flex justify-center py-4"><Loader2 size={16} className="animate-spin text-slate-400" /></div>
      ) : (
        <>
          {photos.length > 0 && (
            <div className="mb-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
              {photos.map((p, i) => (
                <div key={p.id} className="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                  <img src={offerPhotoUrl(offerId, p.id, "thumb")} alt="" loading="lazy"
                    className="block aspect-[3/2] w-full object-cover" />
                  {i === 0 && (
                    <span className="absolute left-1 top-1 rounded bg-slate-900/85 px-1.5 py-0.5 text-xs font-bold text-white">
                      COVER
                    </span>
                  )}
                  <div className="absolute inset-x-0 bottom-0 flex justify-center gap-0.5 bg-slate-900/70 p-1 transition focus-within:opacity-100 group-hover:opacity-100 lg:opacity-0">
                    <button type="button" disabled={busy || i === 0} title="Move earlier" aria-label="Move earlier"
                      onClick={() => move(p.id, -1)}
                      className="rounded px-1.5 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-30">←</button>
                    <button type="button" disabled={busy || i === 0} title="Make this the cover" aria-label="Make this the cover"
                      onClick={() => makeHero(p.id)}
                      className="rounded px-1 text-white hover:bg-white/20 disabled:opacity-30"><Star size={12} /></button>
                    <button type="button" disabled={busy || i === photos.length - 1} title="Move later" aria-label="Move later"
                      onClick={() => move(p.id, 1)}
                      className="rounded px-1.5 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-30">→</button>
                    <button type="button" disabled={busy} title="Delete this photo" aria-label="Delete this photo"
                      onClick={() => guard(() => deleteOfferPhoto(offerId, p.id))}
                      className="rounded px-1 text-white hover:bg-red-500/70 disabled:opacity-30"><Trash2 size={12} /></button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy} className={BTN_CLS} onClick={() => fileRef.current?.click()}>
              {uploading ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
              {photos.length ? "Add more photos" : "Add photos"}
            </button>
            <input ref={fileRef} type="file" accept="image/*" multiple className="hidden"
              onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
            <span className="text-xs text-slate-500">or drag one in from another tab</span>
          </div>

          {/* Drop target + link box. Paste works here too: an image on the
              clipboard arrives as a file, a copied address as text. */}
          <div
            onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onPaste={(e) => {
              if (busy) return;
              const files = [...(e.clipboardData?.files || [])];
              if (files.length) { e.preventDefault(); addFiles(files); return; }
              const text = e.clipboardData?.getData("text") || "";
              if (/^https?:\/\/\S+$/i.test(text.trim())) { e.preventDefault(); addUrls([text]); }
            }}
            className={`mt-2 rounded-lg border border-dashed p-2.5 transition-colors ${
              dragging ? "border-blue-500 bg-blue-50" : "border-slate-300"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Photo link"
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-blue-500 focus:outline-none"
                placeholder={dragging ? "Drop it anywhere in this box" : "…or paste an image link, or a Drive folder"}
                value={photoUrl} disabled={busy}
                onChange={(e) => setPhotoUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !photoUrl.trim()) return;
                  e.preventDefault();
                  addUrls([photoUrl]);
                  setPhotoUrl("");
                }}
              />
              <button type="button" disabled={busy || !photoUrl.trim()} className={BTN_CLS}
                onClick={() => { addUrls([photoUrl]); setPhotoUrl(""); }}>
                Add
              </button>
            </div>
          </div>

          <p className="mt-2 text-xs text-slate-500">
            Your own photos only: listing photos from Zillow or the MLS are the photographer's copyright.
            A link has to point at the image itself, not an album. A Google Drive folder link brings in every
            photo in it, if the folder is shared with "Anyone with the link".
          </p>
        </>
      )}
    </div>
  );
}

export default function DataroomModal({ offer, onClose }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [room, setRoom] = useState(null);       // full room incl. snapshot + invites
  const [events, setEvents] = useState([]);
  const [fresh, setFresh] = useState([]);       // just-minted links, newest first
  const [draft, setDraft] = useState({ headline: "", notes: "" });
  const [portfolio, setPortfolio] = useState(null);     // { shareLink, listedCount, views }

  const dealInvestors = offer.deal?.investors || [];

  // The newest page for this offer, if one exists.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rooms = await listDatarooms(offer.id);
        if (!cancelled && rooms.length) {
          const full = await getDataroom(rooms[0].id);
          if (cancelled) return;
          setRoom(full.dataroom);
          setEvents(full.events || []);
        }
      } catch (e) { if (!cancelled) setError(e.message); }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [offer.id]);
  // The page that lists every deal, for More. Never blocks the screen.
  const loadPortfolio = () => getDataroomPortfolio().then(setPortfolio).catch(() => {});
  useEffect(() => { loadPortfolio(); }, []);

  const run = async (fn) => {
    setError(""); setBusy(true);
    try { return await fn(); }
    catch (e) { setError(e.message); return null; }
    finally { setBusy(false); }
  };

  const reload = async () => {
    const full = await getDataroom(room.id);
    setRoom(full.dataroom);
    setEvents(full.events || []);
    loadPortfolio();
  };

  async function build() {
    await run(async () => {
      const created = await createDataroom({ offerId: offer.id, headline: draft.headline, notes: draft.notes });
      const full = await getDataroom(created.id);
      setRoom(full.dataroom);
      setEvents(full.events || []);
      loadPortfolio();
    });
  }

  const sections = room?.snapshot?.sections || {};

  async function toggleSection(key) {
    await run(async () => {
      const next = { ...sections, [key]: !sections[key] };
      setRoom((r) => ({ ...r, snapshot: { ...r.snapshot, sections: next } }));
      await updateDataroom(room.id, { sections: next });
    });
  }

  // What the tokenless public teaser (the website's deal page) may show.
  // Server-normalized: documents and the price breakdown can never go public.
  const publicSections = room?.publicSections || {};

  async function togglePublicSection(key) {
    await run(async () => {
      const next = { ...publicSections, [key]: !publicSections[key] };
      setRoom((r) => ({ ...r, publicSections: next }));
      await updateDataroom(room.id, { publicSections: next });
    });
  }

  async function saveText(patch) {
    await run(async () => {
      const saved = await updateDataroom(room.id, patch);
      setRoom((r) => ({ ...saved, invites: r.invites }));
    });
  }

  /* ---- external links shown to buyers ---- */
  // A tour, a Drive folder of inspection reports, a county parcel page. Stored
  // on the room (not the offer), so "Refresh from the offer" leaves them alone.
  const links = Array.isArray(room?.snapshot?.links) ? room.snapshot.links : [];
  const [linkDraft, setLinkDraft] = useState({ label: "", url: "" });

  async function addLink() {
    const url = linkDraft.url.trim();
    if (!url) return;
    // Prepend https:// when the operator pastes a bare host — the server only
    // accepts http/https and would otherwise reject "matterport.com/foo".
    const href = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `https://${url}`;
    try {
      const u = new URL(href);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad scheme");
    } catch {
      setError("That doesn't look like a web address — links must start with http:// or https://");
      return;
    }
    await saveText({ links: [...links, { label: linkDraft.label.trim(), url: href }] });
    setLinkDraft({ label: "", url: "" });
  }
  const removeLink = (id) => saveText({ links: links.filter((l) => l.id !== id) });

  // Making a buyer's link never texts it: the server hands back the message it
  // would send (dryRun), and Send text on that row is what sends it.
  const showFresh = (r) => setFresh((f) => [{
    inviteId: r.invite.id, link: r.link, name: r.invite.name, phone: r.invite.phone, sendResult: r.send,
  }, ...f.filter((x) => x.inviteId !== r.invite.id)]);
  async function invite(contact) {
    await run(async () => {
      showFresh(await createDataroomInvite(room.id, { contactId: contact.id, name: contact.name, phone: contact.phone, send: true, dryRun: true }));
      await reload();
    });
  }
  async function sendFresh(item) {
    await run(async () => {
      const r = await sendDataroomInvite(room.id, item.inviteId, { token: item.link.split("/d/")[1], dryRun: false });
      setFresh((f) => f.map((x) => (x.inviteId === item.inviteId ? { ...x, asked: true, sendResult: r.send } : x)));
      await reload();
    });
  }
  async function reissue(inv) {
    if (!window.confirm(`Make ${inv.name || "this buyer"} a new link? The one they have stops working.`)) return;
    await run(async () => {
      showFresh(await reissueDataroomInvite(room.id, inv.id, { send: true, dryRun: true }));
      await reload();
    });
  }

  const invites = room?.invites || [];
  const existingIds = new Set(invites.filter((i) => i.status === "active").map((i) => i.contactId));
  const n = room?.snapshot?.numbers || {};

  const on = room?.status !== "revoked";
  const linkRow = (value, title) => (
    <div className="flex flex-wrap items-center gap-2">
      <input readOnly value={value || ""} aria-label={title} onFocus={(e) => e.target.select()}
        className="min-w-[12rem] flex-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 font-mono text-xs" />
      <CopyButton value={value || ""} className={`${BTN_CLS} shrink-0 bg-white`} />
      <a href={value || "#"} target="_blank" rel="noreferrer" className={`${BTN_CLS} shrink-0 bg-white`}>
        <Eye size={13} /> View
      </a>
    </div>
  );
  const textField = (key, label, Tag, more) => (
    <label className="block">
      <span className={LABEL_CLS}>{label}</span>
      <Tag className={INPUT_CLS} {...more}
        {...(room ? { defaultValue: room.snapshot?.[key] || "", onBlur: (e) => e.target.value !== (room.snapshot?.[key] || "") && saveText({ [key]: e.target.value }) }
          : { value: draft[key], onChange: (e) => setDraft((d) => ({ ...d, [key]: e.target.value })) })} />
    </label>
  );
  const words = (
    <div className="space-y-3">
      {textField("headline", "Headline (optional)", "input", { maxLength: 120, placeholder: "4/2.5 in Sumner, inspection done" })}
      {textField("notes", "What buyers should know (optional)", "textarea", { rows: 3, maxLength: 2000, placeholder: "Seller is relocating and wants a fast close. Vacant at closing." })}
    </div>
  );
  const CARD = "mb-4 rounded-xl border border-slate-200 p-3";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-2 sm:p-8" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Buyer page" className="w-full max-w-3xl rounded-2xl bg-white p-4 shadow-xl sm:p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold">Buyer page</h2>
            <div className="text-sm text-slate-600">
              {offer.address || "Deal"}
              {room && n.investorPrice > 0 ? ` · buyer pays ${fmtMoney(n.investorPrice)}` : ""}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Back to the deal" className="rounded p-1.5 text-slate-500 hover:bg-slate-100">
            <X size={18} />
          </button>
        </div>

        {error && <div role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

        {loading ? (
          <div className="flex items-center gap-2 py-10 text-sm text-slate-600">
            <Loader2 size={16} className="animate-spin" /> Loading…
          </div>
        ) : !room ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-700">
              One web page with this house's photos, numbers, comps and rehab, at a link you can send any buyer.
              Nobody can find it without the link, you see how often it's opened, and you can turn it off.
            </p>
            {words}
            <button type="button" onClick={build} disabled={busy} className={BTN_PRIMARY}>
              {busy && <Loader2 size={14} className="animate-spin" />} Make the buyer page
            </button>
          </div>
        ) : (
          <div>
            {!on && (
              <div className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <span>Every link to this page is turned off.</span>
                <button type="button" disabled={busy} className={BTN_CLS}
                  onClick={() => run(async () => { await revokeDataroom(room.id, false); await reload(); })}>
                  Turn back on
                </button>
              </div>
            )}

            <section className="mb-4 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
              <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3">
                <h3 className={HEAD_CLS}>Link to send buyers</h3>
                <span className="text-xs text-slate-600">
                  {room.shareViews > 0
                    ? `Opened ${room.shareViews}×${room.shareLastViewedAt ? `, last ${shortDateTime(room.shareLastViewedAt)}` : ""}`
                    : "Not opened yet"}
                </span>
              </div>
              {linkRow(room.shareLink, "Link to send buyers")}
              <p className="mt-1.5 text-xs text-slate-600">Anyone with this link can open the page.</p>
            </section>

            <PhotosPane offerId={offer.id} busy={busy} setBusy={setBusy} onError={setError} />
            <VideosPane offerId={offer.id} busy={busy} setBusy={setBusy} onError={setError} />

            <section className={CARD}>
              <h3 className={`${HEAD_CLS} mb-2`}>What it says</h3>
              {words}
              <HeadlineNumbers room={room} busy={busy} onSave={saveText} />
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy} className={BTN_CLS}
                  onClick={() => run(async () => { await updateDataroom(room.id, { refresh: true }); await reload(); })}>
                  <RefreshCw size={12} /> Update from the offer
                </button>
                <span className="text-xs text-slate-600">
                  The numbers follow the offer by themselves. Press this after you change comps or rehab (last updated {shortDateTime(room.snapshot?.builtAt)}).
                </span>
              </div>
            </section>

            <section className={CARD}>
              <h3 className={HEAD_CLS}>Text one buyer their own link</h3>
              <p className="mb-2 text-xs text-slate-600">
                It has their name on it, so you can see when they open it. Pick a buyer to read the text first: nothing goes until you press Send.
              </p>
              {on && (
                <ContactSearch busy={busy} placeholder="Find a buyer in your contacts" isTaken={(c) => existingIds.has(c.id)} takenLabel="has a link" onPick={invite} />
              )}
              {on && dealInvestors.some((d) => !existingIds.has(d.contactId)) && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                  <span>On this deal:</span>
                  {dealInvestors.filter((d) => !existingIds.has(d.contactId)).map((d) => (
                    <button key={d.contactId} type="button" disabled={busy}
                      className="rounded-full border border-slate-300 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      onClick={() => invite({ id: d.contactId, name: d.name })}>
                      {d.name}
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-3">
                {fresh.map((item) => (
                  <FreshLink key={item.inviteId + item.link} item={item} busy={busy}
                    onSend={() => sendFresh(item)}
                    onDismiss={() => setFresh((f) => f.filter((x) => x.inviteId !== item.inviteId))} />
                ))}
              </div>
              {invites.length > 0 && (
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {invites.map((i) => {
                    const off = i.status === "revoked";
                    return (
                      <div key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium">
                            <span className={off || i.expired ? "text-slate-500 line-through" : ""}>{i.name || i.contactId}</span>
                            {(off || i.expired) && <span className="ml-2 rounded-full bg-slate-200 px-1.5 py-0.5 text-xs font-semibold text-slate-700">{off ? "turned off" : "expired"}</span>}
                          </div>
                          <div className="text-xs text-slate-600">
                            {i.viewCount > 0
                              ? <span className="font-medium text-emerald-700">Opened {i.viewCount}×, last {shortDateTime(i.lastViewedAt)}</span>
                              : i.sentAt ? `Texted ${shortDateTime(i.sentAt)}, not opened yet` : "Not texted"}
                            {i.expiresAt && !i.expired ? ` · works until ${shortDate(i.expiresAt)}` : ""}
                          </div>
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          <button type="button" disabled={busy} className={BTN_CLS} onClick={() => reissue(i)}
                            title="Makes them a new link. The old one stops working">
                            <RefreshCw size={12} /> New link
                          </button>
                          <button type="button" disabled={busy} className={BTN_CLS}
                            onClick={() => run(async () => { await revokeDataroomInvite(room.id, i.id, !off); await reload(); })}>
                            <ShieldOff size={12} /> {off ? "Turn back on" : "Turn off"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <details className="rounded-xl border border-slate-200">
              <summary className="px-3 py-2.5 text-sm font-semibold text-slate-900">More</summary>
              <div className="space-y-5 border-t border-slate-100 p-3">
                <section>
                  <h3 className={`${HEAD_CLS} mb-1.5`}>What buyers see</h3>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {SECTIONS.map(([key, label, hint]) => (
                      <label key={key} className="flex items-start gap-2 text-sm">
                        <input type="checkbox" checked={Boolean(sections[key])} disabled={busy} className="mt-0.5 h-4 w-4"
                          onChange={() => toggleSection(key)} />
                        <span>
                          <span className={key === "feeBreakdown" && sections[key] ? "font-semibold text-amber-800" : ""}>{label}</span>
                          <span className="block text-xs text-slate-500">{hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  {sections.feeBreakdown && (
                    <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                      Buyers will see your contract price and our fee.
                    </p>
                  )}
                </section>

                <section>
                  <h3 className={HEAD_CLS}>Extra links</h3>
                  <p className="mb-2 text-xs text-slate-600">A 3D tour, a folder of inspection reports, the county's parcel page.</p>
                  {links.length > 0 && (
                    <div className="mb-2 space-y-1">
                      {links.map((l) => (
                        <div key={l.id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm">
                          <span className="min-w-0 flex-1 truncate font-medium">{l.label}</span>
                          <a href={l.url} target="_blank" rel="noreferrer"
                            className="min-w-0 max-w-[45%] truncate text-xs text-blue-700 hover:underline" title={l.url}>
                            {l.host || l.url}
                          </a>
                          <button type="button" disabled={busy} onClick={() => removeLink(l.id)} aria-label={`Remove ${l.label}`}
                            className="shrink-0 rounded p-0.5 text-slate-500 hover:text-red-600">
                            <X size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <input className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none" aria-label="What to call the link" placeholder="Name" maxLength={80}
                      value={linkDraft.label} onChange={(e) => setLinkDraft((d) => ({ ...d, label: e.target.value }))} />
                    <input className="min-w-[10rem] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none" aria-label="The link" placeholder="https://…" maxLength={600}
                      value={linkDraft.url} onChange={(e) => setLinkDraft((d) => ({ ...d, url: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } }} />
                    <button type="button" onClick={addLink} disabled={busy || !linkDraft.url.trim() || links.length >= 12}
                      className={BTN_CLS} title={links.length >= 12 ? "12 links is the limit" : "Add this link"}>
                      <Plus size={12} /> Add
                    </button>
                  </div>
                </section>

                <section>
                  <h3 className={HEAD_CLS}>On your website</h3>
                  <p className="mb-2 text-xs text-slate-600">The short version anyone can open from your site. It never shows documents or the price breakdown.</p>
                  <label className="mb-2 flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!room.unlisted} disabled={busy} className="h-4 w-4"
                      onChange={(e) => run(async () => {
                        await updateDataroom(room.id, { unlisted: !e.target.checked });
                        await reload();
                      })} />
                    List this house on the all-deals page and your site
                  </label>
                  {!room.unlisted && (
                    <>
                      {linkRow(room.teaserLink, "Website version")}
                      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
                        {PUBLIC_SECTIONS.map(([key, label]) => (
                          <label key={key} className="flex items-center gap-2 text-xs">
                            <input type="checkbox" checked={Boolean(publicSections[key])} disabled={busy}
                              className="h-3.5 w-3.5" onChange={() => togglePublicSection(key)} />
                            <span>{label}</span>
                          </label>
                        ))}
                      </div>
                    </>
                  )}
                </section>

                {portfolio?.shareLink && (
                  <section>
                    <h3 className={HEAD_CLS}>Every deal on one page</h3>
                    <p className="mb-2 text-xs text-slate-600">
                      {portfolio.listedCount} listed{portfolio.views > 0 ? `, opened ${portfolio.views}×` : ""}. It keeps itself up to date: send it once.
                    </p>
                    {linkRow(portfolio.shareLink, "Every deal on one page")}
                  </section>
                )}

                {events.length > 0 && (
                  <details>
                    <summary className="text-sm font-semibold text-slate-900">Who opened it ({events.length})</summary>
                    <div className="mt-2 max-h-52 overflow-y-auto rounded-lg border border-slate-200 text-xs">
                      {events.map((e) => (
                        <div key={e.id} className="flex justify-between gap-3 border-b border-slate-100 px-2.5 py-1.5 last:border-0">
                          <span>
                            <span className="font-semibold">{String(e.kind || "").replace(/_/g, " ")}</span>
                            {e.detail?.name ? ` · ${e.detail.name}` : ""}
                            {e.detail?.kind ? ` · ${e.detail.kind}` : ""}
                          </span>
                          <span className="shrink-0 text-slate-500">{shortDateTime(e.createdAt)}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                <section>
                  <h3 className={`${HEAD_CLS} mb-1.5`}>Links</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      A buyer's own link works for
                      <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs" value={room.defaultExpiryDays || 14} disabled={busy}
                        onChange={(e) => saveText({ expiryDays: Number(e.target.value) })}>
                        {[...new Set([3, 7, 14, 30, 60, 90, room.defaultExpiryDays || 14])].sort((x, y) => x - y).map((d) => <option key={d} value={d}>{d} days</option>)}
                      </select>
                    </label>
                    {on && (
                      <button type="button" disabled={busy} className={BTN_CLS}
                        onClick={() => window.confirm("Make a new link to send buyers? The one you've already sent stops working.")
                          && run(async () => { await rotateDataroomShareLink(room.id); await reload(); })}>
                        <RefreshCw size={12} /> Make a new link
                      </button>
                    )}
                    {on && (
                      <button type="button" disabled={busy} className={`${BTN_CLS} text-red-700`}
                        onClick={() => window.confirm("Turn off every link to this page? Buyers who have one can't open it until you turn them back on.")
                          && run(async () => { await revokeDataroom(room.id, true); await reload(); })}>
                        <Trash2 size={12} /> Turn off every link
                      </button>
                    )}
                  </div>
                </section>
              </div>
            </details>
          </div>
        )}
      </div>
    </div>
  );
}
