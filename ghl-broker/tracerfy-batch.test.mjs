// tracerfy-batch.test.mjs — the DNC scrub's CSV, read as Tracerfy writes it.
import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv, dncResult, submitTrace } from "./tracerfy-batch.js";

test("the DNC scrub's CSV is read with quoted fields and Y/N flags", async () => {
  const csv = 'phone,label,national_dnc,state_dnc,state_dnc_list,litigator,is_clean\r\n2065550142,,N,N,"",N,Y\r\n2065550177,,Y,N,"WA, OR",N,N\r\n4255550100,,N,N,,Y,N\r\n';
  assert.equal(parseCsv(csv).length, 3);
  assert.equal(parseCsv(csv)[1].state_dnc_list, "WA, OR");
  const fetchFn = async (url) => (/dnc\/queue/.test(url)
    ? { ok: true, status: 200, json: async () => ({ pending: false, download_url: "https://cdn.example/x.csv", credits_deducted: 3 }) }
    : { ok: true, status: 200, text: async () => csv });
  const r = await dncResult({ queueId: 9, apiKey: "k", fetchFn });
  assert.equal(r.pending, false);
  assert.equal(r.credits, 3);
  assert.deepEqual(r.byPhone.get("2065550142"), { dnc: false, litigator: false, clean: true });
  assert.equal(r.byPhone.get("2065550177").clean, false);
  assert.equal(r.byPhone.get("4255550100").litigator, true);
  const pending = await dncResult({ queueId: 9, apiKey: "k", fetchFn: async () => ({ ok: true, json: async () => ({ pending: true }) }) });
  assert.equal(pending.pending, true);
});

test("a batch submit names every column, and an advanced trace sends no name columns", async () => {
  let form;
  const fetchFn = async (url, init) => { form = init.body; return { ok: true, status: 200, json: async () => ({ queue_id: 77, rows_uploaded: 1, credits_per_lead: 2 }) }; };
  const q = await submitTrace({ rows: [{ address: "9 Lakeview Ln", city: "Clyde Hill", state: "WA" }], traceType: "advanced", apiKey: "k", fetchFn });
  assert.equal(q.queueId, 77);
  assert.equal(form.get("trace_type"), "advanced");
  assert.equal(form.get("address_column"), "address");
  assert.equal(form.get("first_name_column"), null);
  assert.equal(JSON.parse(form.get("json_data"))[0].address, "9 Lakeview Ln");
});
