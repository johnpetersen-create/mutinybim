/** @jest-environment node */
// Which commits CI's secret scan reads for each event that starts it.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const workflow = fs.readFileSync(path.join(__dirname, "../../workflows/ci.yml"), "utf8");

/** Works out LOG_RANGE as GitHub would. The operators it uses mean the same in JavaScript. */
function logRange(event_name, event = {}) {
  const expression = workflow.match(/LOG_RANGE: >-\s+\$\{\{([\s\S]+?)\}\}/)?.[1];
  if (!expression) throw new Error("ci.yml has no LOG_RANGE expression");
  const format = (text, ...values) => text.replace(/\{(\d)\}/g, (_, i) => values[i]);
  return vm.runInNewContext(expression, { github: { event_name, event }, format });
}

test("a pull request and a merge queue entry scan only their own commits", () => {
  expect(logRange("pull_request", { pull_request: { base: { sha: "aaa" }, head: { sha: "bbb" } } })).toBe("aaa..bbb");
  expect(logRange("merge_group", { merge_group: { base_sha: "ccc", head_sha: "ddd" } })).toBe("ccc..ddd");
});

test("a push to main and a manual run scan every branch", () => {
  expect(logRange("push")).toBe("--all");
  expect(logRange("workflow_dispatch")).toBe("--all");
});
