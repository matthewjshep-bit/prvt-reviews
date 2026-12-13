// Listing evidence is independent of the price tier. No additional detail calls.
export function newBuild(c, now = Date.now()) {
  const year = new Date(Date.parse(c.saleDate) || now).getUTCFullYear();
  return !!(c.isNewConstruction || c.newConstruction || c.yearBuilt >= year - 2 ||
    /\b(?:new construction|newly built|brand[ -]new (?:home|house|build)|new build|just built|ground[ -]up construction)\b/i.test(c.description));
}

export function completedRemodel(text = "") {
  if (/\b(?:needs?|potential|opportunity|plans?|unfinished|partially|not yet|ready for|bring your|as.is|fixer)\b/i.test(text)) return false;
  return /\b(?:(?:fully|completely|entirely|extensively|beautifully|recently|newly|tastefully) (?:remodelled|remodeled|renovated) (?:home|house|rambler|residence|bungalow|craftsman|split|throughout)|(?:fully|completely|entirely|extensively) (?:remodeled|renovated)(?=[!.,;]|$)|full (?:home|house) (?:remodel|renovation)|(?:remodeled|renovated) (?:from top to bottom|throughout))\b/i.test(text) ||
    (/\b(?:new|remodeled|renovated|updated) kitchen\b/i.test(text) && /\b(?:new|remodeled|renovated|updated) bath(?:room)?s?\b/i.test(text));
}

const known = x => Number.isFinite(x) && x > 0;
const house = c => c?.homeType === "SINGLE_FAMILY" && c.yearBuilt >= 1800 &&
  [c.yearBuilt,c.beds,c.baths,c.sqft].every(known);
const street = a => String(a || "").split(",")[0].toLowerCase().replace(/[^a-z0-9]/g,"");

// Input is already ordered by similarity, never by sale price.
export function supportedSales(subject, pool, address, now = Date.now()) {
  if (!house(subject) || !Array.isArray(pool)) return [];
  const seen = new Set([street(address), ""]), ids = new Set();
  return pool.filter(c => {
    if (!house(c) || newBuild(c,now) || !c.id || ids.has(String(c.id)) || seen.has(street(c.address)) ||
        c.status !== "SOLD" || !known(c.price) || c.remodel !== "renovated" || c.verifiedRemodel !== true ||
        !Array.isArray(c.side?.across) || c.side.across.length || !known(c.distance) || c.distance > 1) return false;
    const age = now - Date.parse(c.saleDate);
    if (!(age >= 0 && age <= 365*86400000) || Math.abs(c.yearBuilt-subject.yearBuilt)>30 ||
        Math.abs(c.sqft-subject.sqft)>subject.sqft*0.2 || Math.abs(c.beds-subject.beds)>1 ||
        Math.abs(c.baths-subject.baths)>1) return false;
    seen.add(street(c.address));
    ids.add(String(c.id));
    return true;
  });
}

// Rebuild the check from the exact sales that carried the published ARV.
// Blend raw and size-scaled sale prices to avoid pricing land by floor area.
export function supportedValue(snapshot, address, now = Date.now()) {
  const s = snapshot?.subjectInfo, cs = snapshot?.comps, selected = cs?.selected;
  if (!Array.isArray(selected) || selected.length < 3 || selected.length > 4 ||
      !Array.isArray(cs.result?.comps) || cs.result.loadedFor !== address) return null;
  const sales = supportedSales(s, cs.result.comps.filter(c => selected.includes(c?.id)), address, now);
  if (sales.length !== selected.length) return null;
  const values = sales.map(c => c.price*(1+s.sqft/c.sqft)/2).sort((a,b)=>a-b);
  const median = values.length===3 ? values[1] : (values[1]+values[2])/2;
  return values.at(-1)-values[0] <= median*0.25 ? median : null;
}
