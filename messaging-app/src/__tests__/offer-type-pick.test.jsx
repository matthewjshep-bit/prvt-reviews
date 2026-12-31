// The type picker in the offer editor's header (OfferTypePick.jsx).
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUTO, TypeSelect, pickedType, typeOptions } from "../OfferTypePick.jsx";
import { SheetHeader } from "../OfferEditorSheet.jsx";

describe("the offer's type in the editor", () => {
  it("offers Automatic and the three types, and Automatic says what it works out to", () => {
    expect(typeOptions({ auto: "seller" }).map((o) => o.label)).toEqual(["Automatic (Direct to seller)", "Agent", "Direct to seller", "Luxury"]);
    expect(typeOptions(null)[0]).toEqual({ value: AUTO, label: "Automatic" });
  });

  it("shows the type set by hand as chosen, and Automatic when none is", () => {
    expect(pickedType({ type: "agent", set: null, auto: "agent" })).toBe(AUTO);
    expect(pickedType({ type: "luxury", set: { value: "luxury", by: "you" }, auto: "agent" })).toBe("luxury");
    expect(pickedType({ set: { value: "nonsense" } })).toBe(AUTO);
    const html = renderToStaticMarkup(<TypeSelect answer={{ type: "seller", set: { value: "seller", by: "you" }, auto: "agent", why: "set by you" }} />);
    expect(html).toContain('<option value="seller" selected="">Direct to seller</option>');
    expect(html).toContain("Automatic (Agent)");
    expect(html).toContain("Type: set by you");
  });

  it("waits for its read before it can be changed, and says when the save failed", () => {
    expect(renderToStaticMarkup(<TypeSelect answer={null} />)).toContain("disabled");
    expect(renderToStaticMarkup(<TypeSelect answer={{ auto: "agent" }} error="Couldn't save" />)).toContain("Couldn&#x27;t save");
  });

  it("is on a saved offer's header and not on a new one's", () => {
    const saved = renderToStaticMarkup(<SheetHeader opened={{ id: "o1", address: "1 Test St" }} row={{ id: "o1" }} onClose={() => {}} />);
    expect(saved).toContain('aria-label="Offer type"');
    const fresh = renderToStaticMarkup(<SheetHeader opened={null} row={null} onClose={() => {}} />);
    expect(fresh).not.toContain("Offer type");
  });
});
