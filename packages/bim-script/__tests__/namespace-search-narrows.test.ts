/**
 * A namespace lookup with `search` returns the entries that match the search,
 * not the whole namespace (#1117).
 *
 * Every entry of a namespace carries the namespace's own word in its name
 * (`routes.branch`), so a search that also says that word ("route a drain")
 * matched every entry and the answer was the whole namespace again. The
 * namespace is already chosen: its own word narrows nothing and is left out
 * of the match.
 */
import { kitNamespaceCatalog, queryKitNamespace } from "../src/index";

const names = (ns: string, search?: string) => (queryKitNamespace(ns, search)?.functions ?? []).map((f) => f.name);

describe("queryKitNamespace narrows a namespace by search (#1117)", () => {
  it("a search that repeats the namespace's own word answers like the search without it", () => {
    const whole = queryKitNamespace("routes");
    const narrowed = queryKitNamespace("routes", "route a drain");
    expect(whole).not.toBeNull();
    expect(narrowed).not.toBeNull();
    expect(narrowed!.functions.length).toBeGreaterThan(0);
    expect(narrowed!.functions.length).toBeLessThan(whole!.functions.length);
    expect(names("routes", "route a drain")).toEqual(names("routes", "drain"));
    expect(names("routes", "routes drain")).toEqual(names("routes", "drain"));
    // Narrowed below the compact limit, each match comes whole: signature and worked example.
    expect(narrowed!.compact).toBe(false);
    expect(narrowed!.functions.every((f) => "signature" in f && "example" in f)).toBe(true);
    // The recipes narrow the same way.
    expect((narrowed!.recipes ?? []).map((r) => r.name)).toEqual((queryKitNamespace("routes", "drain")!.recipes ?? []).map((r) => r.name));
  });

  it("says how many entries matched, next to the namespace's total", () => {
    const narrowed = queryKitNamespace("routes", "route a drain")!;
    expect(narrowed.total).toBe(queryKitNamespace("routes")!.functions.length);
    const hits = [...narrowed.functions];
    let page = narrowed;
    while (page.next_offset !== undefined) {
      const offset = page.next_offset;
      page = queryKitNamespace("routes", "route a drain", { offset })!;
      expect(page.next_offset === undefined || page.next_offset > offset).toBe(true);
      hits.push(...page.functions);
    }
    expect(narrowed.matched).toBe(hits.length);
    expect(new Set(hits.map((h) => h.name)).size).toBe(hits.length);
    expect(hits.map((h) => h.name)).toContain("routes.setBranchSystem");
    expect(queryKitNamespace("routes")!.matched).toBeUndefined();
  });

  it("in every namespace, its own name plus a word nothing matches finds nothing", () => {
    const namespaces = kitNamespaceCatalog().filter((n) => n.namespace).map((n) => n.namespace);
    expect(namespaces.length).toBeGreaterThan(5);
    const leaked = namespaces.filter((ns) => names(ns, `${ns} zzzqqx`).length > 0);
    expect(leaked).toEqual([]);
  });

  it("a namespace that lists a second prefix keeps that prefix's word as a search word (parts and PartBuilder)", () => {
    const whole = names("parts");
    const builder = names("parts", "builder");
    expect(whole.some((n) => n.startsWith("PartBuilder.")) && whole.some((n) => n.startsWith("parts."))).toBe(true);
    expect(builder.length).toBeGreaterThan(0);
    expect(builder.length).toBeLessThan(whole.length);
    expect(names("parts", "parts builder")).toEqual(builder);
    expect(names("parts", "parts zzzqqx")).toEqual([]);
  });

  it("controls: the namespace's word alone still lists it, a plain search is unchanged, and no match stays empty", () => {
    expect(names("routes", "routes")).toEqual(names("routes"));
    expect(names("routes", "branch")).toEqual(expect.arrayContaining(["routes.branch", "routes.removeBranch"]));
    expect(names("routes", "branch").length).toBeLessThan(names("routes").length);
    expect(names("routes", "zzzqqx")).toEqual([]);
    expect(queryKitNamespace("no-such-namespace", "drain")).toBeNull();
  });
});
