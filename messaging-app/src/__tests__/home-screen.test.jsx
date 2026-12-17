// The app saved to an iPhone home screen: a real icon, the name "Shep Flips",
// and full screen without Safari's address bar.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url));
const html = read("index.html").toString("utf8");

describe("saving the app to an iPhone home screen", () => {
  it("shows the house icon, not a screenshot of the page", () => {
    expect(html).toMatch(/<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
    const png = read("public/apple-touch-icon.png");
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    // 180×180 is the size iPhones ask for. The width and height sit in the IHDR block.
    expect(png.readUInt32BE(16)).toBe(180);
    expect(png.readUInt32BE(20)).toBe(180);
  });

  it("is named Shep Flips under the icon", () => {
    expect(html).toMatch(/<meta name="apple-mobile-web-app-title" content="Shep Flips"/);
  });

  it("opens full screen, without the address bar", () => {
    expect(html).toMatch(/<meta name="apple-mobile-web-app-capable" content="yes"/);
    expect(html).toMatch(/<meta name="mobile-web-app-capable" content="yes"/);
  });

  it("keeps the account in the saved address, so the shortcut doesn't open on the GHL-link error", () => {
    // The app knows the account only from ?location_id= (and ?key=) in the
    // address. A web manifest's start_url would replace the saved address and
    // drop them, so the page must not link a manifest.
    expect(html).not.toMatch(/rel="manifest"/);
  });

  it("has a tab icon in desktop browsers too", () => {
    expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/);
    expect(read("public/favicon.svg").toString("utf8")).toMatch(/^<svg /);
  });
});
