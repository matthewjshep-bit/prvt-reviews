import { luxuryBuyBox } from "@shared/luxury-buyers.js";

export const pretty = (key) =>
  String(key || "Unknown area")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (s) => s.toUpperCase());
export const projectDate = (d) => d.builderExit?.date || d.exitDate || d.priorLotDate || "";

// A recorded site and a buyer's stated market are different evidence.
// Never infer a contact from a matching agent, name or address.
export function directory(investors, projects, pockets) {
  // Several sourcing circles can cover one named neighborhood.
  const canonical = new Map();
  const aliases = new Map();
  for (const p of pockets) {
    const key = (p.name || p.id).trim().toLowerCase();
    if (!canonical.has(key)) canonical.set(key, p.id);
    aliases.set(p.id, canonical.get(key));
  }
  const areaOf = (id) => aliases.get(id) || id;
  const names = new Map(pockets.map((p) => [p.id, p.name]));
  const rows = new Map(),
    excluded = new Set();
  for (const i of investors) {
    if (!i.contactId) continue;
    if (i.status === "archived" || i.relationship === "opted_out" || i.lux?.agent || i.lux?.refuses) {
      excluded.add(i.contactId);
      continue;
    }
    if (!i.lux?.fits) continue;
    rows.set(i.contactId, {
      id: i.contactId,
      name: i.name || i.company || "Unnamed buyer",
      inv: i,
      areas: [...new Set((i.pockets || []).map(areaOf))],
      criteria: luxuryBuyBox(i),
      sites: [],
    });
  }
  for (const b of projects) {
    if (excluded.has(b.contactId)) continue;
    const d = b.doc || {};
    const name = String(d.builderContact?.entity || d.builder || "").trim();
    const id = b.contactId || (name ? "entity:" + name.toLowerCase() : "");
    if (!id || (!rows.has(id) && !name)) continue;
    if (!rows.has(id)) rows.set(id, { id, name, areas: [], criteria: [], sites: [] });
    const row = rows.get(id);
    const area = areaOf(b.pocketId);
    if (area && !row.areas.includes(area)) row.areas.push(area);
    row.sites.push({ ...d, key: b.builderKey, area });
  }
  const label = (id) => names.get(id) || pretty(id);
  return [...rows.values()].map((row) => ({
    ...row,
    labels: row.areas.map(label),
    cities: (row.inv?.markets?.cities || []).map(pretty),
    sites: row.sites
      .map((s) => ({ ...s, label: label(s.area) }))
      .sort((a, b) => projectDate(b).localeCompare(projectDate(a))),
  }));
}

export function selectBuilders(rows, area, q, recorded) {
  const needle = q.trim().toLowerCase();
  return rows
    .filter((r) => !area || r.areas.includes(area))
    .map((r) => ({ ...r, sites: r.sites.filter((s) => !area || s.area === area) }))
    .filter(
      (r) =>
        (!recorded || r.sites.length) &&
        [
          r.name,
          r.inv?.company,
          r.inv?.phone,
          r.inv?.email,
          ...(area ? [r.labels[r.areas.indexOf(area)]] : r.labels),
          ...r.cities,
          ...r.sites.flatMap((s) => [s.address, s.builderContact?.entity, s.builder]),
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle),
    )
    .sort((a, b) => b.sites.length - a.sites.length || a.name.localeCompare(b.name));
}
