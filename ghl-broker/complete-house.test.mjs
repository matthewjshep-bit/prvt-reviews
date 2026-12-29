import test from "node:test";
import assert from "node:assert/strict";
import { completeHouse, completeFor } from "./complete-house.js";

const asked = [];
const houses = (list) => async (q) => { asked.push(q); return list.filter((a) => a.includes(q.slice(-2))); };

test("an agent texted a street with no town, and the only such house in the state is it", async () => {
  assert.equal(await completeHouse({ raw: "819 S Rose St", state: "WA", houses: houses(["819 S Rose St, Seattle, WA 98108"]) }), "819 S Rose St, Seattle, WA 98108");
});

test("the same street in several towns goes to the one this agent works in, and to none when that doesn't settle it", async () => {
  const main = houses(["123 Main St, Auburn, WA 98001", "123 Main St, Buckley, WA 98321"]);
  assert.equal(await completeHouse({ raw: "123 Main St", known: ["9 Oak St, Buckley, WA 98321"], houses: main }), "123 Main St, Buckley, WA 98321");
  assert.equal(await completeHouse({ raw: "123 Main St", state: "WA", houses: main }), "");
  assert.equal(await completeHouse({ raw: "123 Main St", state: "WA", city: "Auburn", known: ["9 Oak St, Buckley, WA 98321"], houses: main }), "");
});

test("an Oregon agent's street isn't looked for in Washington, and an unknown agent's is looked for in both", async () => {
  asked.length = 0;
  await completeHouse({ raw: "15 Franklin Ave", known: ["2 Elm St, Bend, OR 97701"], houses: houses([]) });
  assert.deepEqual(asked, ["15 Franklin Ave, OR", "15 Franklin Ave, Bend, OR"]);
  assert.equal(await completeHouse({ raw: "15 Franklin Ave", houses: houses(["15 Franklin Ave, Bend, OR 97701", "15 Franklin Ave, Yakima, WA 98901"]) }), "");
});

test("a street texted without its \"St\" was found nowhere; asked with the agent's towns, it is", async () => {
  const only = async (q) => (q === "2614 S 54th, Tacoma, WA" ? ["2614 S 54th St, Tacoma, WA 98409"] : []);
  assert.equal(await completeHouse({ raw: "2614 S 54th", known: ["1 A St, Kent, WA 98031", "1 A St, Tacoma, WA 98409"], houses: only }), "2614 S 54th St, Tacoma, WA 98409");
});

test("a list of four houses held as one address was taken for the full one, and the draft's address became the list", async () => {
  const known = ["819 S Rose St, 828 S Rose St, 1019 S Rose St, 856 S Donovan St"];
  assert.equal(await completeHouse({ raw: "819 S Rose St", known, houses: houses(["819 S Rose St, Seattle, WA 98108"]) }), "819 S Rose St, Seattle, WA 98108");
});

test("a different street, a town already there and no house number are left as typed", async () => {
  assert.equal(await completeHouse({ raw: "819 S Rose St", state: "WA", houses: houses(["819 N Rose St, Everett, WA 98201"]) }), "");
  assert.equal(await completeHouse({ raw: "819 S Rose St, Seattle", houses: houses([]) }), "");
  assert.equal(await completeHouse({ raw: "34th Ave E", houses: houses([]) }), "");
});

test("a street nobody could settle is asked about once a day, and one the service never answered is asked again", async () => {
  let n = 0;
  const offer = { id: "o1", address: "362 Garfield", contactId: "c1" };
  const at = (list, now) => completeFor({ store: {}, locationId: "L", offer, now, deps: { getContact: async () => ({ state: "WA" }), houses: async () => { n++; if (!list) throw new Error("down"); return list; } } });
  await assert.rejects(at(null, 1e12));
  assert.equal(await at([], 1e12), "");
  assert.equal(await at([], 1e12 + 3600000), "");
  assert.equal(n, 2);
  await at([], 1e12 + 25 * 3600000);
  assert.equal(n, 3);
});
