// AppLinks.jsx — links inside Automation and Reports. A plain click stays in
// the app; Cmd-click, or a page with no shell around it, follows the address.

import React from "react";
import { offerEditorUrl } from "./api.js";
import { useOpenContact } from "./ContactLink.jsx";
import { appHref } from "./links.js";
import { pathForLane } from "./app-nav.js";

const LINK = "text-blue-700 underline-offset-2 hover:underline";
const plain = (e) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button);

/** Another page of the console. `go` is the shell's. */
export function PageLink({ go, lane = "agents", view, className = "", children, ...rest }) {
  const onClick = (e) => { if (go && plain(e)) { e.preventDefault(); go({ lane, view }); } };
  return <a href={appHref(pathForLane(lane), view)} onClick={onClick} className={`font-semibold ${LINK} ${className}`} {...rest}>{children}</a>;
}

/** One offer, opened over this page where the shell can; its own tab where it can't. */
export function OfferLink({ offerId, className = "", children }) {
  const open = useOpenContact()?.openOffer;
  if (!offerId) return <span className={className}>{children}</span>;
  const onClick = (e) => { if (open && plain(e)) { e.preventDefault(); open(offerId); } };
  return <a href={offerEditorUrl(offerId)} onClick={onClick} {...(open ? {} : { target: "_blank", rel: "noreferrer" })} className={`${LINK} ${className}`}>{children}</a>;
}
