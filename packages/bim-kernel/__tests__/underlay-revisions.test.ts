/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
import {
  DEFAULT_SETTINGS,
  UNDERLAYS_CAD_3D_FEATURE,
  UNDERLAYS_REVISION_METADATA_FEATURE,
  asElementId,
  asRevision,
  executeCommand,
  parseRevisionLabel,
  resolveLatestUnderlay,
  withUpgradePolicy,
  type Command,
  type DrawingUnderlay,
  type ModelState,
  type UnderlaySource,
} from "../src";

const ALL_FEATURES = (f: string) => f === UNDERLAYS_CAD_3D_FEATURE || f === UNDERLAYS_REVISION_METADATA_FEATURE;
const LEGACY_ONLY = (f: string) => f === UNDERLAYS_CAD_3D_FEATURE;

function run(model: ModelState, command: Command, policy: (f: string) => boolean = ALL_FEATURES): ModelState {
  const res = withUpgradePolicy(policy, () => executeCommand(model, command));
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

function emptyModel(): ModelState {
  const base: ModelState = {
    modelId: "underlay-revisions-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const r1 = run(base, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  return run(r1, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 });
}

function place(
  model: ModelState,
  underlayId: string,
  opts: {
    readonly levelId?: string;
    readonly name?: string;
    readonly format?: UnderlaySource["format"];
    readonly page?: number;
    readonly drawingKey?: string;
    readonly revision?: string;
    readonly revisionDate?: string;
    readonly supersedes?: string;
    readonly hidden?: boolean;
  } = {},
  policy: (f: string) => boolean = ALL_FEATURES,
): ModelState {
  const format = opts.format ?? "dwg";
  const levelId = opts.levelId ?? "L1";
  let next = run(
    model,
    {
      type: "place_underlay",
      underlayId,
      levelId,
      source: {
        format,
        provider: "local.cad",
        ref: `${underlayId}.${format}`,
        name: opts.name ?? `${underlayId}.${format}`,
        ...(format === "pdf" ? { page: opts.page ?? 1 } : {}),
        ...(opts.drawingKey !== undefined ? { drawingKey: opts.drawingKey } : {}),
        ...(opts.revision !== undefined ? { revision: opts.revision } : {}),
        ...(opts.revisionDate !== undefined ? { revisionDate: opts.revisionDate } : {}),
        ...(opts.supersedes !== undefined ? { supersedes: opts.supersedes } : {}),
      },
      placement: { kind: "level", levelId },
    },
    policy,
  );
  if (opts.hidden) {
    next = run(next, { type: "edit_underlay", underlayId, hidden: true }, policy);
  }
  return next;
}

describe("linked drawing revision metadata & latest-revision resolution", () => {
  it("preserves 100% backward compatibility for underlays without revision metadata", () => {
    const m = place(emptyModel(), "u-legacy", { name: "Legacy.dwg" }, LEGACY_ONLY);
    const u = m.elements["u-legacy"] as DrawingUnderlay;
    expect(u.source.drawingKey).toBeUndefined();
    expect(u.source.revision).toBeUndefined();
    expect(u.source.revisionDate).toBeUndefined();
    expect(u.source.supersedes).toBeUndefined();

    const latest = resolveLatestUnderlay(m, { drawing: "u-legacy" });
    expect(latest.status).toBe("found");
    expect(latest.orderedBy).toBe("single");
    expect(latest.latest?.id).toBe("u-legacy");
    expect(latest.latest?.revision).toBeNull();
  });

  it("gates revision metadata writes on underlays:revision_metadata", () => {
    expect(() =>
      place(emptyModel(), "u1", { drawingKey: "S-101", revision: "A" }, LEGACY_ONLY),
    ).toThrow(/revision metadata/i);

    const m = place(emptyModel(), "u1", {}, LEGACY_ONLY);
    expect(() =>
      run(m, { type: "edit_underlay", underlayId: "u1", revision: "A" }, LEGACY_ONLY),
    ).toThrow(/revision metadata/i);
  });

  it("stores, inherits drawingKey across supersedes, updates, and clears revision metadata", () => {
    let m = place(emptyModel(), "s101-a", {
      drawingKey: "S-101",
      revision: "A",
      revisionDate: "2026-03-01",
    });
    // Omitting drawingKey when superseding inherits the prior underlay's drawingKey.
    m = place(m, "s101-b", {
      revision: "B",
      revisionDate: "2026-03-15",
      supersedes: "s101-a",
    });
    const revB = m.elements["s101-b"] as DrawingUnderlay;
    expect(revB.source.drawingKey).toBe("S-101");
    expect(revB.source.revision).toBe("B");
    expect(revB.source.revisionDate).toBe("2026-03-15");
    expect(revB.source.supersedes).toBe("s101-a");

    // Edit and clear fields via null.
    m = run(m, {
      type: "edit_underlay",
      underlayId: "s101-b",
      revision: "Rev B2",
      revisionDate: null,
    });
    const edited = m.elements["s101-b"] as DrawingUnderlay;
    expect(edited.source.revision).toBe("Rev B2");
    expect(edited.source.revisionDate).toBeUndefined();
    expect(edited.source.supersedes).toBe("s101-a");
  });

  it("refuses self-superseding, missing prior underlay, cycles, conflicting drawingKeys, and invalid dates", () => {
    const m0 = emptyModel();
    expect(() => place(m0, "u1", { supersedes: "u1" })).toThrow(/cannot supersede itself/i);
    expect(() => place(m0, "u1", { supersedes: "does-not-exist" })).toThrow(/was not found/i);
    expect(() => place(m0, "u1", { revisionDate: "2026-02-30" })).toThrow(/ISO calendar date/i);
    expect(() => place(m0, "u1", { revisionDate: "03/15/2026" })).toThrow(/ISO calendar date/i);

    let m = place(m0, "u1", { drawingKey: "S-101", revision: "A" });
    expect(() => place(m, "u2", { drawingKey: "S-102", revision: "B", supersedes: "u1" })).toThrow(/different drawingKey/i);

    m = place(m, "u2", { drawingKey: "S-101", revision: "B", supersedes: "u1" });
    m = place(m, "u3", { drawingKey: "S-101", revision: "C", supersedes: "u2" });

    // Direct 2-node and 3-node cycles on edit_underlay are refused cleanly.
    expect(() => run(m, { type: "edit_underlay", underlayId: "u1", supersedes: "u1" })).toThrow(/cannot supersede itself/i);
    expect(() => run(m, { type: "edit_underlay", underlayId: "u1", supersedes: "u2" })).toThrow(/cycle/i);
    expect(() => run(m, { type: "edit_underlay", underlayId: "u1", supersedes: "u3" })).toThrow(/cycle/i);

    // Changing drawingKey on an underlay superseded by a newer one with a different key is refused.
    expect(() => run(m, { type: "edit_underlay", underlayId: "u1", drawingKey: "S-999" })).toThrow(/conflicts/i);
  });

  it("resolves linear supersedes chains (Rev A -> Rev B -> Rev C) by key or any member id", () => {
    let m = place(emptyModel(), "s101-a", { drawingKey: "S-101", revision: "A" });
    m = place(m, "s101-b", { drawingKey: "S-101", revision: "B", supersedes: "s101-a" });
    m = place(m, "s101-c", { drawingKey: "S-101", revision: "C", supersedes: "s101-b" });

    const byKey = resolveLatestUnderlay(m, { drawing: " s-101 " });
    expect(byKey.status).toBe("found");
    expect(byKey.orderedBy).toBe("supersedes");
    expect(byKey.latest?.id).toBe("s101-c");
    expect(byKey.history.map((r) => r.id)).toEqual(["s101-a", "s101-b", "s101-c"]);
    expect(byKey.candidates.map((r) => r.id)).toEqual(["s101-c"]);

    // Querying from the earliest underlay id also finds the chain's latest revision.
    const byOldId = resolveLatestUnderlay(m, { drawing: "s101-a" });
    expect(byOldId.status).toBe("found");
    expect(byOldId.latest?.id).toBe("s101-c");
  });

  it("resolves supersedes chains without drawingKey when queried by member id", () => {
    let m = place(emptyModel(), "u-a", { revision: "Issued for Review" });
    m = place(m, "u-b", { revision: "Bulletin 1", supersedes: "u-a" });
    m = place(m, "u-c", { revision: "Addendum A", supersedes: "u-b" });

    const res = resolveLatestUnderlay(m, { drawing: "u-a" });
    expect(res.status).toBe("found");
    expect(res.orderedBy).toBe("supersedes");
    expect(res.latest?.id).toBe("u-c");
    expect(res.history.map((r) => r.id)).toEqual(["u-a", "u-b", "u-c"]);
  });

  it("resolves numeric (1 < 2 < 10), alphabetic (A < B < AA), and Rev-prefixed labels deterministically", () => {
    let mNum = place(emptyModel(), "n-10", { drawingKey: "M-101", revision: "10" });
    mNum = place(mNum, "n-2", { drawingKey: "M-101", revision: "2" });
    mNum = place(mNum, "n-1", { drawingKey: "M-101", revision: "1" });
    const resNum = resolveLatestUnderlay(mNum, { drawing: "M-101" });
    expect(resNum.status).toBe("found");
    expect(resNum.orderedBy).toBe("revision_label");
    expect(resNum.latest?.id).toBe("n-10");
    expect(resNum.history.map((r) => r.revision)).toEqual(["1", "2", "10"]);

    let mAlpha = place(emptyModel(), "a-aa", { drawingKey: "E-101", revision: "AA" });
    mAlpha = place(mAlpha, "a-b", { drawingKey: "E-101", revision: "B" });
    mAlpha = place(mAlpha, "a-a", { drawingKey: "E-101", revision: "A" });
    const resAlpha = resolveLatestUnderlay(mAlpha, { drawing: "E-101" });
    expect(resAlpha.status).toBe("found");
    expect(resAlpha.orderedBy).toBe("revision_label");
    expect(resAlpha.latest?.id).toBe("a-aa");
    expect(resAlpha.history.map((r) => r.revision)).toEqual(["A", "B", "AA"]);

    let mRev = place(emptyModel(), "r-2", { drawingKey: "P-101", revision: "Rev 2" });
    mRev = place(mRev, "r-10", { drawingKey: "P-101", revision: "Rev 10" });
    mRev = place(mRev, "r-1", { drawingKey: "P-101", revision: "Rev 1" });
    const resRev = resolveLatestUnderlay(mRev, { drawing: "P-101" });
    expect(resRev.status).toBe("found");
    expect(resRev.latest?.id).toBe("r-10");

    expect(parseRevisionLabel("Bulletin A")).toBeNull();
    expect(parseRevisionLabel("Addendum 1")).toBeNull();
    expect(parseRevisionLabel("IFC")).toBeNull();
  });

  it("orders by ISO revisionDate and breaks same-day ties with comparable revision labels", () => {
    let m = place(emptyModel(), "d1", { drawingKey: "C-101", revision: "Bulletin A", revisionDate: "2026-02-01" });
    m = place(m, "d2", { drawingKey: "C-101", revision: "Addendum 1", revisionDate: "2026-03-15" });
    const res = resolveLatestUnderlay(m, { drawing: "C-101" });
    expect(res.status).toBe("found");
    expect(res.orderedBy).toBe("revision_date");
    expect(res.latest?.id).toBe("d2");

    let mTie = place(emptyModel(), "t1", { drawingKey: "C-102", revision: "Rev 1", revisionDate: "2026-03-15" });
    mTie = place(mTie, "t2", { drawingKey: "C-102", revision: "Rev 2", revisionDate: "2026-03-15" });
    const resTie = resolveLatestUnderlay(mTie, { drawing: "C-102" });
    expect(resTie.status).toBe("found");
    expect(resTie.orderedBy).toBe("revision_date_and_label");
    expect(resTie.latest?.id).toBe("t2");
  });

  it("filters separately by format (dwg vs pdf), level, and includeHidden, and reports ambiguity across competing formats", () => {
    let m = place(emptyModel(), "p-dwg-a", { drawingKey: "S-201", format: "dwg", revision: "A" });
    m = place(m, "p-dwg-b", { drawingKey: "S-201", format: "dwg", revision: "B", supersedes: "p-dwg-a", hidden: true });
    m = place(m, "p-pdf-a", { drawingKey: "S-201", format: "pdf", revision: "A" });
    m = place(m, "p-pdf-b", { drawingKey: "S-201", format: "pdf", revision: "B", supersedes: "p-pdf-a", hidden: true });

    const dwg = resolveLatestUnderlay(m, { drawing: "S-201", format: "dwg" });
    expect(dwg.status).toBe("found");
    expect(dwg.latest?.id).toBe("p-dwg-b");

    const pdf = resolveLatestUnderlay(m, { drawing: "S-201", format: "pdf" });
    expect(pdf.status).toBe("found");
    expect(pdf.latest?.id).toBe("p-pdf-b");

    const visibleOnlyDwg = resolveLatestUnderlay(m, { drawing: "S-201", format: "dwg", includeHidden: false });
    expect(visibleOnlyDwg.status).toBe("found");
    expect(visibleOnlyDwg.latest?.id).toBe("p-dwg-a");

    // Without format filter, both DWG Rev B and PDF Rev B are competing heads.
    const both = resolveLatestUnderlay(m, { drawing: "S-201" });
    expect(both.status).toBe("ambiguous");
    expect(both.latest).toBeNull();
    expect(both.candidates.map((c) => c.id)).toEqual(["p-dwg-b", "p-pdf-b"]);
    expect(both.reason).toMatch(/format/i);

    // Level filtering narrows cleanly.
    const l2 = resolveLatestUnderlay(m, { drawing: "S-201", format: "dwg", levelId: asElementId("L2") });
    expect(l2.status).toBe("not_found");
  });

  it("fails closed on forked supersedes heads, incomparable labels, date/label conflicts, cycles in state, and unknown drawings", () => {
    // 1. Forked supersedes heads -> ambiguous even if one branch has a later date/label.
    let mFork = place(emptyModel(), "f-a", { drawingKey: "F-101", revision: "A", revisionDate: "2026-01-01" });
    mFork = place(mFork, "f-b1", { drawingKey: "F-101", revision: "B", revisionDate: "2026-02-01", supersedes: "f-a" });
    mFork = place(mFork, "f-b2", { drawingKey: "F-101", revision: "C", revisionDate: "2026-03-01", supersedes: "f-a" });
    const fork = resolveLatestUnderlay(mFork, { drawing: "F-101" });
    expect(fork.status).toBe("ambiguous");
    expect(fork.latest).toBeNull();
    expect(fork.candidates.map((c) => c.id)).toEqual(["f-b1", "f-b2"]);

    // 2. Incomparable labels without supersedes or revisionDate -> ambiguous.
    let mIncomp = place(emptyModel(), "i-1", { drawingKey: "I-101", revision: "Bulletin A" });
    mIncomp = place(mIncomp, "i-2", { drawingKey: "I-101", revision: "Addendum 1" });
    const incomp = resolveLatestUnderlay(mIncomp, { drawing: "I-101" });
    expect(incomp.status).toBe("ambiguous");
    expect(incomp.latest).toBeNull();
    expect(incomp.candidates.map((c) => c.id)).toEqual(["i-1", "i-2"]);

    // 3. Mixed families (letter vs number) -> ambiguous.
    let mMixed = place(emptyModel(), "x-a", { drawingKey: "X-101", revision: "A" });
    mMixed = place(mMixed, "x-1", { drawingKey: "X-101", revision: "1" });
    expect(resolveLatestUnderlay(mMixed, { drawing: "X-101" }).status).toBe("ambiguous");

    // 4. Contradicting revisionDate and revision label -> ambiguous.
    let mConflict = place(emptyModel(), "c-1", { drawingKey: "K-101", revision: "Rev 1", revisionDate: "2026-04-01" });
    mConflict = place(mConflict, "c-2", { drawingKey: "K-101", revision: "Rev 2", revisionDate: "2026-03-01" });
    const conflict = resolveLatestUnderlay(mConflict, { drawing: "K-101" });
    expect(conflict.status).toBe("ambiguous");
    expect(conflict.reason).toMatch(/conflicting/i);

    // 5. Corrupt loaded state with a cycle -> ambiguous naming the cycle.
    const mBase = place(place(emptyModel(), "cy-a", { drawingKey: "CY-1" }), "cy-b", { drawingKey: "CY-1", supersedes: "cy-a" });
    const cyA = mBase.elements["cy-a"] as DrawingUnderlay;
    const cyclicModel: ModelState = {
      ...mBase,
      elements: {
        ...mBase.elements,
        "cy-a": { ...cyA, source: { ...cyA.source, supersedes: asElementId("cy-b") } },
      },
    };
    const cyRes = resolveLatestUnderlay(cyclicModel, { drawing: "CY-1" });
    expect(cyRes.status).toBe("ambiguous");
    expect(cyRes.latest).toBeNull();
    expect(cyRes.reason).toMatch(/cycle/i);

    // 6. Unknown drawing -> not_found.
    const missing = resolveLatestUnderlay(emptyModel(), { drawing: "Z-999" });
    expect(missing.status).toBe("not_found");
    expect(missing.latest).toBeNull();
    expect(missing.history).toEqual([]);
    expect(missing.candidates).toEqual([]);
  });

  it("handles a deleted prior underlay gracefully while resolving surviving successors", () => {
    let m = place(emptyModel(), "del-a", { drawingKey: "D-101", revision: "A" });
    m = place(m, "del-b", { drawingKey: "D-101", revision: "B", supersedes: "del-a" });
    m = place(m, "del-c", { drawingKey: "D-101", revision: "C", supersedes: "del-b" });
    m = run(m, { type: "delete_underlays", underlayIds: ["del-a"] });

    const res = resolveLatestUnderlay(m, { drawing: "D-101" });
    expect(res.status).toBe("found");
    expect(res.orderedBy).toBe("supersedes");
    expect(res.latest?.id).toBe("del-c");
    expect(res.history.map((r) => r.id)).toEqual(["del-b", "del-c"]);
  });
});
