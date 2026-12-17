// offer-editor-sheet.test.jsx — the editor sheet's delete follows the row as
// it is now (2026-12-16 review #6). Send turned the draft into an offer, the
// sheet still said "Delete this draft…", and its delete took the offer, its
// letter and its sends. Houses invented.
import { test, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SheetHeader } from "../OfferEditorSheet.jsx";
import { deleteLines, isBareDraft } from "../pane-model.js";
import { deleteOffer } from "../api.js";

const draft = (over = {}) => ({ id: "d1", contactId: "c1", address: "40 Juniper Way, Kent, WA", status: "draft", cashAmount: null, sends: [], ...over });
// The same row once Send has made it an offer: paper, a status, the number.
const published = () => draft({ status: "new", cashAmount: 235250, pdfUrl: "https://x/letter.pdf" });
const header = (row) => renderToStaticMarkup(<SheetHeader opened={draft()} row={row} onDelete={() => {}} onClose={() => {}} />);

afterEach(() => { vi.restoreAllMocks(); });

test("after Send, the sheet no longer offers to delete a draft", () => {
  expect(header(draft())).toContain("Delete this draft…");
  expect(header(published())).not.toContain("Delete this draft…");
  expect(header(draft({ status: "sent", sends: [{ ts: "2026-12-16T18:00:00Z" }] }))).not.toContain("Delete this draft");
  expect(isBareDraft(published())).toBe(false);
  expect(deleteLines(published()).title).toBe("Delete the offer on 40 Juniper Way?");
});

test("a draft's delete can't reach an offer: only the offer's own delete says it means one", async () => {
  const urls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => { urls.push(String(u)); return new Response("{}", { status: 200 }); });
  await deleteOffer("d1");
  await deleteOffer("o1", { offer: true });
  expect(urls[0]).not.toContain("kind=offer");
  expect(urls[1]).toContain("kind=offer");
  expect(isBareDraft(draft())).toBe(true);
  expect(isBareDraft(draft({ deal: { stage: "under_contract" } }))).toBe(false);
});
