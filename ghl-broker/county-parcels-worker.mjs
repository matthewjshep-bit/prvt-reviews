// county-parcels-worker.mjs — the county read in its own process
// (county-parcels.js pullCountyPocketsIsolated). Reads { pockets, now } as
// JSON on stdin, writes { lines, rows } as JSON on stdout. Exits non-zero on
// any failure, with the message (never a name or an address) on stderr.

import { pullCountyPockets } from "./county-parcels.js";

let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const { pockets = [], now = Date.now() } = JSON.parse(input || "{}");
  const res = await pullCountyPockets({ pockets, now });
  process.stdout.write(JSON.stringify(res));
} catch (e) {
  process.stderr.write(`${String(e?.message || e).slice(0, 200)}\n`);
  process.exitCode = 1;
}
