// pane-model.test.jsx — what the open offer leads with, and what it says
// before something starts (2026-12-16 audit: an unpriced house couldn't be
// priced where you read about it, a yes had no button, and one menu pick
// queued texts to every buyer without saying so). People and houses invented.
import { test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OfferPane from "../OfferPane.jsx";
import { OfferPanelBody } from "../OfferPanel.jsx";
import { NeedsMattLine } from "../PaneParts.jsx";
import { UnderContractConfirm } from "../UnderContract.jsx";
import { DeleteOfferConfirm } from "../DeleteOffer.jsx";
import { StatusPill, statusItems } from "../ui.jsx";
import { deleteLines, draftButton, draftFigures, draftOffer, isPlainClick, letterHeldLine, oldNumberIn, replyGate, saidYes, sendLabel, underContractLines } from "../pane-model.js";
import { DraftComposer } from "../Composer.jsx";

const sent = (over = {}) => ({ id: "o1", contactId: "c1", contactName: "Dana Reyes", address: "12 Elm St, Renton, WA", cashAmount: 410000, status: "sent", createdAt: "2026-09-12T00:00:00Z", sends: [{ ts: "2026-09-12T18:00:00Z" }], ...over });
const draft = (over = {}) => sent({ status: "draft", cashAmount: null, sends: [], draft: { inputs: { arv: "543,000", repairs: "70,000", askingPrice: "399,000", address: "12 Elm St" } }, ...over });
const pane = (offer, props = {}) => renderToStaticMarkup(<OfferPane offer={offer} {...props}
  bodies={{ offer, siblings: [offer], thread: { messages: [], more: false }, coach: { proposals: [], taught: [] }, timeline: null, drafts: [], sendsEnabled: false }} />);
const buttons = (html) => [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)].map((m) => m[1].replace(/<[^>]+>/g, "").trim()).filter(Boolean);

test("an unpriced house is priced from the pane: one main button, no greyed pencil and no second Edit offer", () => {
  const html = pane(draft());
  expect(buttons(html)).toContain("Price this house");
  expect(buttons(html)).not.toContain("Edit offer");
  expect(html).not.toContain('aria-label="Change our offer"');
  expect(html).not.toContain("Publish the draft first");
  expect(html).not.toContain('title="Text or email the offer documents"');
});

test("a draft shows the ARV, repairs and asking price saved on it, the ones its editor opens on", () => {
  expect(draftFigures(draft())).toEqual({ arv: 543000, repairs: 70000, asking: 399000, ours: 0 });
  const html = renderToStaticMarkup(<OfferPanelBody offer={draft()} item={{ offerId: "o1" }} onEdit={() => {}} onRequote={() => ({})} />);
  for (const s of ["$543,000", "$70,000", "$399,000", "Not priced yet"]) expect(html).toContain(s);
  expect(html).not.toContain("% of ARV");
  expect(renderToStaticMarkup(<OfferPanelBody offer={draft({ cashAmount: 280000 })} item={{ offerId: "o1" }} onEdit={() => {}} />)).toContain("$280,000, not sent");
});

test("a draft's button says whether the number is missing, automatic or yours", () => {
  expect(draftButton(draft()).label).toBe("Price this house");
  expect(draftButton(draft({ cashAmount: 280000, autoUnderwrite: { finishedAt: "2026-12-01T00:00:00Z" } })).label).toBe("Check the price");
  expect(draftButton(draft({ cashAmount: 280000 })).label).toBe("Review and send");
  expect(draftButton(sent())).toBe(null);
});

test("the open offer says why it needs you from its own row, and when a house waiting for its price passes by itself", () => {
  // A price isn't on Needs you since 2026-12-17: no "Needs you", no "waited", only the day it passes.
  const html = pane(draft(), { need: { kind: "price", why: "Price it on 12 Elm St: the agent has waited 8 days for our number", passAt: "2030-01-03T08:00:00Z" } });
  expect(html).not.toMatch(/waited 8 days|Needs you:/);
  expect(html).toMatch(/Passes automatically .+ unless you price it/);
  // The list puts it on the row (offer.needsMatt) without passing anything.
  expect(pane(sent({ needsMatt: { kind: "paper", reason: "proof_of_funds", why: "They asked for proof of funds" } }))).toContain("They asked for proof of funds");
  // A held reply says why ours didn't go.
  expect(pane(sent({ heldReply: { contactId: "c1", reason: "repeats us", text: "Any update?" } }))).toContain("it says something we already sent them");
});

test("an open offer that already went out never says it passes by itself, whatever the list item says", () => {
  const due = { kind: "price", why: "They named 600K on 12 Elm St: price it or pass", passAt: "2030-01-03T08:00:00Z" };
  expect(pane(sent(), { need: due })).not.toMatch(/Passes automatically|passes automatically/);
  expect(pane(sent({ status: "new", sends: [], floatSentAt: "2026-12-01T00:00:00Z" }), { need: due })).not.toMatch(/Passes automatically/);
  expect(pane(draft({ cashAmount: 280000 }), { need: due })).not.toMatch(/Passes automatically/);
  expect(pane(draft(), { need: due })).toMatch(/Passes automatically .+ unless you price it/);
  // The companion has no list row: the GHL card's item, against the offer open beside it.
  const card = { key: "needsMatt", status: "open", needsMatt: due };
  expect(renderToStaticMarkup(<NeedsMattLine contactId="c1" party="agent" card={card} offer={sent()} />)).not.toMatch(/Passes automatically/);
  expect(renderToStaticMarkup(<NeedsMattLine contactId="c1" party="agent" card={card} offer={draft()} />)).toMatch(/Passes automatically .+ unless you price it/);
});

test("a yes leads with the terms and has a Mark under contract button; an offer still out has neither", () => {
  const yes = buttons(pane(sent(), { need: { kind: "yes", reason: "writing_up", why: "They're writing it up" } }));
  expect(yes).toContain("Send terms");
  expect(yes).toContain("Mark under contract");
  expect(buttons(pane(sent({ agreed: { amount: 410000, at: "2026-12-10T00:00:00Z", via: "acceptance" } })))).toContain("Mark under contract");
  const out = buttons(pane(sent()));
  expect(out).not.toContain("Mark under contract");
  expect(out).toContain("Edit offer");
  expect(sendLabel({ kind: "yes", reason: "approve" })).toBe("Send offer");
  // Nothing went out, it's already a deal, or the old yes was passed on.
  expect(saidYes(draft(), { kind: "yes" })).toBe(false);
  expect(saidYes(sent({ deal: { stage: "under_contract" } }), { kind: "yes" })).toBe(false);
  expect(saidYes(sent({ status: "we_passed", agreed: { amount: 410000, at: "2026-12-10T00:00:00Z" } }))).toBe(false);
});

// 2026-12-16 review: with another of the agent's houses picked in the pane,
// the row's yes put "Send terms" and "Mark under contract" on that house,
// even one long passed on.
test("the row's yes puts Send terms and Mark under contract on its own house, never on another one picked in the pane", () => {
  const yes = { kind: "yes", reason: "writing_up", why: "They're writing it up on 12 Elm St" };
  const row = sent();
  const picked = (other) => buttons(renderToStaticMarkup(<OfferPane offer={row} need={yes}
    bodies={{ offer: other, siblings: [row, other], thread: { messages: [], more: false }, coach: { proposals: [], taught: [] }, timeline: null, drafts: [], sendsEnabled: false }} />));
  const gone = picked(sent({ id: "o2", address: "8 Ash Ct, Renton, WA", status: "unavailable", cashAmount: null }));
  expect(gone).not.toContain("Send terms");
  expect(gone).not.toContain("Mark under contract");
  const live = picked(sent({ id: "o3", address: "4 Oak Ave, Renton, WA" }));
  expect(live).not.toContain("Send terms");
  expect(live).not.toContain("Mark under contract");
  // One they agreed a price on still can be marked, on its own say-so.
  expect(picked(sent({ id: "o4", address: "9 Pine Rd, Renton, WA", agreed: { amount: 410000, at: "2026-12-10T00:00:00Z", via: "acceptance" } }))).toContain("Mark under contract");
  // A house that's gone never gets it, whatever the list says.
  expect(saidYes(sent({ status: "unavailable" }), yes)).toBe(false);
  expect(saidYes(sent({ status: "we_passed" }), yes)).toBe(false);
});

test("before a house is marked under contract, it says buyers will be texted when deal texts are on", () => {
  const says = (settings) => underContractLines(sent(), settings).join(" ");
  expect(says({ dispoAutopilot: { autoBlastOnPromote: true } })).toMatch(/Every buyer who fits is queued a text .* about 10 minutes later/);
  expect(says({ dispoAutopilot: {} })).toContain("No buyer is texted until you press Find buyers");
  expect(says(null)).toContain("If deal texts are on");
  expect(says({ dispoAutopilot: { showings: { askAgentOnPromote: true } } })).toContain("The agent is texted to ask for a walkthrough time");
  expect(says({})).not.toContain("walkthrough");
  expect(says({})).toContain("$410,000");
  const html = renderToStaticMarkup(<UnderContractConfirm offer={sent()} settings={{ dispoAutopilot: { autoBlastOnPromote: true } }} onYes={() => {}} onClose={() => {}} />);
  expect(buttons(html)).toEqual(["Yes, mark under contract", "Not yet"]);
});

// 2026-12-16: only the open offer asked. The Details window, the offer form and the bot's suggestion went straight ahead.
test("every place that can mark a house under contract asks first, with the same words", () => {
  for (const file of ["ContactPane.jsx", "OfferDetailModal.jsx", "NewOffer.jsx", "Composer.jsx"]) {
    expect(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), file).toContain("<UnderContractConfirm");
  }
  const details = fs.readFileSync(path.join(__dirname, "..", "OfferDetailModal.jsx"), "utf8");
  expect(details).not.toMatch(/onClick=\{\(\) => onPromote\(/);
});

test("the open offer's status says what the list says: needs a price, check the price, priced", () => {
  const label = (o) => renderToStaticMarkup(<StatusPill offer={o} small />).replace(/<[^>]+>/g, "");
  expect(label(draft())).toBe("Needs a price");
  expect(label(draft({ cashAmount: 280000, autoUnderwrite: { finishedAt: "2026-12-01T00:00:00Z" } }))).toBe("Check the price");
  expect(label(draft({ cashAmount: 280000 }))).toBe("Priced");
  expect(label(sent({ status: "new", sends: [], floatSentAt: "2026-12-01T00:00:00Z" }))).toBe("Sent");
  expect(label(sent())).toBe("Sent");
});

test("the status menu calls it Mark under contract, the same as the button", () => {
  const items = statusItems(sent(), () => {});
  expect(items.find((i) => i.key === "accepted").label).toBe("Mark under contract");
  expect(items.some((i) => /track as deal/.test(String(i.label)))).toBe(false);
});

test("a letter on hold says both numbers in plain words, and offers ours only when we know it exactly", () => {
  const o = sent({ cashAmount: 590000 });
  expect(letterHeldLine(o, { amount: 645000, reason: "x" })).toBe("we texted $645,000, but this offer says $590,000.");
  expect(letterHeldLine(o, { amount: 0, reason: "we texted 645K on 2026-12-09 after this offer's $590,000 — a person has to settle the number before any paper goes out" }))
    .toBe("we texted 645K, but this offer says $590,000. It waits until you change our offer or send it yourself.");
  expect(letterHeldLine(o, { amount: 0, reason: "something else" })).toBe("something else");
});

test("deleting a live deal warns that the deal goes too, and a sent offer points at Status instead", () => {
  expect(deleteLines(sent({ deal: { stage: "under_contract" } })).text).toContain("This is a deal, not just an offer");
  expect(deleteLines(sent()).text).toContain("use Status instead");
  expect(deleteLines(draft()).title).toBe("Delete the draft on 12 Elm St?");
  expect(buttons(renderToStaticMarkup(<DeleteOfferConfirm offer={sent()} onClose={() => {}} />))).toEqual(["Delete it", "Keep it"]);
});

test("Cmd-click still opens a tab; a plain click opens it here", () => {
  expect(isPlainClick({ button: 0 })).toBe(true);
  for (const e of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }, { defaultPrevented: true }]) expect(isPlainClick(e)).toBe(false);
});

// 2026-12-16 review (C): the gone-house check came before the row's own yes,
// so an agent who came back with a yes on a quiet offer, or one they had
// passed on, lost Mark under contract and the main Send terms.
test("an agent's yes on a house that went quiet or they passed on still gets Send terms and Mark under contract", () => {
  const yes = { kind: "yes", reason: "writing_up", why: "They're writing it up on 12 Elm St" };
  for (const status of ["no_response", "passed"]) {
    expect(saidYes(sent({ status }), yes), status).toBe(true);
    const b = buttons(pane(sent({ status }), { need: yes }));
    expect(b, status).toContain("Send terms");
    expect(b, status).toContain("Mark under contract");
  }
  // One we passed on, or that's gone, never does.
  expect(saidYes(sent({ status: "we_passed" }), yes)).toBe(false);
  expect(saidYes(sent({ status: "unavailable" }), yes)).toBe(false);
  // Another house of theirs (no item of its own) goes by its own agreed price,
  // and an old agreement on one that went quiet after it doesn't count.
  expect(saidYes(sent({ status: "no_response", statusAt: "2026-12-12T00:00:00Z", agreed: { amount: 410000, at: "2026-12-10T00:00:00Z" } }))).toBe(false);
  expect(saidYes(sent({ status: "no_response", statusAt: "2026-12-10T00:00:00Z", agreed: { amount: 410000, at: "2026-12-12T00:00:00Z" } }))).toBe(true);
});

// 2026-12-16 walk (W3): after a Re-quote to $322,000 the bot's draft in the
// reply box still said "we're going to hold at 300,000", one click from going.
test("a reply that names a number we've since changed says so, and Send needs a second press to send it as written", () => {
  const requoted = sent({ cashAmount: 322000, revisions: [{ ts: "2026-12-16T20:00:00Z", from: 300000, to: 322000 }], requotes: [{ ts: "2026-12-16T20:00:00Z", from: 300000, to: 322000 }] });
  const text = "On 12 Elm St we're going to hold at 300,000: that's where the numbers work for us.";
  expect(oldNumberIn(text, requoted)).toEqual({ said: 300000, ours: 322000 });
  for (const said of ["$300K", "300k", "$300,000", "300000"]) expect(oldNumberIn(`hold at ${said}`, requoted), said).toBeTruthy();
  // Our number now, their counter, the street number or a zip: nothing to say.
  for (const fine of ["we can do 322k", "we moved from 300,000 to 322,000", "your 345,000 is too far", "1507 Birch, 98036", ""]) expect(oldNumberIn(fine, requoted), fine).toBe(null);
  // Never re-priced: no old number to catch.
  expect(oldNumberIn(text, sent({ cashAmount: 322000 }))).toBe(null);

  const first = replyGate(text, requoted, null);
  expect(first.ready).toBe(false);
  expect(first.warn).toBe("This says $300,000, an old number of ours. Our offer is now $322,000. Change it, or press Send again to send it as written.");
  expect(replyGate(text, requoted, text).ready).toBe(true);
  // Change a word after the first press, and it asks again.
  expect(replyGate(`${text} Thanks`, requoted, text).ready).toBe(false);
  expect(replyGate("we can do 322k", requoted, null)).toEqual({ warn: "", ready: true });

  // The reply box finds the draft's house among theirs, and says it above Send.
  expect(draftOffer({ propertyAddress: "12 Elm St, Renton, WA" }, [sent({ id: "o9", address: "4 Oak Ave, Renton, WA" }), requoted])).toBe(requoted);
  const html = renderToStaticMarkup(<DraftComposer draft={{ id: "d1", contactId: "c1", reply: text, propertyAddress: "12 Elm St, Renton, WA", createdAt: "2026-12-16T19:00:00Z", status: "draft" }} offers={[requoted]} sendsEnabled={false} />);
  expect(html).toContain("an old number of ours. Our offer is now $322,000");
  // In the open offer, the box is fed the house the pane shows.
  const draft = { id: "d1", contactId: "c1", reply: text, propertyAddress: "12 Elm St, Renton, WA", createdAt: "2026-12-16T19:00:00Z", status: "draft" };
  const open = (offer) => renderToStaticMarkup(<OfferPane offer={offer}
    bodies={{ offer, siblings: [offer], thread: { messages: [], more: false }, coach: { proposals: [], taught: [] }, timeline: null, drafts: [draft], sendsEnabled: false }} />);
  expect(open(requoted)).toContain("an old number of ours");
  expect(open(sent({ cashAmount: 300000 }))).not.toContain("an old number of ours");
});

test("the pane shows the formula's number on Grok's read as unchecked, and drops it once you price it", () => {
  const o = draft({ draft: { inputs: { arv: 0, repairs: 0 }, grok: { arv: 500000, rehab: 60000, offer: 275000 } } });
  expect(draftFigures(o)).toEqual({ arv: 500000, repairs: 60000, asking: 0, ours: 0, formula: 275000 });
  expect(draftFigures({ ...o, draft: { ...o.draft, grokApplied: true, inputs: { arv: "480,000", repairs: "60,000" } } }).formula).toBe(undefined);
});
