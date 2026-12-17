import { bundleItems, bundleWithItems, checkBundle, contentHashOf, demandProfileFromItem, demandProfileItemKeyIssues, demandProfileItemSchema, libraryBundleSchema, makeItem, parseItem, LIBRARY_ITEM_TYPES } from "../src";
import { bimDemandProfileCheck, demandProfileItemIssues } from "../src/bim-calc";
import { bimFormulaEngine, bimUnitsCatalog } from "../src/bim-formula";

// Every figure here is made up for the test: a firm's own decision, not a code value.
const derived = {
  id: "firm:demand:benches",
  revision: 2,
  key: "firm.benches",
  name: "Firm bench receptacles",
  trade: "electrical",
  edition: "2023",
  profile: { id: "firm.benches", label: "Firm profile: bench receptacles at 100%", version: "2", base: "nec-2023", overrides: [{ line: "receptacle", rule: { kind: "full" }, reason: "Bench circuits run together" }] },
};

const whole = {
  id: "firm:demand:fixtures",
  revision: 1,
  key: "firm.fixture-units",
  name: "Firm fixture-unit demand",
  trade: "plumbing",
  profile: {
    schema: 2,
    id: "firm.fixture-units",
    label: "Firm fixture units",
    version: "1",
    verification: { status: "firm", note: "Made up for the test. Not a code value." },
    loadUnit: { kind: "power_apparent", unit: "VA" },
    continuous: { factor: 1, classes: [] },
    lines: [{ key: "fixtures", label: "Fixtures", classes: ["fixture"], rule: { kind: "factor", factor: 0.5 }, cite: [{ source: "design_criteria", code: "Test criteria", edition: null, clause: "made-up figure", detail: "half" }] }],
    unlisted: { rule: "refuse", key: "unlisted", label: "Unlisted", cite: [{ source: "design_criteria", code: "Test criteria", edition: null, clause: "made-up figure", detail: "every class is on a line" }] },
  },
};

describe("demand_profile firm-library items", () => {
  it("is a library item type that round-trips through a bundle with a content hash", () => {
    expect(LIBRARY_ITEM_TYPES).toContain("demand_profile");
    const parsed = demandProfileItemSchema.parse(derived);
    const item = makeItem("demand_profile", parsed);
    expect(parseItem(item).ok).toBe(true);
    expect(contentHashOf(item)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(demandProfileItemIssues(parsed)).toEqual([]);
    expect(demandProfileFromItem(parsed)).toMatchObject({ id: "firm.benches", base: "nec-2023" });

    const bundle = libraryBundleSchema.parse({ format: "mutinybim-library", version: 1, id: "firm-lib", name: "Firm", publisher: "Test firm", revision: 1, demandProfiles: [parsed] });
    const items = bundleItems(bundle);
    expect(items.filter((i) => i.type === "demand_profile")).toHaveLength(1);
    expect(bundleWithItems(bundle, items).demandProfiles).toEqual([parsed]);
    // A bundle written before the section existed still reads.
    expect(libraryBundleSchema.parse({ format: "mutinybim-library", version: 1, id: "old", name: "Old", publisher: "Test firm", revision: 1 }).demandProfiles).toEqual([]);
  });

  it("says in words what is wrong with a profile", () => {
    expect(demandProfileItemIssues(demandProfileItemSchema.parse({ ...derived, key: "firm.other" }))[0]).toMatch(/must be the same/);
    const noReason = { ...derived, profile: { ...derived.profile, overrides: [{ line: "receptacle", rule: { kind: "full" }, reason: " " }] } };
    expect(demandProfileItemIssues(demandProfileItemSchema.parse(noReason))).toEqual([expect.stringMatching(/^its profile: the override of receptacle gives no reason/)]);
    // The same shape check the model's catalog record runs (derivedDemandProfileProblems in bim-calc).
    const issues = (profile: Record<string, unknown>) => demandProfileItemIssues(demandProfileItemSchema.parse({ ...derived, profile: { ...derived.profile, ...profile } })).join(" ");
    expect(issues({ overrides: [...derived.profile.overrides, ...derived.profile.overrides] })).toContain("receptacle is overridden twice");
    expect(issues({ lines: [] })).toMatch(/has no "lines"/);
    expect(issues({ overrides: [{ line: "receptacle", rule: { kind: "full" }, factor: 1, reason: "made-up" }] })).toMatch(/both a rule and a factor/);
    expect(issues({ overrides: [{ line: "receptacle", reason: "made-up" }] })).toMatch(/neither a rule nor a factor/);
    expect(issues({ overrides: [{ line: " ", rule: { kind: "full" }, reason: "made-up" }] })).toMatch(/names no line/);
    expect(issues({ overrides: [{ line: "receptacle", rule: { kind: "full" }, reason: "x".repeat(501) }] })).toMatch(/gives no reason \(at most 500/);
    expect(demandProfileItemIssues(demandProfileItemSchema.parse({ ...derived, profile: { ...derived.profile, overrides: undefined } }))[0]).toMatch(/lists its overrides/);
    expect(demandProfileItemSchema.safeParse({ ...derived, trade: undefined }).success).toBe(false);
    // A negative fact is refused when the item is read, not later on every schedule that names it (#1098 review).
    expect(demandProfileItemSchema.safeParse({ ...derived, facts: { floor_area: -1 } }).success).toBe(false);
    expect(demandProfileItemSchema.safeParse({ ...derived, facts: { floor_area: 0 } }).success).toBe(true);
  });

  it("checks a whole profile when the library loads, whatever its trade", () => {
    const item = demandProfileItemSchema.parse(whole);
    const problems = demandProfileItemIssues(item);
    if (problems.length > 0) {
      // The profile above is meant to be valid: fail with the evaluator's own words.
      throw new Error(problems.join("\n"));
    }
    const broken = demandProfileItemSchema.parse({ ...whole, profile: { ...whole.profile, loadUnit: { kind: "power_apparent", unit: "furlongs" } } });
    expect(demandProfileItemIssues(broken).some((p) => p.startsWith("its profile:"))).toBe(true);
    // Pure key check runs in core without bim-calc; checkBundle runs the evaluator check when injected.
    expect(demandProfileItemKeyIssues(demandProfileItemSchema.parse({ ...derived, key: "firm.other" }))[0]).toMatch(/must be the same/);
    const bundle = libraryBundleSchema.parse({ format: "mutinybim-library", version: 1, id: "firm-lib", name: "Firm", publisher: "Test firm", revision: 1, demandProfiles: [broken] });
    const problemsWithCalc = checkBundle(bundle, { formula: bimFormulaEngine, units: bimUnitsCatalog, checkDemandProfile: bimDemandProfileCheck });
    expect(problemsWithCalc.some((p) => p.message.includes("its profile:"))).toBe(true);
  });
});
