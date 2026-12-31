// another-look.test.jsx: the list of houses we told an agent we're passing on. Names invented.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnotherLookList, lookNote, sentLine } from "../AnotherLook.jsx";

const data = {
  waiting: 3,
  ready: [{ id: "elm", contactId: "a", contactName: "Dana Rowe", address: "12 Elm St, Kent, WA 98030", amount: 300000, arv: 500000, rehab: 60000, rehabFrom: "size", notes: "For sale.", toldAt: "2026-12-10T18:00:00Z", message: "Hi Dana, we took another look" }],
  held: [{ id: "oak", address: "4 Oak Ave, Kent, WA 98030", amount: 250000, why: "the agent already said no: it sold" }],
};

test("each row shows the number, where it came from, and the words before anything is sent", () => {
  const html = renderToStaticMarkup(<AnotherLookList data={data} />);
  for (const s of ["$300,000", "ARV $500,000", "Repairs $60,000 (our guess from the size)", "told we&#x27;re passing Dec 10", "Hi Dana, we took another look", "Send by text and email: 12 Elm St"]) expect(html).toContain(s);
});

test("a house the agent said no on says why and has no Send", () => {
  const html = renderToStaticMarkup(<AnotherLookList data={{ ...data, ready: [] }} />);
  expect(html).toContain("it sold");
  expect(html).not.toContain("Send by text");
});

test("a text that went and an email that didn't are both said", () => {
  expect(sentLine({ results: { sms: { ok: true }, email: { ok: false, error: "contact has no email" } } })).toBe("Sent by text; the email didn't go (contact has no email)");
});

test("the list said nothing sends until you press Send, which is wrong once they send themselves", () => {
  expect(lookNote(data)).toContain("Nothing sends until you press Send. 3 still being looked at.");
  const auto = lookNote({ ...data, auto: true, waiting: 0 });
  expect(auto).not.toContain("Nothing sends");
  expect(auto).toContain("go by themselves");
});
