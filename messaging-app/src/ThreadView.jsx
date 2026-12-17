// ThreadView.jsx — a conversation with one person, as bubbles. Theirs on the
// left, ours on the right in blue; calls and voicemails in italics; email
// and other channels labelled. Messages come oldest first from
// GET /api/contacts/:id/thread.
//
// Presentational: the draft's "Show conversation" peek, the work pane and the
// contact drawer load the thread themselves and hand it here. The last two
// read it in a box of its own (ThreadBox), above the reply box.

import React, { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";

const stamp = (at) => (at ? new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const dayOf = (at) => (at ? new Date(at).toDateString() : "");

export function Bubble({ m }) {
  const ours = m.dir === "out";
  const call = m.channel === "call" || m.channel === "voicemail";
  return (
    <div className={`flex ${ours ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[80%] rounded-lg px-2.5 py-1.5 text-sm ${ours ? "bg-blue-600 text-white" : "border border-slate-200 bg-white text-slate-900"}`}>
        {call
          ? <span className="italic">{ours ? "We called" : "They called"}{m.channel === "voicemail" ? " · voicemail" : ""}{m.body ? ` — ${m.body}` : ""}</span>
          : <span className="whitespace-pre-wrap break-words">{m.body}</span>}
        <div className={`mt-0.5 text-xs ${ours ? "text-white" : "text-slate-500"}`}>
          {m.channel !== "sms" ? `${m.channel} · ` : ""}{stamp(m.at)}
        </div>
      </div>
    </div>
  );
}

/**
 * <ThreadView messages more dayBreaks />
 *   more       the broker had older messages than it sent
 *   dayBreaks  a quiet date line between days (the work pane's long view)
 */
export default function ThreadView({ messages = [], more = false, dayBreaks = false, moreHint = "open the contact for the rest" }) {
  return (
    <div className="space-y-1.5">
      {more && <div className="text-center text-xs text-slate-500">Showing the latest {messages.length} — {moreHint}.</div>}
      {messages.map((m, i) => {
        const breakHere = dayBreaks && dayOf(m.at) && dayOf(m.at) !== dayOf(messages[i - 1]?.at);
        return (
          <React.Fragment key={m.id || i}>
            {breakHere && (
              <div className="pt-1.5 text-center text-xs font-medium text-slate-500">
                {new Date(m.at).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}
              </div>
            )}
            <Bubble m={m} />
          </React.Fragment>
        );
      })}
    </div>
  );
}

/**
 * <ThreadBox thread error who className /> — the conversation in a box that
 * scrolls by itself and opens on the newest message. It stays there when the
 * box changes size (the tab it's in opens, the reply grows) unless you have
 * scrolled up, and it never scrolls the page around it.
 *   thread  GET /api/contacts/:id/thread's answer; null while it loads
 *   who     the contact id: another person starts at their newest message
 */
export function ThreadBox({ thread = null, error = "", who = "", className = "" }) {
  const box = useRef(null);
  const atEnd = useRef(true);
  const toEnd = () => { if (box.current) box.current.scrollTop = box.current.scrollHeight; };
  const count = thread?.messages?.length || 0;
  useEffect(() => { atEnd.current = true; toEnd(); }, [count, who]);
  useEffect(() => {
    if (typeof ResizeObserver !== "function" || !box.current) return undefined;
    const seen = new ResizeObserver(() => { if (atEnd.current) toEnd(); });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);
  // Only moving up leaves the end. The reply box can grow before the browser
  // reports our own scroll, and that read as "scrolled up" and left their last
  // message cut off (2026-12-16, on a phone).
  const top = useRef(0);
  const onScroll = (e) => {
    const b = e.currentTarget;
    if (!(b.clientHeight > 0)) return;
    const near = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
    if (near) atEnd.current = true;
    else if (b.scrollTop < top.current) atEnd.current = false;
    top.current = b.scrollTop;
  };
  return (
    <div ref={box} onScroll={onScroll} tabIndex={0} role="region" aria-label="Messages" className={`overflow-y-auto bg-slate-50 px-3 py-3 ${className}`}>
      {!thread && !error && <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={13} className="animate-spin" /> Loading the conversation…</div>}
      {error && !thread && <div className="text-sm text-red-700">Couldn't load the conversation — {error}</div>}
      {thread && !count && <div className="text-sm text-slate-500">No messages with them in GHL yet.</div>}
      {thread && count > 0 && <ThreadView messages={thread.messages} more={thread.more} dayBreaks moreHint="GHL has the older ones" />}
    </div>
  );
}

/** When they last wrote: a draft older than that was written to an earlier message. */
export const lastInboundAt = (thread) => (thread?.messages || []).filter((m) => m.dir === "in" && m.at).map((m) => m.at).sort().at(-1) || null;
