// routes/luxury.js — the Luxury page's light tracker (Matt, 2026-12-14): a
// hand-picked stage per seller and per builder, from a dropdown on the
// Sellers and Builders pages. Stages and rules in shared/luxury-tracker.js.
//
//   GET  /api/luxury/tracker             { side? } → { entries: [{ side, key, stage, note, label, updatedAt }] }
//   POST /api/luxury/tracker             { side, key, stage, note?, label? } → { entry }
//
// Bookkeeping only: nothing here sends, schedules or prices anything.

import express from "express";
import { store } from "../store.js";
import { normalizeTrackerEntry, TRACKER_SIDES } from "../shared/luxury-tracker.js";

const fail = (res, err) => res.status(err?.http || 500).json({ error: err?.message || String(err) });

export default function createLuxuryRouter({ resolveLocation, db = store } = {}) {
  const router = express.Router();

  router.get("/tracker", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const side = TRACKER_SIDES.includes(String(req.query?.side || "")) ? String(req.query.side) : null;
      res.json({ entries: await db.listLuxuryTracker(locationId, side) });
    } catch (err) { fail(res, err); }
  });

  router.post("/tracker", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const b = req.body || {};
      const entry = normalizeTrackerEntry(String(b.side || ""), b.key, b);
      res.json({ entry: await db.setLuxuryTracker(locationId, entry) });
    } catch (err) { fail(res, err); }
  });

  return router;
}
