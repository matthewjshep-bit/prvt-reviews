// reviewed-lessons.js — reads what Matt corrected and hands the bot the few
// lessons that fit the text it is about to answer (shared/reviewed-lessons.js
// has the rules). Off until conversationAi.learnFromReviews is on.
//
// No model call and no message leaves here. One store read a location, kept
// for LESSONS_FRESH_MS: a correction reaches later drafts within half an hour.
// A read that fails means no lessons, never a failed reply.

import { laneFor } from "./shared/draft-lane.js";
import { lessonsFrom, pickLessons, lessonsText, EXAMPLES_IN_PROMPT, LESSON_DAYS } from "./shared/reviewed-lessons.js";
import { ROW_FEEDBACK_EVENT } from "./shared/row-feedback.js";
import { examplesFor } from "./conversation-prompt.js";

export const LESSONS_FRESH_MS = 30 * 60 * 1000;
export const REVIEWED_LIMIT = 300;
const NOTED_READS = 100;

const cache = new Map();   // locationId → { at, reviewed: Promise<{ drafts, events }> }
export const _resetLessons = () => cache.clear();

async function readReviewed({ store, locationId, now }) {
  const since = new Date(now - LESSON_DAYS * 86400000).toISOString();
  const [drafts, events] = await Promise.all([
    store.listReviewedDrafts(locationId, { since, limit: REVIEWED_LIMIT }),
    store.listContactEventsSince?.(locationId, since, { types: [ROW_FEEDBACK_EVENT], limit: 500 }) || [],
  ]);
  // A note on Today names the draft it was about; most of those weren't edited.
  const have = new Set(drafts.map((d) => d.id));
  const ids = [...new Set(events.map((e) => e.data?.draftId).filter((id) => id && !have.has(id)))].slice(0, NOTED_READS);
  const noted = (await Promise.all(ids.map((id) => store.getReplyDraft(id).catch(() => null)))).filter((d) => d?.locationId === locationId);
  return { drafts: [...drafts, ...noted], events };
}

/**
 * reviewedLessonsFor({ store, locationId, config, party, lane, message, now }) → { text, ids }
 *
 * `text` is the block for the prompt; `ids` goes on the draft (`learnedFrom`),
 * so what a lesson did to later replies can be counted.
 */
export async function reviewedLessonsFor({ store, locationId, config, party = "", lane = "", message = "", now = Date.now() }) {
  const none = { text: "", ids: [] };
  if (!config?.learnFromReviews?.enabled || !String(message || "").trim() || typeof store?.listReviewedDrafts !== "function") return none;
  const mine = laneFor({ party, lane });
  if (!mine) return none;
  try {
    let c = cache.get(locationId);
    if (!c || now - c.at > LESSONS_FRESH_MS || now < c.at) {
      c = { at: now, reviewed: readReviewed({ store, locationId, now }) };
      cache.set(locationId, c);
      c.reviewed.catch(() => cache.delete(locationId));
    }
    const { drafts, events } = await c.reviewed;
    // The first dozen examples are already in every prompt; the rest were never read.
    const examples = examplesFor({ config, party, lane }).slice(EXAMPLES_IN_PROMPT);
    const { lessons } = lessonsFrom({ drafts, events, examples, now });
    const picked = pickLessons({ lessons, lane: mine, message });
    return { text: lessonsText(picked), ids: picked.map((l) => l.id) };
  } catch (e) {
    console.log(`reviewed lessons not read: ${String(e?.code || e?.name || "error")}`);
    return none;
  }
}
