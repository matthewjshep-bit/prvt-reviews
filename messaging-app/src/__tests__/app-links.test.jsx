import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OfferLink, PageLink } from "../AppLinks.jsx";
import { ContactDrawerContext } from "../ContactLink.jsx";

const click = (over = {}) => { const e = { prevented: false, preventDefault() { e.prevented = true; }, ...over }; return e; };
// The link's own click handler, run the way React would.
function pressed(element, context, event) {
  let props = null;
  const Probe = () => { props = element.type(element.props).props; return null; };
  renderToStaticMarkup(<ContactDrawerContext.Provider value={context}><Probe /></ContactDrawerContext.Provider>);
  props.onClick(event);
  return props;
}

test("an offer in a report opens over the report, and Cmd-click still opens its own tab", () => {
  const opened = [];
  const link = <OfferLink offerId="o-7">12 Elm St</OfferLink>;
  const e = click();
  const props = pressed(link, { openOffer: (id) => opened.push(id) }, e);
  expect(opened).toEqual(["o-7"]);
  expect(e.prevented).toBe(true);
  expect(props.href).toContain("offer_id=o-7");
  const cmd = click({ metaKey: true });
  pressed(link, { openOffer: (id) => opened.push(id) }, cmd);
  expect(opened).toHaveLength(1);
  expect(cmd.prevented).toBe(false);
});

test("where nothing can open an offer in place, the link opens a tab rather than leaving the report", () => {
  const e = click();
  const props = pressed(<OfferLink offerId="o-7">12 Elm St</OfferLink>, null, e);
  expect(e.prevented).toBe(false);
  expect(props.target).toBe("_blank");
  expect(renderToStaticMarkup(<OfferLink>12 Elm St</OfferLink>)).toBe('<span class="">12 Elm St</span>');
});

test("a page link moves inside the console when the shell gives the way, and is a real address either way", () => {
  const went = [];
  const e = click();
  const props = pressed(<PageLink view="followup" go={(to) => went.push(to)}>3 scheduled</PageLink>, null, e);
  expect(went).toEqual([{ lane: "agents", view: "followup" }]);
  expect(props.href).toContain("view=followup");
});
