// county-builders.test.mjs — the builders off King County's deeds: a company
// that bought a house for its land, one that built and sold, and the
// companies that buy houses but don't build. Names and parcels are made up.
import test from "node:test";
import assert from "node:assert/strict";
import { countyBuilderRows, builderEntity, countyStreet } from "./county-builders.js";

const pocket = { id: "clyde-hill" };
const parcels = new Map([
  ["1000000001", { ADDR_FULL: "1 ELM ST", CTYNAME: "CLYDE HILL", LOTSQFT: 18000, APPRLNDVAL: 2400000, APPR_IMPR: 50000 }],
  ["1000000002", { ADDR_FULL: "2 OAK ST", CTYNAME: "CLYDE HILL", LOTSQFT: 15000, APPRLNDVAL: 2100000, APPR_IMPR: 2600000 }],
  ["1000000003", { ADDR_FULL: "3 FIR ST", CTYNAME: "MEDINA", LOTSQFT: 20000, APPRLNDVAL: 2500000, APPR_IMPR: 40000 }],
  ["1000000004", { ADDR_FULL: "4 ASH ST", CTYNAME: "MEDINA", LOTSQFT: 9000, APPRLNDVAL: 1500000, APPR_IMPR: 900000 }],
]);
const sale = (PIN, date, SalePrice, Sellername, buyername) => ({ PIN, date, SalePrice, Sellername, buyername });

test("a company that bought a house at its land value, house gone since, is a builder holding a lot", () => {
  const rows = countyBuilderRows({ sales: [sale("1000000001", "2026-04-01", 2500000, "PAT EXAMPLE", "SAMPLE 1 LLC")], parcels, pocket });
  assert.equal(rows.length, 1);
  const d = rows[0].doc;
  assert.equal(rows[0].builderKey, "kc:1000000001");
  assert.equal(rows[0].pocketId, "clyde-hill");
  assert.deepEqual([d.kind, d.builder, d.priorLotPrice, d.priorLotDate, d.exitPrice, d.lotSqft], ["lot_buy", "SAMPLE 1 LLC", 2500000, "2026-04-01", null, 18000]);
  assert.equal(d.address, "1 ELM ST, CLYDE HILL, WA");
  assert.equal(d.reach, "none", "found, not reached");
});

test("a company that bought the lot and sold the new house is a builder with an exit and the lot it paid for", () => {
  const rows = countyBuilderRows({ sales: [
    sale("1000000002", "2024-02-01", 1900000, "LEE EXAMPLE", "MYSTERY HOMES LLC"),
    sale("1000000002", "2026-05-01", 5200000, "MYSTERY HOMES LLC", "NEW OWNER"),
  ], parcels, pocket });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].doc.kind, rows[0].doc.builder, rows[0].doc.exitPrice, rows[0].doc.priorLotPrice], ["new_build", "MYSTERY HOMES LLC", 5200000, 1900000]);
});

test("trusts, relocation firms and banks buy houses but aren't builders", () => {
  for (const n of ["EXAMPLE FAMILY TRUST", "SIRVA RELOCATION LLC", "EXAMPLE BANK NA", "CITY OF MEDINA", "PAT EXAMPLE"]) assert.equal(builderEntity(n), false, n);
  assert.equal(builderEntity("8458 DEV LLC"), true);
  const rows = countyBuilderRows({ sales: [sale("1000000003", "2026-01-01", 2600000, "PAT EXAMPLE", "EXAMPLE LIVING TRUST")], parcels, pocket });
  assert.equal(rows.length, 0);
});

test("a company that paid well over the land for a standing house isn't buying a lot", () => {
  const rows = countyBuilderRows({ sales: [sale("1000000004", "2026-01-01", 2600000, "PAT EXAMPLE", "SAMPLE 4 LLC")], parcels, pocket });
  assert.equal(rows.length, 0);
});

test("a Zillow street and a county street read the same", () => {
  assert.equal(countyStreet("10217 NE 14th Street, Bellevue, WA 98004"), countyStreet("10217 NE 14TH ST, BELLEVUE, WA"));
  assert.equal(countyStreet("1 Elm St, Clyde Hill, WA"), "1 ELM");
});
