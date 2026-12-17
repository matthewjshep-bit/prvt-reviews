// 2026-12-16: the rehab checklist came off the offer form and the send window became one screen.
// What the form says, what Send waits for, and what the send window asks the server for.
import { describe, expect, test, vi } from "vitest";
vi.mock("leaflet", () => ({ default: { divIcon: () => ({}), icon: () => ({}), Icon: { Default: { mergeOptions: () => {}, prototype: {} } }, latLngBounds: () => ({}) } }));
vi.mock("leaflet/dist/leaflet.css", () => ({}));
vi.mock("react-leaflet", () => { const C = () => null; return { MapContainer: C, TileLayer: C, Marker: C, Popup: C, CircleMarker: C, Circle: C, Tooltip: C, Polyline: C, useMap: () => ({}), useMapEvents: () => ({}) }; });
import { renderToStaticMarkup } from "react-dom/server";
import { buyerLine, publishError, repairGuideLine, saveHint, scopeOnFile, sendNeeds, signedMoney } from "../offer-form-lines.js";
import { restoredInputs } from "../offer-autosave.js";
import { checkProblem, sendRequest } from "../SendModal.jsx";

globalThis.window = globalThis.window || { location: { search: "" }, addEventListener() {}, removeEventListener() {} };
const { ScopeOnFile } = await import("../NewOffer.jsx");

const SCOPE = [{ label: "Kitchen", cost: 40000 }, { label: "Roof", cost: 20000 }];

describe("repairs without the checklist", () => {
  test("the guide names the ranges for the house's size, and says nothing without one", () => {
    expect(repairGuideLine("1,600")).toMatch(/^For .+: light \$\d+–\d+k, medium \$\d+–\d+k, heavy \$\d+–\d+k\+, full gut \$\d+k\+$/);
    expect(repairGuideLine("")).toBe("");
  });

  test("an offer with an itemized list says so, and says when the repairs no longer match it", () => {
    expect(scopeOnFile({ scope: [], repairs: "60,000" })).toBe(null);
    expect(scopeOnFile({ scope: SCOPE, repairs: "60,000" })).toEqual({ line: "Itemized repairs on file: 2 items, $60,000", differs: false });
    // The old pane wrote the total with its contingency on top; that isn't a mismatch.
    expect(scopeOnFile({ scope: SCOPE, repairs: "66,000", contingency: 10 }).differs).toBe(false);
    expect(scopeOnFile({ scope: SCOPE, repairs: "110,000" }).differs).toBe(true);
    expect(scopeOnFile({ scope: SCOPE, repairs: "" }).differs).toBe(false);
  });

  test("the list on file can be read and removed from the form", () => {
    const html = renderToStaticMarkup(<ScopeOnFile scope={SCOPE} repairs="110,000" contingency={10} onRemove={() => {}} />);
    expect(html).toContain("Itemized repairs on file: 2 items, $60,000");
    expect(html).toContain("Kitchen");
    expect(html).toMatch(/<button[^>]*>[^<]*Remove/);
    expect(renderToStaticMarkup(<ScopeOnFile scope={[]} repairs="110,000" onRemove={() => {}} />)).toBe("");
  });
});

describe("what Send waits for", () => {
  const ready = { priced: true, address: "41 Maple St, Tacoma, WA", reachable: true, repairs: "60,000" };

  test("blank repairs don't go out priced as if the house needs no work", () => {
    expect(sendNeeds(ready)).toBe("");
    expect(sendNeeds({ ...ready, repairs: "" })).toBe("Add a repair number to send. Type 0 if it needs no work.");
    expect(sendNeeds({ ...ready, repairs: "0" })).toBe("");
    // Your own number needs no repairs behind it, and an offer that went out isn't asked again.
    expect(sendNeeds({ ...ready, repairs: "", typedOffer: "240,000" })).toBe("");
    expect(sendNeeds({ ...ready, repairs: "", hasLetter: true })).toBe("");
    expect(sendNeeds({ ...ready, repairs: "", model: "lot" })).toBe("");
  });

  // Machine drafts store repairs as the number 0, which read as a typed answer.
  test("a zero the machine saved opens as a blank, not as a repair number", () => {
    const row = { status: "draft", calc: { inputs: { address: "41 Maple St, Tacoma, WA" }, snapshot: { inputs: { address: "41 Maple St, Tacoma, WA", arv: "400,000", repairs: 0 } } } };
    expect(restoredInputs(row).repairs).toBe("");
  });

  test("it names the next thing missing, in order", () => {
    expect(sendNeeds({})).toBe("Enter an ARV and repairs to see your offer.");
    expect(sendNeeds({ ...ready, address: "" })).toBe("Add the house number and street to send.");
    expect(sendNeeds({ ...ready, reachable: false })).toBe("Pick the agent in step 1 (or enter a phone) to send.");
    expect(sendNeeds({ ...ready, reachable: false, seller: true })).toContain("Pick the seller in step 1");
  });

  test("a letter that couldn't be made says nothing went out", () => {
    expect(publishError({ status: 502, message: "render failed" })).toEqual({ title: "Not sent. The letter couldn't be made. Try again.", detail: "render failed" });
    expect(publishError({ status: 409, message: "deal has signed paper" }).title).toBe("Not sent.");
  });
});

test("the form says what a buyer pays and where our offer sits", () => {
  expect(buyerLine({ noFee: 300000, over: -12000 })).toBe("A buyer pays up to $300,000 · offer + our fee is $12,000 under it");
  expect(buyerLine({ noFee: 300000, over: 5000 })).toContain("$5,000 over it");
  expect(buyerLine({ noFee: 300000, over: 0 })).toContain("right at it");
});

test("a flip that loses money reads as a loss", () => {
  expect(signedMoney(-484)).toBe("−$484");
  expect(signedMoney(56208)).toBe("$56,208");
});

test("a form with no row yet says what it needs to save", () => {
  expect(saveHint({ address: "" })).toBe("Add a house number and street and it saves by itself");
  expect(saveHint({ address: "41 Maple St" })).toBe("Add a number or comps and it saves by itself");
  expect(saveHint({ address: "41 Maple St", hasWork: true })).toBe("");
  expect(saveHint({ row: { id: "o1" }, address: "" })).toBe("");
});

describe("the send window", () => {
  const available = ["pdf", "scope", "image"];

  test("a text carries the letter's picture, and an email the files that are ticked", () => {
    const docs = new Set(["pdf", "image"]);
    expect(sendRequest({ message: "Hi", channels: { sms: true, email: false }, docs, available })).toMatchObject({ channels: ["sms"], docs: ["image", "pdf"] });
    expect(sendRequest({ message: "Hi", channels: { sms: true, email: true }, docs, available })).toMatchObject({ channels: ["sms", "email"], docs: ["pdf", "image"] });
    expect(sendRequest({ channels: { sms: false, email: true }, docs: new Set(), available }).docs).toEqual([]);
  });

  // The server refuses a send that names no document, so unticking the picture must not empty it.
  test("a text with the picture left off can still go", () => {
    expect(sendRequest({ channels: { sms: true }, docs: new Set(), available }).docs).toEqual(["pdf"]);
  });

  test("it stops only when nothing can go, and says sending is off before you press Send", () => {
    expect(checkProblem(null)).toBe("");
    expect(checkProblem({ preview: { sendsEnabled: false, previews: { sms: {} } } })).toBe("Sending is turned off, so nothing will go out.");
    expect(checkProblem({ preview: { sendsEnabled: true, previews: { sms: { error: "no phone on file" }, email: {} } } })).toBe("");
    expect(checkProblem({ preview: { sendsEnabled: true, previews: { sms: { error: "no phone on file" } } } })).toBe("no phone on file");
    expect(checkProblem({ error: "timed out" })).toBe("Couldn't check it: timed out");
  });
});

// 2026-12-16 round 3 walk W6: a house the app found, opened to price, showed "Cash offer $258,750" and a flip
// profit before anyone typed an ARV or repairs: the form stood the agent's asking price in for the ARV. With
// automatic pricing off that reads as the app's price. The form waits for an ARV (or your own number).
describe("the cash offer before an ARV", () => {
  const where = "41 Maple St, Tacoma, WA 98402";
  const priceIt = (inputs = {}) => ({ id: "d7", status: "draft", contactId: "c1", address: where,
    autoUnderwrite: { draftOnly: true, held: ["ready for your comps — you price it"] },
    draft: { mode: "existing", inputs: { address: where, askingPrice: "385,000", ...inputs } } });
  const NewOffer = async () => (await import("../NewOffer.jsx")).default;

  test("with automatic pricing off, a house nobody has put an ARV on shows no cash offer", async () => {
    const Form = await NewOffer();
    const html = renderToStaticMarkup(<Form settings={{}} restore={priceIt()} />);
    expect(html).not.toContain("Est. flip profit");
    expect(html).not.toMatch(/>Cash offer</);
    expect(html).toContain("Enter an ARV and repairs to see your offer.");
  });

  test("an ARV you typed, or your own number, shows the cash offer", async () => {
    const Form = await NewOffer();
    expect(renderToStaticMarkup(<Form settings={{}} restore={priceIt({ arv: "450,000", repairs: "50,000" })} />)).toMatch(/>Cash offer</);
    expect(renderToStaticMarkup(<Form settings={{}} restore={priceIt({ priceOverride: "250,000" })} />)).toMatch(/>Cash offer</);
  });

  test("with automatic pricing on, the asking price stands in for the ARV as before", async () => {
    const Form = await NewOffer();
    expect(renderToStaticMarkup(<Form settings={{ autoPricing: { enabled: true } }} restore={priceIt()} />)).toMatch(/>Cash offer</);
  });
});

// 2026-12-16 round 3 walk W9: "Look up ARV and repairs (Bricked.ai)" and "Load comps" each spend a paid
// lookup, and nothing on screen said so.
test("the two lookups that cost money say so beside the button", async () => {
  const Form = (await import("../NewOffer.jsx")).default;
  const html = renderToStaticMarkup(<Form settings={{ __secrets: { brickedApiKey: { set: true } } }} initialAddress="41 Maple St, Tacoma, WA 98402" />);
  expect(html).toContain("Look up ARV and repairs (Bricked.ai, paid lookup)");
  expect(html).toMatch(/Load comps<\/button><span[^>]*>Paid lookup<\/span>/);
});

// 2026-12-16 round 3 walk W10: the text to the agent said "about 70% of the 560" while the form said
// "~75% of ARV" for the same $300,000. Both are right: the form's 75% is before our fee comes out, and the
// text never shows our fee (offer plus repairs over ARV). The form now says what the agent will read.
test("the offer form says the same percentage of ARV the text to the agent will", async () => {
  const Form = (await import("../NewOffer.jsx")).default;
  const where = "41 Maple St, Tacoma, WA 98402";
  const draft = { id: "d8", status: "draft", contactId: "c1", address: where,
    draft: { mode: "existing", underwriteMode: "mao", inputs: { address: where, arv: "560,000", repairs: "90,000" } } };
  const html = renderToStaticMarkup(<Form settings={{ maoPctOfArv: 75, wholesaleFee: 30000 }} restore={draft} />);
  expect(html).toContain("~75% of ARV");
  expect(html).toContain("The text to the agent says about 70% of ARV, less the work");
  // With the pricing math left out of texts in Settings, there is nothing to match.
  expect(renderToStaticMarkup(<Form settings={{ maoPctOfArv: 75, wholesaleFee: 30000, showPricingMath: false }} restore={draft} />))
    .not.toContain("The text to the agent says");
});
