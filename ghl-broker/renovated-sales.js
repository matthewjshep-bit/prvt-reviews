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
export function saleRange(subject, sales) {
  if (sales.length < 3) return null;
  const values = sales.map(c => c.price*(1+subject.sqft/c.sqft)/2).sort((a,b)=>a-b);
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[mid] : (values[mid-1]+values[mid])/2;
  return { low: values[0], median, high: values.at(-1), wide: values.at(-1)-values[0] > median*0.25 };
}

export function supportedValue(snapshot, address, now = Date.now()) {
  const s = snapshot?.subjectInfo, cs = snapshot?.comps, selected = cs?.selected;
  if (!Array.isArray(selected) || selected.length < 3 || selected.length > 4 ||
      !Array.isArray(cs.result?.comps) || cs.result.loadedFor !== address) return null;
  const sales = supportedSales(s, cs.result.comps.filter(c => selected.includes(c?.id)), address, now);
  if (sales.length !== selected.length) return null;
  const range = saleRange(s, sales);
  return range.wide ? null : range.median;
}

// Pay for one small photo batch only if it could complete a qualifying set.
// Reuse detail photos already retrieved for these sales. Never upgrade a
// price proxy alone or infer renovation from an inconclusive photo scan.
export async function verifyBorderline({subject,address,pool,media,grade,now=Date.now()}) {
  const confirmed=supportedSales(subject,pool,address,now);
  if (confirmed.length>=3) return [];
  const candidates=supportedSales(subject,pool.filter(c=>!c.verifiedRemodel).map(c=>({...c,verifiedRemodel:true})),address,now)
    .filter(c=>media.get(c.id)?.photos?.length>=4 && !confirmed.some(v=>v.id===c.id || street(v.address)===street(c.address)));
  if (confirmed.length+candidates.length<3) return [];
  const batch=candidates.slice(0,3-confirmed.length).map(c=>({...c,...media.get(c.id)}));
  const result=await grade(batch);
  return batch.filter(c=>result.grades.some(g=>String(g.id)===String(c.id) &&
    g.condition==="renovated" && g.confidence==="high" && g.imagesRead>=4)).map(c=>c.id);
}

// Explain the limiting evidence without changing eligibility or commissioning
// additional lookups. A listing keyword alone cannot verify renovation.
export function evidenceGap(subject, selected, verified) {
  if (!house(subject)) return "Incomplete house facts or outside single-family scope";
  if (selected.length < 3) return "Fewer than three sales";
  if (verified.length === selected.length) return "";
  const missing = [];
  if (selected.some(c=>!Array.isArray(c.side?.across))) missing.push("road map unavailable");
  if (selected.some(c=>c.side?.across?.length)) missing.push("road crossing");
  if (selected.some(c=>newBuild(c))) missing.push("new construction");
  if (selected.some(c=>!c.verifiedRemodel)) missing.push("renovation unconfirmed");
  return missing.join(" · ") || "Check sale dates, property match and distance";
}
