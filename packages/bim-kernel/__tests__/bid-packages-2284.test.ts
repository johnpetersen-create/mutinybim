/**
 * @jest-environment node
 *
 * Bid packages by trade (#2284): named scopes over classification codes, and
 * the check that every measured line lands in exactly one package. Covers a
 * line in no package (coded: a gap; uncoded: apart), an element in two
 * packages, an empty package, prefix matching at its exact boundary,
 * exclusions and inclusions by id (deleted, unmeasured and pointless ones
 * named), a phase alone, refusals in words, the memo, and the live block's
 * options and print.
 */
import { bidPackageProblems, bidPackageSplit, type BidPackageDef, type ModelState } from "../src";
import { bidPackagesInputFromOptions, bidPackagesSheetOptions, bidPackagesSheetSpec, calcSheetTemplate } from "../src/calc-sheets";
import { commit, rect, threeOffices, wallRecord } from "./q7-fixtures";

const CSI = "firm:csi_2018";

function coded(): ModelState {
  let m = threeOffices();
  m = commit(m, { type: "set_classification", elementIds: ["W-11", "W-12"], system: CSI, code: "03 30 00" });
  m = commit(m, { type: "set_classification", elementIds: ["W-13"], system: CSI, code: "05 12 00" });
  m = commit(m, { type: "set_classification", elementIds: ["W-14"], system: CSI, code: "09 21 16" });
  m = commit(m, { type: "set_classification", elementIds: ["W-15"], system: CSI, code: "0330" });
  return m;
}
const model = coded();
const ids = (lines: readonly { readonly elementIds: readonly string[] }[]) => [...new Set(lines.flatMap((l) => l.elementIds))].sort();

describe("bid packages (#2284)", () => {
  const packages: BidPackageDef[] = [
    { id: "BP-03", label: "Concrete", system: CSI, codes: ["03"] },
    { id: "BP-05", label: "Steel", system: CSI, codes: ["05"] },
    { id: "BP-99", label: "Nothing", system: CSI, codes: ["99"] },
    { id: "BP-X", label: "By hand", include: ["W-13"] },
  ];

  it("splits each element's lines into its packages, and names gaps, doubles and empties", () => {
    const s = bidPackageSplit(model, packages);
    expect(s.packages.map((p) => [p.id, p.elementIds])).toEqual([["BP-03", ["W-11", "W-12", "W-15"]], ["BP-05", ["W-13"]], ["BP-99", []], ["BP-X", ["W-13"]]]);
    // W-14 is coded in the packages' system but no package takes it: a gap.
    expect(ids(s.unassigned)).toEqual(["W-14"]);
    // The doors carry no CSI code: apart, not a gap.
    expect(ids(s.uncoded)).toEqual(["D-12", "D-13", "D-14"]);
    expect(s.doubleAssigned.map((d) => [d.elementId, d.packageIds])).toEqual([["W-13", ["BP-05", "BP-X"]]]);
    expect(s.doubleAssigned[0]?.lines.length).toBeGreaterThan(0);
    expect(s.empty).toEqual(["BP-99"]);
    expect(s.packages.map((p) => p.unmatchedCodes)).toEqual([[], [], ["99"], []]);
    expect(s.groupedBy).toBe(CSI);
    expect(s.measuredElements).toBe(8);
    expect(s.namedProblems).toEqual([]);
  });

  it("totals a package's lines from its own elements only, so one line can be split across packages", () => {
    const s = bidPackageSplit(model, [{ id: "A", system: CSI, codes: ["03"], exclude: ["W-12"] }]);
    const a = s.packages[0]!;
    const length = a.lines.find((l) => l.groupKey === `code:${CSI}:03 30 00` && l.measure === "qto.length");
    expect(length?.elementIds).toEqual(["W-11"]);
    expect(length?.value).toBeCloseTo(15 * 304.8 / 1000, 6);
    const gap = s.unassigned.find((l) => l.groupKey === `code:${CSI}:03 30 00` && l.measure === "qto.length");
    expect(gap?.elementIds).toEqual(["W-12"]);
    expect(gap?.key).toBe(length?.key);
  });

  it("matches a prefix exactly as written: a space is part of it", () => {
    const loose = bidPackageSplit(model, [{ id: "A", system: CSI, codes: ["03"] }]).packages[0]!;
    const spaced = bidPackageSplit(model, [{ id: "A", system: CSI, codes: ["03 "] }]).packages[0]!;
    const whole = bidPackageSplit(model, [{ id: "A", system: CSI, codes: ["03 30 00"] }]).packages[0]!;
    const longer = bidPackageSplit(model, [{ id: "A", system: CSI, codes: ["03 30 00 1"] }]).packages[0]!;
    expect(loose.elementIds).toEqual(["W-11", "W-12", "W-15"]);
    expect(spaced.elementIds).toEqual(["W-11", "W-12"]);
    expect(whole.elementIds).toEqual(["W-11", "W-12"]);
    expect(longer.elementIds).toEqual([]);
    expect(longer.unmatchedCodes).toEqual(["03 30 00 1"]);
    // A prefix in another system takes nothing.
    expect(bidPackageSplit(model, [{ id: "A", system: "firm:uniformat_ii", codes: ["03"] }]).packages[0]!.elementIds).toEqual([]);
  });

  it("names ids it couldn't use: not in the model, deleted, nothing measured, excluded but never taken", () => {
    let m = commit(model, { type: "delete_elements", ids: ["W-15"], policy: "disconnect" });
    const s = bidPackageSplit(m, [{ id: "A", system: CSI, codes: ["03"], exclude: ["W-14", "gone"], include: ["lvl-1", "W-15"] }]);
    expect(s.namedProblems).toEqual([
      { packageId: "A", elementId: "W-15", list: "include", reason: "not_in_model" },
      { packageId: "A", elementId: "lvl-1", list: "include", reason: "not_measured" },
      { packageId: "A", elementId: "W-14", list: "exclude", reason: "not_in_codes" },
      { packageId: "A", elementId: "gone", list: "exclude", reason: "not_in_model" },
    ]);
    m = coded();
    expect(bidPackageSplit(m, [{ id: "A", include: ["W-14"] }]).packages[0]!.elementIds).toEqual(["W-14"]);
  });

  it("treats an empty package list as every line in no package, and an empty codes list as no codes", () => {
    const none = bidPackageSplit(model, []);
    expect(none.packages).toEqual([]);
    expect(none.unassigned).toEqual([]);
    expect(ids(none.uncoded)).toEqual(["D-12", "D-13", "D-14", "W-11", "W-12", "W-13", "W-14", "W-15"]);
    const empty = bidPackageSplit(model, [{ id: "A", system: CSI, codes: [] }]);
    expect(empty.empty).toEqual(["A"]);
    expect(ids(empty.uncoded)).toHaveLength(8);
  });

  it("splits one phase's work alone, and refuses a phase the model doesn't have", () => {
    let m = commit(model, { type: "create_phase", phaseId: "ph-2", name: "Phase 2" });
    m = commit(m, { type: "set_element_phases", ids: ["W-15"], phaseCreated: "ph-2" });
    const s = bidPackageSplit(m, [{ id: "A", system: CSI, codes: ["03"] }], { phaseId: "ph-2" });
    expect(s.measuredElements).toBe(1);
    expect(s.packages[0]!.elementIds).toEqual(["W-15"]);
    expect(s.packages[0]!.lines.every((l) => l.work === "new")).toBe(true);
    expect(() => bidPackageSplit(m, [], { phaseId: "nope" })).toThrow(/no phase "nope"/);
  });

  it("refuses a malformed list in words, with every problem named", () => {
    expect(bidPackageProblems({})).toEqual([expect.stringContaining("packages must be a list")]);
    expect(bidPackageProblems([
      { id: "A", system: CSI, codes: [""] },
      { id: "A", codes: ["03"] },
      { id: " B", system: CSI },
      { id: "C", system: CSI, codes: ["03"], exclude: ["W-11"], include: ["W-11"], colour: "red" },
      { id: "D", exclude: "W-11" },
      "E",
    ], { phase: "x", system: "" })).toEqual([
      "unknown option phase (known: system, phaseId)",
      "option system must be a non-empty string",
      "package A: a code prefix can't be empty (it would take every code)",
      "package 2: id A is used twice",
      "package A: codes need the code system they are in (system, such as \"firm:csi_2018\")",
      "package 3: id must be a non-empty string without spaces around it",
      "package 4: unknown key colour (known: id, label, system, codes, exclude, include, splitRole, allowSharedWith)",
      "package C: W-11 is both excluded and included",
      "package D: exclude must be a list of element ids",
      "package 6 must be an object",
    ]);
    expect(() => bidPackageSplit(model, [{ id: "A", codes: ["03"] }])).toThrow(/codes need the code system/);
  });

  it("leaves room areas out even when an explicit package names the room", () => {
    const room = wallRecord("R", { x: 0, y: 0 }, { x: 2000, y: 0 }, {
      kind: "room", name: "Store", number: "101", outline: rect(0, 0, 2000, 3000), areaSqM: 6,
    });
    const rooms = { elements: { ...model.elements, [room.id]: room } };
    const split = bidPackageSplit(rooms, [{ id: "R", include: ["R"] }], { system: CSI });
    expect(split.spacesLeftOut).toBe(1);
    expect(split.empty).toEqual(["R"]);
    expect(split.namedProblems[0]?.reason).toBe("not_measured");
  });

  it("refuses missing entries in a package, prefix or element list before matching", () => {
    const gap = new Array<string>(1);
    expect(bidPackageProblems(new Array(1))).toEqual(["package 1 must be an object"]);
    expect(bidPackageProblems([{ id: "A", system: CSI, codes: gap }])).toEqual(["package A: codes must be a list of code prefixes"]);
    expect(bidPackageProblems([{ id: "A", include: gap }])).toEqual(["package A: include must be a list of element ids"]);
  });

  it("recomputes the same quantities after comparing other scopes on a live model", () => {
    const first = bidPackageSplit(model, packages);
    for (let i = 0; i < 12; i++) bidPackageSplit(model, [{ id: "other-" + i, include: ["W-11", "W-14"] }]);
    const repeated = bidPackageSplit(model, packages);
    expect(repeated).not.toBe(first);
    expect(repeated).toEqual(first);
  });

  it("answers again for a changed model, and the same object for the same one", () => {
    const first = bidPackageSplit(model, packages);
    expect(bidPackageSplit(model, packages)).toBe(first);
    const recoded = commit(model, { type: "set_classification", elementIds: ["W-14"], system: CSI, code: "05 50 00" });
    const again = bidPackageSplit(recoded, packages);
    expect(again).not.toBe(first);
    expect(again.unassigned).toEqual([]);
    expect(again.packages[1]!.elementIds).toEqual(["W-13", "W-14"]);
  });

  it("reports distinct splitRole overlaps as deliberateSplits instead of doubleAssigned", () => {
    const s = bidPackageSplit(model, [
      { id: "BP-03-F", label: "Concrete Furnish", system: CSI, codes: ["03 30"], splitRole: "furnish" },
      { id: "BP-03-I", label: "Concrete Install", system: CSI, codes: ["03 30"], splitRole: "install" },
    ]);
    expect(s.doubleAssigned).toEqual([]);
    expect(s.deliberateSplits.map((d) => [d.elementId, d.packages])).toEqual([
      ["W-11", [{ packageId: "BP-03-F", splitRole: "furnish" }, { packageId: "BP-03-I", splitRole: "install" }]],
      ["W-12", [{ packageId: "BP-03-F", splitRole: "furnish" }, { packageId: "BP-03-I", splitRole: "install" }]],
    ]);
    expect(s.packages.map((p) => p.splitRole)).toEqual(["furnish", "install"]);
  });

  it("still flags same-role (case-insensitive), unmarked, one-sided, and disallowed overlaps as doubleAssigned", () => {
    const sameRole = bidPackageSplit(model, [
      { id: "A", system: CSI, codes: ["05"], splitRole: "Install" },
      { id: "B", system: CSI, codes: ["05"], splitRole: "install" },
    ]);
    expect(sameRole.deliberateSplits).toEqual([]);
    expect(sameRole.doubleAssigned.map((d) => [d.elementId, d.packageIds])).toEqual([["W-13", ["A", "B"]]]);

    const halfMarked = bidPackageSplit(model, [
      { id: "A", system: CSI, codes: ["05"], splitRole: "furnish" },
      { id: "B", system: CSI, codes: ["05"] },
    ]);
    expect(halfMarked.deliberateSplits).toEqual([]);
    expect(halfMarked.doubleAssigned.map((d) => d.elementId)).toEqual(["W-13"]);

    const oneSided = bidPackageSplit(model, [
      { id: "A", system: CSI, codes: ["05"], allowSharedWith: ["B"] },
      { id: "B", system: CSI, codes: ["05"] },
    ]);
    expect(oneSided.deliberateSplits).toEqual([]);
    expect(oneSided.doubleAssigned.map((d) => d.elementId)).toEqual(["W-13"]);

    const restricted = bidPackageSplit(model, [
      { id: "A", system: CSI, codes: ["05"], splitRole: "furnish", allowSharedWith: ["B"] },
      { id: "B", system: CSI, codes: ["03"], splitRole: "install" },
      { id: "C", system: CSI, codes: ["05"], splitRole: "install" },
    ]);
    expect(restricted.deliberateSplits).toEqual([]);
    expect(restricted.doubleAssigned.map((d) => [d.elementId, d.packageIds])).toEqual([["W-13", ["A", "C"]]]);
  });

  it("allows mutually declared allowSharedWith overlaps when roles do not conflict", () => {
    const s = bidPackageSplit(model, [
      { id: "A", system: CSI, codes: ["05"], allowSharedWith: ["B"] },
      { id: "B", system: CSI, codes: ["05"], allowSharedWith: ["A"] },
    ]);
    expect(s.doubleAssigned).toEqual([]);
    expect(s.deliberateSplits.map((d) => [d.elementId, d.packageIds])).toEqual([["W-13", ["A", "B"]]]);
  });

  it("validates splitRole and allowSharedWith strictly", () => {
    expect(bidPackageProblems([
      { id: "A", splitRole: " furnish ", allowSharedWith: ["A", "NOPE"] },
      { id: "B", allowSharedWith: [""] },
    ])).toEqual([
      "package A: splitRole must be a non-empty string without spaces around it",
      "package A: allowSharedWith cannot name itself",
      "package B: allowSharedWith must be a list of package ids",
      "package A: allowSharedWith names unknown package NOPE",
    ]);
  });
});

describe("the live bid package block (#2284)", () => {
  const input = {
    packages: [
      { id: "BP-03", label: "Concrete", system: CSI, codes: ["03", "03 30"], exclude: ["W-12"] },
      { id: "BP-05", system: CSI, codes: ["05"], include: ["W-14"] },
    ],
    options: { system: CSI },
  };

  it("stores the packages as flat options and reads them back the same", () => {
    const options = bidPackagesSheetOptions(input);
    if ("refused" in options) throw new Error(options.refused);
    expect(options).toEqual({
      "package.1.id": "BP-03", "package.1.label": "Concrete", "package.1.system": CSI, "package.1.codes": "03;03 30", "package.1.exclude": "W-12",
      "package.2.id": "BP-05", "package.2.system": CSI, "package.2.codes": "05", "package.2.include": "W-14",
      system: CSI,
    });
    expect(bidPackagesInputFromOptions(options)).toEqual(input);
  });

  it("round trips a deliberate empty split without accepting missing or contradictory options", () => {
    const empty = { packages: [], options: { system: CSI } };
    const encoded = bidPackagesSheetOptions(empty);
    if ("refused" in encoded) throw new Error(encoded.refused);
    expect(bidPackagesInputFromOptions(encoded)).toEqual(empty);
    expect(bidPackagesInputFromOptions({ ...encoded, "package.1.id": "A" })).toHaveProperty("refused");
  });

  it("refuses options it can't read, in words", () => {
    expect(bidPackagesInputFromOptions({})).toEqual({ refused: expect.stringContaining("names its packages") });
    expect(bidPackagesInputFromOptions({ "package.2.id": "A" })).toEqual({ refused: expect.stringContaining("package.1 is missing") });
    expect(bidPackagesInputFromOptions({ "package.1.label": "A" })).toEqual({ refused: expect.stringContaining("package.1 has no id") });
    expect(bidPackagesInputFromOptions({ "package.1.id": "A", colour: "red" })).toEqual({ refused: expect.stringContaining("unknown option colour") });
    expect(bidPackagesInputFromOptions({ "package.1.id": "A", "package.1.codes": "03" })).toEqual({ refused: expect.stringContaining("codes need the code system") });
    expect(bidPackagesInputFromOptions({ "package.1.id": "A", "package.1.exclude": 3 })).toEqual({ refused: expect.stringContaining("must be text") });
    expect(bidPackagesSheetOptions({ packages: [{ id: "A", system: CSI, codes: ["03;04"] }], options: {} })).toEqual({ refused: expect.stringContaining("can't contain \";\"") });
    expect(bidPackagesSheetOptions({ packages: [{ id: "A", include: ["a,b"] }], options: {} })).toEqual({ refused: expect.stringContaining("can't contain \",\"") });
    const many = Array.from({ length: 80 }, (_, i) => `element-${i}`);
    expect(bidPackagesSheetOptions({ packages: [{ id: "A", include: many }], options: {} })).toEqual({ refused: expect.stringContaining("a block option holds 400") });
    expect(bidPackagesSheetOptions({ packages: Array.from({ length: 41 }, (_, i) => ({ id: `P${i}` })), options: {} })).toEqual({ refused: expect.stringContaining("at most 40 packages") });
  });

  it("is a kernel template that reads the whole model and prints the check, with no amounts", () => {
    expect(calcSheetTemplate("kernel.bid_packages")?.readsWholeModel).toBe(true);
    const spec = bidPackagesSheetSpec(model, input);
    const section = (title: string) => spec.sections?.find((s) => s.title.startsWith(title))?.rows ?? [];
    expect(section("Packages").map((r) => r[0])).toEqual(["BP-03 Concrete", "BP-05"]);
    expect(section("Packages")[0]?.[1]).toBe(`${CSI} 03…, 03 30…; less W-12`);
    // W-12 is taken out of concrete and nobody else takes it: one gap row per measure of its group.
    const gaps = section("Lines in no package");
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((r) => r[0]?.startsWith("03 30 00 — ") && r[2] === "W-12")).toBe(true);
    expect(spec.inputs[0]?.bind).toEqual({ from: "typed", value: gaps.length });
    const checks = Object.fromEntries(section("Coverage check").map((r) => [r[0], r[1]]));
    expect(checks["Elements in more than one package"]).toBe("None");
    expect(checks[`Not coded in ${CSI}`]).toMatch(/^3 elements in 1 group \(most: Doors 3\)$/);
    expect(JSON.stringify(spec)).not.toMatch(/USD|\$/);
    const twice = bidPackagesSheetSpec(model, { packages: [{ id: "A", system: CSI, codes: ["0"] }, { id: "B", include: ["W-11"] }], options: {} });
    expect(twice.sections?.find((s) => s.title === "Coverage check")?.rows[1]).toEqual(["Elements in more than one package", "W-11: A + B"]);
  });

  it("round trips splitRole and allowSharedWith options and prints deliberate splits separately from double assignments", () => {
    const splitInput = {
      packages: [
        { id: "BP-03-F", label: "Concrete Furnish", system: CSI, codes: ["03 30"], splitRole: "furnish", allowSharedWith: ["BP-03-I"] },
        { id: "BP-03-I", label: "Concrete Install", system: CSI, codes: ["03 30"], splitRole: "install", allowSharedWith: ["BP-03-F"] },
      ],
      options: { system: CSI },
    };
    const encoded = bidPackagesSheetOptions(splitInput);
    if ("refused" in encoded) throw new Error(encoded.refused);
    expect(bidPackagesInputFromOptions(encoded)).toEqual(splitInput);
    const spec = bidPackagesSheetSpec(model, splitInput);
    const checks = Object.fromEntries((spec.sections?.find((s) => s.title === "Coverage check")?.rows ?? []).map((r) => [r[0], r[1]]));
    expect(checks["Elements in more than one package"]).toBe("None");
    expect(checks["Deliberate scope splits"]).toBe("2 elements (listed below)");
    const splitSection = spec.sections?.find((s) => s.title === "Deliberate scope splits")?.rows ?? [];
    expect(splitSection.map((r) => [r[0], r[1]])).toEqual([["BP-03-F (furnish) + BP-03-I (install)", "W-11, W-12"]]);
    expect(JSON.stringify(spec)).not.toMatch(/USD|\$/);
  });
});
