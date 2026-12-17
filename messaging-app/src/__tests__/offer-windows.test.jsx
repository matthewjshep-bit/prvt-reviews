// The windows that open over an offer (2026-12-16). Escape in the send window, opened from the editor
// sheet, closed the sheet underneath and took the unsent message with it: the sheet leaves Escape to
// any window on top that says it is one, and none of these did.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import SendModal from "../SendModal.jsx";
import PsaModal from "../PsaModal.jsx";
import ContractModal from "../ContractModal.jsx";
import AssignmentModal from "../AssignmentModal.jsx";
import NetSheetModal from "../NetSheetModal.jsx";
import EnrichModal from "../EnrichModal.jsx";
import OfferPageModal from "../OfferPageModal.jsx";

const OFFER = { id: "o1", contactId: "c1", contactName: "Dana Reeves", address: "27 Wrenfield Ct, Renton, WA 98055", cashAmount: 412000,
  pdfUrl: "https://x/l.pdf", imageUrl: "https://x/l.jpg", calc: { settings: {}, inputs: { address: "27 Wrenfield Ct, Renton, WA 98055" }, offers: { cash: { amount: 412000 } } } };
const noop = () => {};
const WINDOWS = {
  send: <SendModal offer={OFFER} onClose={noop} />,
  "purchase & sale": <PsaModal offer={OFFER} settings={{}} onClose={noop} />,
  contract: <ContractModal offer={OFFER} settings={{}} onClose={noop} />,
  assignment: <AssignmentModal offer={OFFER} settings={{}} onClose={noop} />,
  "net sheet": <NetSheetModal offer={OFFER} settings={{}} onClose={noop} />,
  "AI enrichment": <EnrichModal contactId="c1" contactName="Dana" onClose={noop} />,
  "offer page": <OfferPageModal offer={OFFER} onClose={noop} />,
};

test("Escape in a window over the offer can't close the offer behind it: every window says it's on top", () => {
  for (const [name, el] of Object.entries(WINDOWS)) {
    const html = renderToStaticMarkup(el);
    expect(html, name).toMatch(/role="dialog" aria-modal="true" aria-label="[^"]+"/);
    expect(html, name).toMatch(/aria-label="Close"/);
  }
});
