/**
 * @jest-environment node
 *
 * Bare namespace aliases find the whole family in a short search. A longer
 * query still ranks on its own meaning, including pipe and duct branches.
 */
import { searchReference } from "../src";

const names = (q: string, limit?: number) => searchReference(q, limit).map((h) => h.name);

describe("search: a namespace's own name finds its functions", () => {
  it.each(["branch", "branches", " BRANCH? "])("'%s' returns the branches.* family in the default results", (query) => {
    const hits = names(query);
    for (const fn of ["branches.create", "branches.checkout", "branches.proposeMerge", "branches.close", "branches.list", "branches.current", "branches.rebaseFromMain", "branches.rebase", "branches.mergeInto", "branches.ownRevisions", "branches.undo", "branches.discardChanges"]) expect(hits).toContain(fn);
    // Routing functions that only mention a pipe branch come after the namespace.
    const firstRoute = hits.findIndex((n) => n.startsWith("routes."));
    if (firstRoute >= 0) expect(hits.indexOf("branches.proposeMerge")).toBeLessThan(firstRoute);
  });

  it("respects short result limits unless the full namespace was explicitly requested", () => {
    expect(names("branch", 3)).toHaveLength(3);
    expect(names("branches", 3)).toHaveLength(3);
    expect(names("branches.*", 3)).toHaveLength(12);
  });

  it.each([
    ["close pipe branch", "routes.trimExtend"],
    ["branch from a pipe", "routes.branch"],
    ["branch from riser", "routes.branch"],
    ["branch too close", "routes.resize"],
    ["branch history", "checks.collapseHistoryRows"],
    ["check valve", "plumbing.placeAccessory"],
    ["building section", "documents.sectionView"],
    ["visual check", "documents.renderSheet"],
  ])("keeps '%s' on its original operation", (query, target) => {
    expect(names(query)[0]).toBe(target);
  });

  it.each([
    ["which branch am I on?", "branches.current"],
    ["request review before merging to Main", "branches.proposeMerge"],
    ["submit branch for approval", "branches.proposeMerge"],
  ])("finds the hosted branch action for '%s'", (query, target) => {
    expect(names(query)[0]).toBe(target);
  });

  it("keeps a specific query's best match first", () => {
    expect(names("close branch")[0]).toBe("branches.close");
    expect(names("merge branch")[0]).toBe("branches.proposeMerge");
    expect(names("rebase from main")[0]).toBe("branches.rebaseFromMain");
    expect(names("tap a branch next to a datum")[0]).toBe("Tap a branch next to a datum level on a riser");
    expect(names("tap a branch next to a datum")).toContain("routes.branch");
  });

  it("leaves searches with no namespace word as they were", () => {
    expect(names("render a 3d view to png")[0]).toBe("documents.renderView");
  });
});
