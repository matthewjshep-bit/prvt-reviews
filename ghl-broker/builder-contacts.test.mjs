// builder-contacts.test.mjs — the builder's own number: by name in the
// registry, by the county's entity, or the person behind a one-off LLC.
// Companies and people are made up.

import test from "node:test";
import assert from "node:assert/strict";
import { registryName, countyStreetPrefix, lniLookup, countyEntities, resolveBuilderContact, ENTITY_RX, principalName, newHousePermit, generalContractor, permitContractor } from "./builder-contacts.js";

const stub = (routes) => async (url, init) => {
  for (const [rx, fn] of routes) if (rx.test(url)) { const body = fn(url, init); return { ok: true, status: 200, json: async () => body }; }
  return { ok: false, status: 404, json: async () => ({}) };
};
const lni = (rows) => [/data\.wa\.gov/, (url) => rows.filter((r) => decodeURIComponent(url).toUpperCase().includes(r.businessname.replace(/ LLC$/, "").toUpperCase()))];
const kc = (features) => [/kingcounty/, () => ({ features })];

test("a company name is looked up as the registry spells it, a street as the county does", () => {
  assert.equal(registryName("JayMarc Homes, LLC"), "JAYMARC HOMES");
  assert.equal(registryName("Adam Leland Homes Inc."), "ADAM LELAND HOMES");
  assert.equal(countyStreetPrefix("8458 NE 9th Street, Medina, WA 98039"), "8458 NE 9TH");
  assert.equal(countyStreetPrefix("2309 103rd Avenue NE, Bellevue, WA"), "2309 103RD");
  assert.ok(ENTITY_RX.test("8458 DEV LLC") && ENTITY_RX.test("Mystery Homes") && !ENTITY_RX.test("Pat Example"));
});

test("a builder the listing names comes back with the registry's phone and principal", async () => {
  const f = stub([lni([{ businessname: "MYSTERY HOMES LLC", phonenumber: "4255550100", primaryprincipalname: "SAM SAMPLE", city: "BELLEVUE", contractorlicensestatus: "Active" }])]);
  const r = await lniLookup("Mystery Homes", f);
  assert.deepEqual(r, { entity: "Mystery Homes LLC", phone: "+14255550100", principal: "Sam Sample", city: "Bellevue", source: "lni" });
  assert.equal(await lniLookup("Nobody Builds Here", f), null);
});

test("the county's sale chain names the entity that sold the new build, biggest sale first", async () => {
  const f = stub([kc([
    { attributes: { address: "8458 NE 9TH ST", SaleDate: 1770940800000, SalePrice: 6400000, Sellername: "PAT EXAMPLE", buyername: "LEE EXAMPLE" } },
    { attributes: { address: "8458 NE 9TH ST", SaleDate: 1718236800000, SalePrice: 6450000, Sellername: "8458 DEV LLC", selleradd1: "PO BOX 9", selleradd2: "BELLEVUE WA 98009", buyername: "PAT EXAMPLE" } },
    { attributes: { address: "8458 NE 9TH ST", SaleDate: 1650000000000, SalePrice: 2500000, Sellername: "OLD OWNER", buyername: "8458 DEV LLC", buyeradd1: "PO BOX 9", buyeradd2: "BELLEVUE WA 98009" } },
  ])]);
  const e = await countyEntities("8458 NE 9th Street, Medina, WA 98039", f);
  assert.equal(e.length, 2);
  assert.deepEqual([e[0].name, e[0].role, e[0].price, e[0].date], ["8458 DEV LLC", "seller", 6450000, "2024-06-13"]);
  assert.equal(e[1].role, "buyer");
});

test("no name and a one-off LLC: the registry doesn't know it, the skip trace on its mailing address finds the person, only when allowed", async () => {
  const f = stub([
    lni([]),
    kc([{ attributes: { address: "8458 NE 9TH ST", SaleDate: 1718236800000, SalePrice: 6450000, Sellername: "8458 DEV LLC", selleradd1: "9 PO BOX RD", selleradd2: "BELLEVUE WA 98009", buyername: "PAT EXAMPLE" } }]),
    [/tracerfy/, () => ({ hit: true, credits_deducted: 5, persons: [{ first_name: "Sam", last_name: "Sample", litigator: false, phones: [{ number: "4255550177", type: "Mobile", dnc: false, rank: 1 }] }] })],
  ]);
  const free = await resolveBuilderContact({ address: "8458 NE 9th Street, Medina, WA 98039", traceKey: "k", allowTrace: false, fetchFn: f });
  assert.deepEqual([free.entity, free.phone, free.source], ["8458 Dev LLC", "", "county"]);
  assert.deepEqual(free.exit, { price: 6450000, date: "2024-06-13" }, "the county's record of the builder's sale, not a later resale");
  const traced = await resolveBuilderContact({ address: "8458 NE 9th Street, Medina, WA 98039", traceKey: "k", allowTrace: true, fetchFn: f });
  assert.deepEqual([traced.entity, traced.phone, traced.principal, traced.source, traced.credits], ["8458 Dev LLC", "+14255550177", "Sam Sample", "trace", 5]);
});

test("a named builder wins over the county entity", async () => {
  const f = stub([
    lni([{ businessname: "MYSTERY HOMES LLC", phonenumber: "4255550100", primaryprincipalname: "SAM SAMPLE", city: "BELLEVUE", contractorlicensestatus: "Active" }]),
    kc([{ attributes: { address: "12 SUMMIT DR", SaleDate: 1718236800000, SalePrice: 4600000, Sellername: "SUMMIT 12 LLC", buyername: "PAT EXAMPLE" } }]),
  ]);
  const r = await resolveBuilderContact({ address: "12 Summit Dr, Clyde Hill, WA", builderName: "Mystery Homes", fetchFn: f });
  assert.equal(r.source, "lni");
  assert.equal(r.phone, "+14255550100");
  assert.equal(r.exit.price, 4600000);
});

test("a principal the registry writes last name first is kept first name first, so a text greets them by their first name", async () => {
  const f = stub([lni([{ businessname: "MYSTERY HOMES LLC", phonenumber: "4255550100", primaryprincipalname: "SAMPLE, SAM Q", city: "BELLEVUE", contractorlicensestatus: "Active" }])]);
  const r = await lniLookup("Mystery Homes LLC", f);
  assert.equal(r.principal, "Sam Q Sample");
  assert.equal(principalName("SAM SAMPLE"), "SAM SAMPLE");
});

// MyBuildingPermit, as Bellevue answers it (2026-12-03): every permit on the
// parcel, then the people on one. Names, licenses and phones are made up.
const BELLEVUE_PERMITS = [
  { PermitNumber: "26 100709 BF", PermitType: "BF", PermitDescription: "A Single Family Residential Alteration to Existing Structure Project Installing Solar" },
  { PermitNumber: "25 129473 UA", PermitType: "UA", PermitDescription: "Connect sewer from sewer stub located on property to new SFR." },
  { PermitNumber: "25 113267 BS", PermitType: "BS", PermitDescription: "Demo existing home, shed, & build new single family home." },
];
const BELLEVUE_PEOPLE = [
  { Name: "EXAMPLE ELECTRIC INC", ContractorLicNum: "EXAMPEI103C2", Type: "Contractor" },
  { Name: "MYSTERY HOMES LLC - SAMPLE SAM Q", ContractorLicNum: "MYSTEHC890MQ", Type: "Contractor" },
  { Name: "EXAMPLE PLUMBING LLC", ContractorLicNum: "EXAMPPL790NW", Type: "Contractor" },
  { Name: "Mystery Homes - Pat Example", ContractorLicNum: null, Type: "Applicant" },
];

test("the permit that builds the house is the one read, not the solar, sewer or electrical ones on the same parcel", () => {
  assert.equal(newHousePermit(BELLEVUE_PERMITS).PermitNumber, "25 113267 BS");
  assert.equal(newHousePermit([{ PermitNumber: "2402-177", PermitType: "BUILDING", PermitDescription: "DEMO/REBUILD 5284 sq ft SFR W/ATTACHED 733 sq ft GARAGE" }]).PermitNumber, "2402-177", "Mercer Island writes the kind out");
  assert.equal(newHousePermit([{ PermitNumber: "ADU23-006", PermitType: "ADU", PermitDescription: "ATTACHED ADU IN LOWER LEVEL OF NSFR" }]), null);
  assert.equal(newHousePermit([{ PermitNumber: "2407-177", PermitType: "DEMO", PermitDescription: "DEMO SFR TO REBUILD" }]), null, "the demolition isn't the builder's permit");
  assert.equal(newHousePermit([{ PermitNumber: "26 113852 UC", PermitType: "UC", PermitDescription: "Utility connection for new single family home" }]), null, "a utility permit on a new house names the utility contractor");
});

test("the builder among a permit's contractors is the one that isn't a trade", () => {
  assert.deepEqual(generalContractor(BELLEVUE_PEOPLE), { company: "MYSTERY HOMES LLC", person: "SAMPLE SAM Q", license: "MYSTEHC890MQ" });
  assert.equal(generalContractor([{ Name: "EXAMPLE ELECTRIC INC", ContractorLicNum: "X", Type: "Contractor" }]), null);
  for (const n of ["EXAMPLE AIRE INC", "EXAMPLE BROTHERS HTG & A/C IN", "EXAMPLE TRUCKING/EXCVTNG INC", "EXAMPLE ENVIRONMENTAL LLC"]) assert.equal(generalContractor([{ Name: n, ContractorLicNum: "X", Type: "Contractor" }]), null, n);
});

test("a one-off LLC the registry doesn't know: the general contractor on the house's building permit has the number, and no skip trace is spent", async () => {
  let traced = 0;
  const f = stub([
    [/contractorlicensenumber/, () => [{ businessname: "MYSTERY HOMES LLC", phonenumber: "4255550100", primaryprincipalname: "SAMPLE, SAM Q", city: "BELLEVUE", contractorlicensestatus: "ACTIVE" }]],
    lni([]),
    [/MapServer\/2/, () => ({ features: [{ attributes: { PIN: "1000000002", ADDR_FULL: "2 OAK ST", CTYNAME: "BELLEVUE" } }] })],
    [/MapServer\/3/, () => ({ features: [{ attributes: { address: "2 OAK ST", SaleDate: 1718236800000, SalePrice: 2100000, Sellername: "PAT EXAMPLE", buyername: "2 OAK LLC", buyeradd1: "9 PO BOX RD", buyeradd2: "BELLEVUE WA 98009" } }] })],
    [/PermitsForParcelData\/1\/1000000002/, () => BELLEVUE_PERMITS],
    [/PeopleData\/25%20113267%20BS\/1/, () => BELLEVUE_PEOPLE],
    [/tracerfy/, () => { traced++; return { hit: false, persons: [] }; }],
  ]);
  const r = await resolveBuilderContact({ address: "2 Oak St, Bellevue, WA 98004", traceKey: "k", allowTrace: true, fetchFn: f });
  assert.deepEqual([r.entity, r.phone, r.principal, r.source, r.permit, r.town], ["Mystery Homes LLC", "+14255550100", "Sam Q Sample", "permit", "25 113267 BS", "Bellevue"]);
  assert.equal(traced, 0, "the permit answered first: nothing spent");
});

test("a town not on the permit portal has no permit answer", async () => {
  const f = stub([[/MapServer\/2/, () => ({ features: [{ attributes: { PIN: "1000000003", ADDR_FULL: "3 FIR ST", CTYNAME: "MEDINA" } }] })]]);
  assert.equal(await permitContractor({ address: "3 Fir St, Medina, WA", fetchFn: f }), null);
});
