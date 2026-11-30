// tracerfy-batch.js — Tracerfy's batch trace and DNC scrub (Matt, 2026-11-29:
// "it's really expensive"). The one-at-a-time lookup the lot finder used costs
// 5 credits a hit; the batch trace returns the same owner for 1 credit (a
// person, by name and mailing address) or 2 (a trust or an LLC, by address),
// and the do-not-call scrub is 1 credit a number. About 4 credits an owner
// instead of 5, and only the owner's own record comes back: the batch matches
// the name on title, so the "I'm not George" texts go away with the guesses.
//
// Async on Tracerfy's side: submit → a queue id → poll the queue list until it
// isn't pending → read the rows. The DNC scrub is the same shape. Everything
// here takes `fetchFn`; nothing here writes to the store.

const BASE = "https://tracerfy.com";
const UA = "shep-flips-lot-finder";
const headers = (apiKey) => ({ Authorization: `Bearer ${apiKey}`, Accept: "application/json", "User-Agent": UA });

/** COLUMNS: the keys of each submitted row, named to Tracerfy as its column params. */
export const COLUMNS = {
  address_column: "address", city_column: "city", state_column: "state", zip_column: "zip",
  first_name_column: "first_name", last_name_column: "last_name",
  mail_address_column: "mail_address", mail_city_column: "mail_city", mail_state_column: "mail_state", mailing_zip_column: "mail_zip",
};

/**
 * submitTrace({ rows, traceType, apiKey, fetchFn }) → { queueId, rows, creditsPerLead }
 * `rows` are plain objects keyed by COLUMNS' values. traceType "normal" (a
 * person: name and mailing address required) or "advanced" (address only).
 */
export async function submitTrace({ rows, traceType = "normal", apiKey, fetchFn = fetch }) {
  const form = new FormData();
  form.append("json_data", JSON.stringify(rows));
  for (const [k, v] of Object.entries(COLUMNS)) {
    if (traceType === "advanced" && (k === "first_name_column" || k === "last_name_column")) continue;
    form.append(k, v);
  }
  form.append("trace_type", traceType);
  const r = await fetchFn(`${BASE}/v1/api/trace/`, { method: "POST", headers: headers(apiKey), body: form, signal: AbortSignal.timeout(60000) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 402) throw Object.assign(new Error("skip trace: out of credits"), { credits: true });
  if (r.status === 429) throw Object.assign(new Error("skip trace: too many submissions, try next run"), { later: true });
  if (!r.ok || !j.queue_id) throw new Error(`batch trace failed (${r.status}${j.error ? `: ${String(j.error).slice(0, 100)}` : ""})`);
  return { queueId: Number(j.queue_id), rows: Number(j.rows_uploaded) || rows.length, creditsPerLead: Number(j.credits_per_lead) || 0 };
}

/** queueStates({ apiKey, fetchFn }) → Map(queueId → { pending, credits }) — the account's recent trace queues (one call; Tracerfy allows one every 20 s). */
export async function queueStates({ apiKey, fetchFn = fetch, pages = 3 }) {
  const out = new Map();
  for (let page = 1; page <= pages; page++) {
    const r = await fetchFn(`${BASE}/v1/api/queues/?page=${page}`, { headers: headers(apiKey), signal: AbortSignal.timeout(30000) });
    if (!r.ok) break;
    const list = await r.json().catch(() => []);
    if (!Array.isArray(list) || !list.length) break;
    for (const q of list) out.set(Number(q.id), { pending: q.pending === true, credits: Number(q.credits_deducted) || 0 });
    if (list.length < 100) break;
  }
  return out;
}

/** queueRows({ queueId, apiKey, fetchFn }) → the matched rows (misses are absent), every page. */
export async function queueRows({ queueId, apiKey, fetchFn = fetch }) {
  const rows = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    const r = await fetchFn(`${BASE}/v1/api/queue/${queueId}`, { headers: { ...headers(apiKey), "X-Page": String(page) }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`batch trace results failed (${r.status})`);
    const body = await r.json().catch(() => []);
    if (Array.isArray(body)) rows.push(...body);
    pages = Number(r.headers?.get?.("x-pages")) || 1;
  }
  return rows;
}

/** submitDnc({ phones, apiKey, fetchFn }) → { queueId } — 10-digit numbers, 1 credit each. */
export async function submitDnc({ phones, apiKey, fetchFn = fetch }) {
  const r = await fetchFn(`${BASE}/v2/api/dnc/scrub/`, { method: "POST", headers: { ...headers(apiKey), "Content-Type": "application/json" }, body: JSON.stringify({ phones }), signal: AbortSignal.timeout(60000) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 402) throw Object.assign(new Error("DNC scrub: out of credits"), { credits: true });
  if (r.status === 429) throw Object.assign(new Error("DNC scrub: too many submissions, try next run"), { later: true });
  if (!r.ok || !j.dnc_queue_id) throw new Error(`DNC scrub failed (${r.status}${j.error ? `: ${String(j.error).slice(0, 100)}` : ""})`);
  return { queueId: Number(j.dnc_queue_id) };
}

/** parseCsv(text) → rows as objects keyed by the header (quoted fields, commas inside quotes). */
export function parseCsv(text = "") {
  const lines = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); lines.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); lines.push(row); }
  const [head = [], ...body] = lines.filter((l) => l.some((c) => c.trim()));
  const keys = head.map((h) => h.trim().toLowerCase());
  return body.map((l) => Object.fromEntries(keys.map((k, i) => [k, (l[i] ?? "").trim()])));
}

const yes = (v) => /^(y|yes|true|1)$/i.test(String(v || "").trim());
const ten = (s) => String(s || "").replace(/\D/g, "").slice(-10);

/**
 * dncResult({ queueId, apiKey, fetchFn }) → { pending } | { pending: false, byPhone: Map(10-digit → { dnc, litigator, clean }) }
 * The per-number verdicts live only in the CSV at download_url.
 */
export async function dncResult({ queueId, apiKey, fetchFn = fetch }) {
  const r = await fetchFn(`${BASE}/v2/api/dnc/queue/${queueId}`, { headers: headers(apiKey), signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`DNC scrub status failed (${r.status})`);
  const j = await r.json().catch(() => ({}));
  if (j.pending !== false || !j.download_url) return { pending: true };
  const csv = await fetchFn(j.download_url, { signal: AbortSignal.timeout(60000) }).then((x) => x.text());
  const byPhone = new Map();
  for (const row of parseCsv(csv)) {
    const n = ten(row.phone);
    if (!n) continue;
    const dnc = yes(row.national_dnc) || yes(row.state_dnc);
    const litigator = yes(row.litigator);
    byPhone.set(n, { dnc, litigator, clean: row.is_clean ? yes(row.is_clean) : !dnc && !litigator });
  }
  return { pending: false, byPhone, credits: Number(j.credits_deducted) || 0 };
}
