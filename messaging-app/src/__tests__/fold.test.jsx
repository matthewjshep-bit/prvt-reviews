import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Fold from "../Fold.jsx";

// Agent texts and Buyer texts mounted their whole lists inside shut folds, so
// every visit read data nobody looked at.
test("a closed section mounts nothing until it is opened", () => {
  let mounted = 0;
  const List = () => { mounted += 1; return <p>the list</p>; };
  const shut = renderToStaticMarkup(<Fold title="Agent list" note="everyone"><List /></Fold>);
  expect(shut).toContain("Agent list");
  expect(shut).not.toContain("the list");
  expect(mounted).toBe(0);
  expect(renderToStaticMarkup(<Fold title="Agent list" defaultOpen><List /></Fold>)).toContain("the list");
});
