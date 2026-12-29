// Run the same source against synthetic hosted metadata with only the three read/report functions.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./branch-checkpoint.bimscript.js", import.meta.url), "utf8");
const shim = source.replace('import { branches, defineScript } from "@permitzip/bim-script";',
  'const defineScript = s => s, branches = { current: ctx => ctx.source, list: ctx => ctx.visible };');
const script = (await import("data:text/javascript," + encodeURIComponent(shim))).default;
const base = { id: "design", parentId: null, revision: 44, state: "open", baseRevision: 5, proposal: null };
const args = { expectedBranch: "design", expectedParent: "Main", parentRevision: "5" };
const proposal = {
  id: "review", state: "open", branchHead: 44, mainHead: 5,
  checks: { revision: 44, scope: { model: "source", baseRevision: 5, targetRevision: 5 },
    complete: true, counts: { error: 0, warning: 3 }, removed: 0 }
};
function check(change = {}, values = {}, others = []) {
  const reports = [];
  const source = change === null ? null : { ...base, ...change };
  const visible = source ? [source, ...others] : others;
  const before = JSON.stringify(visible);
  script.run({ source, visible, report: (_, data) => reports.push(data) }, { ...args, ...values });
  assert.equal(JSON.stringify(visible), before);
  assert.equal(reports.length, 1);
  return reports[0];
}
test("only metadata is requested and no commands are available", () => {
  assert.deepEqual(script.reads, {});
  assert.deepEqual([...source.matchAll(/\b(?:ctx|branches)\.\w+/g)].map(m => m[0]).sort(),
    ["branches.current", "branches.list", "ctx.report"]);
});
test("compare the parent to the fork revision regardless of branch edit count", () => {
  const now = check();
  assert.equal(now.drift, "current");
  assert.equal(now.parentRevisionsBehind, 0);
  assert.equal(now.proposal, "none");
  assert.equal(check({ baseRevision: 0 }, { parentRevision: "0" }).drift, "current");
  const one = check({}, { parentRevision: "6" });
  assert.equal(one.drift, "behind");
  assert.equal(one.parentRevisionsBehind, 1);
  assert.match(one.next.join(" "), /rebase/);
});
test("verify exact source, explicit parent and writable source state", () => {
  for (const b of [null, {id:"other"}, {state:"merged"}, {state:"closed"}, {parentId:undefined}, {parentId:"sibling"}])
    assert.equal(check(b).drift, "unverified");
  assert.equal(check({}, { expectedParent:"" }).drift, "unverified");
  assert.equal(check({}, { expectedBranch:"" }).drift, "unverified");
});
test("invalid or older summary revisions cannot establish freshness", () => {
  for (const parentRevision of ["", " ", "-1", "0x10", "1e3", "6.5", "9007199254740992", "4"])
    assert.equal(check({}, { parentRevision }).drift, "unverified");
});
test("use an open nested parent only on its own revision line", () => {
  const branch = {parentId:"team"}, values = {expectedParent:"team", parentRevision:"9"};
  const parent = {id:"team", parentId:null, state:"open"};
  assert.equal(check(branch, values, [parent]).parentRevisionsBehind, 4);
  assert.equal(check(branch, values).drift, "unverified");
  for (const state of ["closed", "merged"])
    assert.equal(check(branch, values, [{ ...parent, state }]).drift, "unverified");
});
test("detect directly dependent and inherited open copies through merged children", () => {
  const children = [
    { id:"direct", parentId:"design", state:"open" },
    { id:"middle", parentId:"design", state:"merged" },
    { id:"nested", parentId:"middle", state:"merge_proposed" },
    { id:"closed", parentId:"design", state:"closed" },
    { id:"excluded", parentId:"closed", state:"open" }
  ];
  const x = check({}, {parentRevision:"6"}, children);
  assert.equal(x.visibleOpenDependents, 2);
  assert.equal(x.exampleDependent, "direct");
  assert.match(x.next[0], /owners/);
});
test("a matching comparison is only a source check", () => {
  const x = check({proposal});
  assert.deepEqual(x.proposal.stale, []);
  assert.equal(x.sourceChecks.complete, true);
  assert.equal(x.sourceChecks.warnings, 3);
  assert.equal(x.sourceChecks.comparison.model, "source");
  assert.match(x.next.join(" "), /reviewer/);
});
test("pending review can be stale, incomplete and have errors at once", () => {
  const x = check({state:"merge_proposed", revision:45, baseRevision:6, proposal:{...proposal,
    checks:{...proposal.checks, complete:false, counts:{error:1,warning:0}, removed:2}}}, {parentRevision:"7"});
  assert.equal(x.drift, "behind");
  assert.equal(x.proposal.stale.length, 5);
  assert.equal(x.sourceChecks.complete, false);
  assert.equal(x.sourceChecks.errors, 1);
  assert.match(x.next.join(" "), /refresh/);
  assert.match(x.next.join(" "), /removals/);
});
test("unknown proposal and unavailable checks stay distinct from a clear review", () => {
  assert.equal(check({proposal:undefined}).proposal, "unknown");
  assert.equal(check({state:"merge_proposed"}).proposal, "unknown");
  const x = check({proposal:{id:"waiting",state:"open"}});
  assert.equal(x.sourceChecks, null);
  assert.match(x.next.join(" "), /refresh/);
  const y = check({proposal:{...proposal,checks:{...proposal.checks,scope:undefined}}});
  assert.equal(y.sourceChecks.comparison, null);
  assert.match(y.next.join(" "), /refresh/);
});
