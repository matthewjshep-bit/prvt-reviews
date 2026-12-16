// auto-pricing-row.test.jsx — Settings' one line for the Automatic pricing
// switch (shared/offer-calc.js autoPricingOn, 2026-12-16).
import { test, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { effectiveSettings } from "@shared/offer-calc.js";
import { AutoPricingRow } from "../SettingsView.jsx";

afterEach(() => vi.unstubAllGlobals());
const button = (el) => (el?.type === "button" ? el : [].concat(el?.props?.children || []).map((c) => c && typeof c === "object" && button(c)).find(Boolean));
const press = (props, answer) => {
  const confirm = vi.fn(() => answer);
  vi.stubGlobal("window", { confirm });
  const onChange = vi.fn();
  button(AutoPricingRow({ ...props, onChange })).props.onClick();
  return { confirm, onChange };
};

test("with nothing saved, Settings says you price every house", () => {
  const { autoPricing } = effectiveSettings({ autoUnderwriteMode: "engine" });
  const html = renderToStaticMarkup(<AutoPricingRow value={autoPricing} saved={undefined} onChange={() => {}} />);
  expect(html).toContain("Automatic pricing: Off.");
  expect(html).toContain("You price every house.");
  expect(html).not.toContain("Not saved yet");
});

test("turning it on asks first, says a number can go out unseen, and Cancel leaves it off", () => {
  const no = press({ value: { enabled: false } }, false);
  expect(no.confirm.mock.calls[0][0]).toMatch(/texted to the agent before you see it/);
  expect(no.onChange).not.toHaveBeenCalled();
  expect(press({ value: { enabled: false } }, true).onChange).toHaveBeenCalledWith({ enabled: true });
});

test("turning it off doesn't ask, and says it isn't saved until you press Save", () => {
  const r = press({ value: { enabled: true }, saved: { enabled: true } }, false);
  expect(r.confirm).not.toHaveBeenCalled();
  expect(r.onChange).toHaveBeenCalledWith({ enabled: false });
  expect(renderToStaticMarkup(<AutoPricingRow value={{ enabled: false }} saved={{ enabled: true }} onChange={() => {}} />)).toContain("Not saved yet. Press Save settings to turn it off.");
});
