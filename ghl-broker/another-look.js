// another-look.js: houses we told an agent we're passing on, that nobody ever priced.
//
// Matt, 2026-12-29: "build the took another look list". The bot's pass note went out on about 45
// houses that only sat too long. Grok Bot prices them (visual-underwrite.js), this reads each
// thread, and the list shows the number and the text. An offer leaves when a person presses Send
// on its row, or by itself with settings.grokOffers.anotherLook on (Matt, 2026-12-30: "the
// conversational ai should just send these"; sendAnotherLooks below). That switch ships off.
import { toldWePass, closedForQuiet } from "./shared/held-underwrites.js";
import { anotherLookText } from "./shared/offer-send-text.js";
import { oneAgentsHouse } from "./shared/us-address.js";
import { anotherLookSendsOn } from "./shared/offer-calc.js";
import { effectiveStatus } from "./shared/offer-status.js";
import { alreadyMade, draftHold, grokNumber, stop, threadHold, SEND_TRIES_MS } from "./grok-offers.js";
import { recordError } from "./app-errors.js";

const READS_A_PASS = 8;
const http = (code, msg) => Object.assign(new Error(msg), { http: code });

/** reopened(offer) → the draft it was before it was closed. Pure. */
export function reopened(o) {
  const { retired: _r, statusNote: _n, passReason: _p, passNote: _t, anotherLook: _a, ...was } = o;
  return { ...was, status: "draft" };
}

async function toldRows(store, locationId) {
  const lean = (await store.listOffers(locationId, { limit: 5000, lean: true })).filter(toldWePass);
  return (await Promise.all(lean.map((o) => store.getOffer(o.id)))).filter(toldWePass);
}
const heardAt = (drafts) => Math.max(0, ...drafts.filter((d) => String(d?.inbound || "").trim()).map((d) => Date.parse(d.createdAt) || 0));
const readStands = (o, heard = 0) => o.anotherLook?.jobId === o.draft?.grok?.jobId && Date.parse(o.anotherLook?.at || "") >= heard;

/**
 * readAnotherLooks({ store, locationId, saved, deps, now }) → { read }
 *
 * Every tick: for a priced house, does the agent's thread say more than our own "we're passing"?
 * Kept on the row as `anotherLook { at, jobId, why }` until they write again or Grok looks again.
 * deps.optedOut(offer) → true; deps.turnedDown(offer) → why not, or "", throwing when unread.
 */
export async function readAnotherLooks({ store, locationId, saved = {}, deps, now = Date.now() }) {
  let read = 0;
  for (const o of await toldRows(store, locationId)) {
    if (read >= READS_A_PASS) break;
    const was = reopened(o);
    if (o.anotherLook?.dismissed || draftHold(was) || grokNumber(was, saved).why) continue;
    try {
      const [drafts, events, book] = await Promise.all([
        store.listReplyDrafts(locationId, { contactId: o.contactId, limit: 40 }),
        store.listContactEvents(locationId, o.contactId, { limit: 200 }),
        store.listOffers(locationId, { contactId: o.contactId, limit: 500, lean: true }),
      ]);
      if (readStands(o, heardAt(drafts))) continue;
      const hold = threadHold({ drafts, events, book: book.filter((x) => !toldWePass(x) && !closedForQuiet(x)), offer: was, now, ourPassOk: true });
      // A hold that lifts by itself (a reply on its way, our own question still open) isn't kept: the next tick looks again.
      if (hold?.wait && heardAt(drafts)) continue;
      read++;
      const why = (await deps.optedOut(o)) ? "they asked us to stop" : hold?.why || (await deps.turnedDown(was)) || "";
      const full = await store.getOffer(o.id);
      if (toldWePass(full)) await store.updateOffer(o.id, { ...full, anotherLook: { ...full.anotherLook, at: new Date(now).toISOString(), jobId: o.draft.grok.jobId, why } });
    } catch (err) { await recordError(store, { locationId, area: "another-look", err, context: { offerId: o.id } }); }
  }
  return { read };
}

/** listAnotherLook({ store, locationId, saved }) → { ready, held, waiting }: priced and clear, priced or looked at with a reason to leave it, and how many Grok hasn't finished. */
export async function listAnotherLook({ store, locationId, saved = {} }) {
  const out = { ready: [], held: [], waiting: 0 };
  const rows = (await toldRows(store, locationId)).filter((o) => !o.anotherLook?.dismissed)
    .sort((a, b) => Number(Boolean(b.draft?.grok)) - Number(Boolean(a.draft?.grok)) || String(b.createdAt).localeCompare(String(a.createdAt)));
  const seen = [];
  for (const o of rows) {
    if (seen.some((x) => x.contactId === o.contactId && oneAgentsHouse(x.address, o.address))) continue;
    seen.push(o);
    const was = reopened(o), g = o.draft?.grok, n = grokNumber(was, saved);
    const row = { id: o.id, address: o.address, contactId: o.contactId, contactName: o.contactName || "", toldAt: o.passNote?.sentAt || null,
      arv: g?.arv ?? null, rehab: g?.rehab ?? null, rehabFrom: g?.rehabFrom || "", notes: g?.notes || "" };
    const why = draftHold(was) || (g ? n.why : "");
    if (why) out.held.push({ ...row, why });
    else if (!g || !readStands(o)) out.waiting++;
    else if (o.anotherLook.why) out.held.push({ ...row, amount: n.amount, why: o.anotherLook.why });
    else out.ready.push({ ...row, amount: n.amount, message: anotherLookText({ first: o.contactName, address: o.address, amount: n.amount }) });
  }
  return out;
}

/**
 * sendAnotherLook({ store, locationId, saved, id, amount, message, deps }) → the send's answer
 *
 * A person pressed Send on a row. The number they saw is the number that goes, or nothing does.
 * deps.publish(offer, numbers) → the offer with its paper; deps.send(offer, message).
 */
const sending = new Set();
export async function sendAnotherLook({ store, locationId, saved = {}, id, amount, message, deps }) {
  if (sending.has(id)) throw http(409, "This one is already going out.");
  sending.add(id);
  try {
    const o = await store.getOffer(id);
    if (!o || o.locationId !== locationId) throw http(404, "offer not found");
    if (!toldWePass(o)) throw http(409, "This house has moved since the list loaded. Open it on Offers.");
    const was = reopened(o), n = grokNumber(was, saved);
    const hold = draftHold(was) || n.why;
    if (hold) throw http(409, `No number to send: ${hold}.`);
    if (Math.round(Number(amount)) !== n.amount) throw http(409, "The number changed since the list loaded. Reload and look again.");
    if (!String(message || "").trim()) throw http(400, "The text is empty.");
    const made = await deps.publish(was, n);
    if (Math.round(Number(made.cashAmount)) !== n.amount) throw http(409, "The offer came out at a different number, so it wasn't sent. It's on Offers as not sent.");
    try { return await deps.send(made, String(message).trim()); }
    catch (e) { throw http(e.http || 502, `The offer is made but didn't send${e.detail ? ` (${e.detail})` : ""}. It's on Offers as not sent.`); }
  } finally { sending.delete(id); }
}

/**
 * sendAnotherLooks({ store, locationId, saved, deps, now }) → { sent, rows }
 *
 * The same offer with nobody pressing Send. Off unless settings.grokOffers.anotherLook. Only a row
 * the list calls ready, and checked again here: still closed, the same number, the thread read
 * since they last wrote, nothing in it to hold. One house an agent a pass, in the sending hours.
 * An offer that was made and didn't leave is tried again with the same words for a week, then
 * stays "not sent" on Offers with the reason.
 * deps.canSend(now) → why nothing may leave now, or ""; deps.blocked(offer) → { why, wait } when this
 * person gets nothing by machine (an opt-out; `wait` for a stop of yours, which can be lifted) or null,
 * throwing when the opt-out can't be read;
 * deps.publish(offer, numbers) → the offer with its paper; deps.send(offer, message) → sendOfferDocs' answer.
 */
const going = new Set();
export async function sendAnotherLooks({ store, locationId, saved = {}, deps, now = Date.now() }) {
  if (!anotherLookSendsOn(saved)) return { sent: 0, rows: [], off: true };
  if (going.has(locationId)) return { sent: 0, rows: [], busy: true };
  const closed = await deps.canSend(now);
  if (closed) return { sent: 0, rows: [], closed };
  going.add(locationId);
  try {
    const rows = [], agents = new Set();
    let sent = 0;
    const threadOf = (contactId) => Promise.all([
      store.listReplyDrafts(locationId, { contactId, limit: 40 }),
      store.listContactEvents(locationId, contactId, { limit: 200 }),
      store.listOffers(locationId, { contactId, limit: 500, lean: true }),
    ]);
    const holdOn = (offer, [drafts, events, book]) => threadHold({ drafts, events, book: book.filter((x) => !toldWePass(x) && !closedForQuiet(x)), offer, now, ourPassOk: true });
    const failed = async (row, id, err) => { row.why = "it failed; see the error log"; await recordError(store, { locationId, area: "another-look", err, context: { offerId: id } }); };
    const leave = async (offer, row) => {
      agents.add(offer.contactId);
      const r = await deps.send(offer, anotherLookText({ first: offer.contactName, address: offer.address, amount: offer.cashAmount, askWriteUp: false }));
      if (r?.ok && !r.dryRun && !r.unchanged) {
        const full = await store.getOffer(offer.id);
        await store.updateOffer(full.id, { ...full, grokOffer: { ...full.grokOffer, sentAt: new Date(now).toISOString() } });
        row.sent = r.channels; sent++;
      } else {
        row.why = r?.reason || (r?.dryRun ? "sends are off on the broker" : "already sent");
        if (!r?.dryRun && !r?.unread && !r?.threadUnread) await stop(store, offer.id, row.why);
      }
    };

    // Made on an earlier pass and never left (a thread nobody could read, a crash).
    const unsent = (o) => o?.grokOffer?.anotherLook && !o.grokOffer.stopped && !o.grokOffer.sentAt && effectiveStatus(o) === "new" && !(o.sends || []).length;
    for (const lean of (await store.listOffers(locationId, { limit: 5000, lean: true })).filter(unsent)) {
      const row = { id: lean.id, address: lean.address, again: true };
      rows.push(row);
      try {
        const offer = await store.getOffer(lean.id);
        if (!unsent(offer)) { row.why = "it has moved"; continue; }
        const thread = await threadOf(offer.contactId);
        const hold = holdOn(offer, thread);
        const why = alreadyMade(offer, saved).why
          || (now - Date.parse(offer.grokOffer.at) > SEND_TRIES_MS ? "a week went by and it couldn't go" : "")
          || (heardAt(thread[0]) > Date.parse(offer.grokOffer.at) ? "they wrote back before it could go" : "")
          || hold?.why || "";
        if (why) { row.why = why; if (!hold?.wait || why !== hold.why) await stop(store, offer.id, why); continue; }
        if (agents.has(offer.contactId)) { row.why = "another house of theirs went first"; continue; }
        const no = await deps.blocked(offer);
        if (no) { row.why = no.why; if (!no.wait) await stop(store, offer.id, no.why); continue; }
        await leave(offer, row);
      } catch (err) { await failed(row, lean.id, err); }
    }

    for (const item of (await listAnotherLook({ store, locationId, saved })).ready) {
      const row = { id: item.id, address: item.address };
      rows.push(row);
      try {
        const o = await store.getOffer(item.id);
        if (!toldWePass(o) || o.anotherLook?.dismissed) { row.why = "it has moved"; continue; }
        const was = reopened(o), n = grokNumber(was, saved);
        row.why = draftHold(was) || n.why || "";
        if (row.why) continue;
        const thread = await threadOf(o.contactId);
        // They wrote since the read, or the read found a reason: readAnotherLooks has it next.
        if (!readStands(o, heardAt(thread[0])) || o.anotherLook.why) { row.why = "the thread is read again first"; continue; }
        if (agents.has(o.contactId)) { row.why = "another house of theirs went first"; continue; }
        const no = holdOn(was, thread) || (await deps.blocked(o));
        // One that won't lift by itself is kept on the row, so the list says why and this isn't asked every tick.
        if (no) { row.why = no.why; if (!no.wait) await store.updateOffer(o.id, { ...o, anotherLook: { ...o.anotherLook, why: no.why } }); continue; }
        agents.add(o.contactId);
        const made = await deps.publish(was, n);
        if (Math.round(Number(made.cashAmount)) !== n.amount) { row.why = "the offer came out at a different number"; await stop(store, made.id, row.why); continue; }
        row.amount = n.amount;
        await leave(made, row);
      } catch (err) { await failed(row, item.id, err); }
    }
    return { sent, rows };
  } finally { going.delete(locationId); }
}

/** leaveAnotherLook({ store, locationId, id }): off the list; the house stays closed. */
export async function leaveAnotherLook({ store, locationId, id, now = Date.now() }) {
  const o = await store.getOffer(id);
  if (!o || o.locationId !== locationId) throw http(404, "offer not found");
  await store.updateOffer(id, { ...o, anotherLook: { ...o.anotherLook, dismissed: new Date(now).toISOString() } });
  return { ok: true };
}
