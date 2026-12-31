/**
 * @jest-environment node
 *
 * Bid package award & change-order tracking (#2284, step 3):
 * - Computes per-package award baseline quantities (frozen gate, explicit
 *   snapshot, or live model split), approved change-order deltas, revised
 *   contract quantities (`baseline + approved COs`), pending (proposed) deltas,
 *   and rejected/void change orders tracked strictly separately.
 * - Supports gate-backed change orders (`fromGate` -> `toGate`) reusing
 *   `compareGateRecords` (including tamper/digest checks) and explicit delta
 *   lines with SI/imperial unit conversion.
 * - Detects live-model scope drift (`unaccountedModelDelta`) and indicates
 *   whether a pending CO covers each drift line.
 * - Supports opt-in private in-memory pricing (rate book via `CostSourceDef`
 *   with visibility enforcement AND/OR private lump-sum contract amounts),
 *   reporting unpriced lines honestly instead of fabricating $0, and never
 *   storing money in the model.
 * - Fail-closed validation: duplicate CO ids/numbers, invalid calendar dates
 *   (e.g. `2026-02-30`), unknown statuses, non-finite deltas, unknown keys
 *   (including price/amount fields on award/CO records), and unauthorized
 *   readers.
 */
import {
  asElementId,
  asRevision,
  bidPackageLedger,
  bidPackageLedgerProblems,
  isCalendarIsoDate,
  type BidPackageAwardInput,
  type BidPackageDef,
  type CostRate,
  type CostSourceDef,
  type ModelState,
} from "../src";
import { freezeGate, GATE_KIND, type GateElement } from "../src/lifecycle";
import { commit, levelRecord, modelOf, wallRecord } from "./q7-fixtures";

const CSI = "firm:csi_2018";
const ALT_SCHEME = "firm:uniformat_ii";
const READER = "org-estimator";
const usd = (minor: number) => ({ minor, currency: "USD" });
const provenance = { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" };
const rate = (system: string, code: string, measure: string, per: string, minor: number, extra: Partial<CostRate> = {}): CostRate => ({
  classification: { system, code },
  measure,
  per,
  unitRate: usd(minor),
  provenance,
  ...extra,
});
const book = (id: string, rates: readonly CostRate[], visibility: CostSourceDef["visibility"] = { kind: "party_only" }): CostSourceDef => ({
  id,
  party: { kind: "gc", id: READER, label: "GC Contract Book" },
  basis: "contract",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility,
  rates: () => rates,
});

/** 10 m wall along X at `y` with a classification code. */
const wall = (id: string, y: number, lengthMm: number, system: string, code: string) =>
  wallRecord(id, { x: 0, y }, { x: lengthMm, y }, { classification: [{ system, code }] });

function attachGate(model: ModelState, gateId: string, stageId: string, label: string, frozenAt: string): ModelState {
  const outcome = freezeGate(model, {
    stageId,
    label,
    frozenBy: { provider: "local", kind: "user", subject: "u-lead", displayName: "Project Lead" },
    frozenAt,
  });
  if (!outcome.ok) throw new Error(outcome.message);
  const el: GateElement = {
    id: asElementId(gateId),
    kind: GATE_KIND,
    version: 1,
    authoredRev: {},
    gate: outcome.body,
    digest: outcome.digest,
  };
  return {
    ...model,
    revision: asRevision(model.revision + 1),
    elements: { ...model.elements, [gateId]: el },
  };
}

const BP_CONCRETE: BidPackageDef = { id: "BP-03", label: "Concrete", system: CSI, codes: ["03"] };
const BP_STEEL: BidPackageDef = { id: "BP-05", label: "Structural Steel", system: CSI, codes: ["05"] };

describe("bid package award & change-order ledger (#2284, step 3)", () => {
  it("tracks award baseline + approved/proposed/rejected/void COs with strict status isolation and unit conversion", () => {
    // Live model has 20 m of 03 30 00 (two 10 m walls) + 10 m of 05 12 00.
    const model = modelOf([
      levelRecord(),
      wall("c1", 0, 10_000, CSI, "03 30 00"),
      wall("c2", 3000, 10_000, CSI, "03 30 00"),
      wall("s1", 6000, 10_000, CSI, "05 12 00"),
    ]);

    const award: BidPackageAwardInput = {
      package: BP_CONCRETE,
      status: "awarded",
      awardedTo: "Apex Concrete LLC",
      awardDate: "2026-11-01",
      baselineLines: [{ code: "03 30 00", measure: "qto.length", quantity: 15, unit: "m" }],
      changeOrders: [
        {
          id: "co-1",
          number: "CO-001",
          title: "Add 5 m foundation wall",
          status: "approved",
          date: "2026-11-18",
          reason: "Added equipment curb wall.",
          lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 5, unit: "m" }],
          elementIds: ["c2", "missing-el"],
        },
        {
          id: "co-2",
          number: "CO-002",
          title: "Deduct 10 ft perimeter curb (pending)",
          status: "proposed",
          date: "2026-12-01",
          reason: "Value engineering option under review.",
          lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: -10, unit: "ft" }],
        },
        {
          id: "co-3",
          number: "CO-003",
          title: "Rejected extra retaining wall",
          status: "rejected",
          date: "2026-12-02",
          reason: "Owner rejected optional terrace wall.",
          lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 50, unit: "m" }],
        },
        {
          id: "co-4",
          number: "CO-004",
          title: "Void duplicate request",
          status: "void",
          date: "2026-12-03",
          reason: "Duplicate of CO-001.",
          lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 5, unit: "m" }],
        },
      ],
    };

    const ledger = bidPackageLedger(model, [award]);
    expect(ledger.summary).toEqual({
      packageCount: 1,
      awardedCount: 1,
      biddingCount: 0,
      closedCount: 0,
      approvedChangeOrderCount: 1,
      pendingChangeOrderCount: 1,
      rejectedChangeOrderCount: 1,
      voidChangeOrderCount: 1,
      packagesWithScopeDrift: ["BP-03"], // Live walls also report area/volume lines not in baselineLines; length itself matches 20 m!
    });

    const entry = ledger.packages[0]!;
    expect(entry.status).toBe("awarded");
    expect(entry.awardedTo).toBe("Apex Concrete LLC");
    expect(entry.awardDate).toBe("2026-11-01");
    expect(entry.baselineSource).toBe("explicit_lines");
    expect(entry.approvedChangeOrders.map((c) => c.number)).toEqual(["CO-001"]);
    expect(entry.pendingChangeOrders.map((c) => c.number)).toEqual(["CO-002"]);
    expect(entry.rejectedChangeOrders.map((c) => c.number)).toEqual(["CO-003"]);
    expect(entry.voidChangeOrders.map((c) => c.number)).toEqual(["CO-004"]);

    // Revised contract length = 15 + 5 = 20 m (proposed -10 ft, rejected +50 m, void +5 m are NEVER merged!).
    const revLength = entry.revisedLines.find((l) => l.measure === "qto.length");
    expect(revLength?.quantity).toBeCloseTo(20, 6);
    const pendingLength = entry.pendingDeltaLines.find((l) => l.measure === "qto.length");
    expect(pendingLength?.quantity).toBeCloseTo(-10, 6);
    expect(pendingLength?.unit).toBe("ft");

    // Length has 0 drift against live model (20 m live vs 20 m revised).
    expect(entry.unaccountedModelDelta.find((d) => d.measure === "qto.length")).toBeUndefined();

    // Missing element reference is reported honestly.
    expect(entry.approvedChangeOrders[0]?.references).toEqual({
      questionIds: [],
      determinationIds: [],
      elementIds: ["c2", "missing-el"],
      missingIds: ["missing-el"],
    });
  });

  it("reuses frozen gates for baseline and gate-backed change orders, and detects unapproved live-model scope drift", () => {
    // Gate 1 (Bid Lock / SD): 10 m concrete wall + 10 m steel wall.
    let m = modelOf([
      levelRecord(),
      wall("c1", 0, 10_000, CSI, "03 30 00"),
      wall("s1", 6000, 10_000, CSI, "05 12 00"),
    ]);
    m = attachGate(m, "gate-award", "bid", "Award Baseline", "2026-11-01T00:00:00Z");

    // Gate 2 (CO-001 approved): add second 6 m concrete wall (c2) AND add 4 m steel wall (s2, different package!).
    m = {
      ...m,
      revision: asRevision(m.revision + 1),
      elements: {
        ...m.elements,
        c2: wall("c2", 3000, 6_000, CSI, "03 30 00"),
        s2: wall("s2", 9000, 4_000, CSI, "05 12 00"),
      },
    };
    m = attachGate(m, "gate-co1", "construction", "After CO-001", "2026-11-20T00:00:00Z");

    // Live model grows further by 4 m concrete wall (c3) — NOT yet covered by an approved CO!
    const live: ModelState = {
      ...m,
      revision: asRevision(m.revision + 1),
      elements: {
        ...m.elements,
        c3: wall("c3", 12_000, 4_000, CSI, "03 30 00"),
      },
    };

    const ledger = bidPackageLedger(live, [
      {
        package: BP_CONCRETE,
        status: "awarded",
        awardedTo: "Apex Concrete",
        awardDate: "2026-11-01",
        baselineGateId: "gate-award",
        changeOrders: [
          {
            id: "co-gate-1",
            number: "CO-001",
            title: "Approved structural bay extension",
            status: "approved",
            date: "2026-11-20",
            reason: "Issued per CD gate.",
            fromGate: "gate-award",
            toGate: "gate-co1",
          },
          {
            id: "co-pending-2",
            number: "CO-002",
            title: "Proposed 4 m annex wall",
            status: "proposed",
            date: "2026-12-05",
            reason: "Pending owner approval for annex wall.",
            lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 4, unit: "m" }],
          },
        ],
      },
    ]);

    const entry = ledger.packages[0]!;
    expect(entry.baselineSource).toBe("gate");
    expect(entry.baselineGate?.id).toBe("gate-award");
    // Only CSI 03 lines are pulled from the frozen gates (steel 05 is excluded!).
    expect(entry.baselineLines.every((l) => l.code?.startsWith("03"))).toBe(true);
    expect(entry.approvedChangeOrders[0]?.source).toBe("gate_comparison");
    expect(entry.approvedChangeOrders[0]?.lines.every((l) => l.code?.startsWith("03"))).toBe(true);

    // Baseline length = 10 m, Approved CO-001 = +6 m -> Revised = 16 m.
    expect(entry.baselineLines.find((l) => l.measure === "qto.length")?.quantity).toBeCloseTo(10, 6);
    expect(entry.approvedDeltaLines.find((l) => l.measure === "qto.length")?.quantity).toBeCloseTo(6, 6);
    expect(entry.revisedLines.find((l) => l.measure === "qto.length")?.quantity).toBeCloseTo(16, 6);

    // Live model length = 20 m -> +4 m unaccounted drift, and CO-002 (pending) covers length drift!
    expect(entry.hasScopeDrift).toBe(true);
    const lengthDrift = entry.unaccountedModelDelta.find((d) => d.measure === "qto.length");
    expect(lengthDrift).toMatchObject({
      code: "03 30 00",
      revisedQuantity: 16,
      liveQuantity: 20,
      deltaQuantity: 4,
      coveredByPending: true,
    });
    // Volume drift on c3 is NOT covered by CO-002 (which only listed length), so coveredByPending is false.
    const volumeDrift = entry.unaccountedModelDelta.find((d) => d.measure === "qto.volume");
    expect(volumeDrift).toBeDefined();
    expect(volumeDrift?.coveredByPending).toBe(false);

    // Tampering with a frozen gate's totals after freeze MUST be refused!
    const gateEl = live.elements["gate-co1"] as GateElement;
    const tampered: ModelState = {
      ...live,
      elements: {
        ...live.elements,
        "gate-co1": {
          ...gateEl,
          gate: { ...gateEl.gate, label: "Tampered label" },
        },
      },
    };
    expect(() =>
      bidPackageLedger(tampered, [
        {
          package: BP_CONCRETE,
          status: "awarded",
          awardedTo: "Apex Concrete",
          awardDate: "2026-11-01",
          baselineGateId: "gate-award",
          changeOrders: [
            {
              id: "co-gate-1",
              number: "CO-001",
              title: "Tampered",
              status: "approved",
              date: "2026-11-20",
              reason: "Test tamper refusal",
              fromGate: "gate-award",
              toGate: "gate-co1",
            },
          ],
        },
      ]),
    ).toThrow(/no longer matches the digest/i);
  });

  it("evaluates private in-memory rate-book and contract lump-sum pricing honestly, enforces visibility, and never writes money to the model", () => {
    // Concrete (rated) + Steel (unrated in this book) to prove unpriced lines are reported honestly instead of $0.
    let m = modelOf([
      levelRecord(),
      wall("c1", 0, 10_000, CSI, "03 30 00"),
      wall("s1", 6000, 10_000, CSI, "05 12 00"),
    ]);
    m = attachGate(m, "gate-0", "bid", "Bid Lock", "2026-11-01T00:00:00Z");
    // Live model grows by +2 m concrete (unaccounted drift).
    const live: ModelState = {
      ...m,
      revision: asRevision(m.revision + 1),
      elements: { ...m.elements, c2: wall("c2", 3000, 2_000, CSI, "03 30 00") },
    };
    const beforeSnapshot = JSON.stringify(live);

    const privateBook = book("contract-rates", [
      rate(CSI, "03 30 00", "qto.length", "m", 20_000), // $200 / m
    ]);

    const awards: BidPackageAwardInput[] = [
      {
        package: BP_CONCRETE,
        status: "awarded",
        awardedTo: "Apex Concrete",
        awardDate: "2026-11-01",
        baselineGateId: "gate-0",
        changeOrders: [
          {
            id: "co-c1",
            number: "CO-001",
            title: "Add 5 m wall",
            status: "approved",
            date: "2026-11-15",
            reason: "Field revision",
            lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 5, unit: "m" }],
          },
          {
            id: "co-c2",
            number: "CO-002",
            title: "Pending 3 m wall",
            status: "proposed",
            date: "2026-12-01",
            reason: "Under review",
            lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 3, unit: "m" }],
          },
          {
            id: "co-c3",
            number: "CO-003",
            title: "Rejected 100 m wall",
            status: "rejected",
            date: "2026-12-02",
            reason: "Not approved",
            lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 100, unit: "m" }],
          },
        ],
      },
      {
        package: BP_STEEL,
        status: "awarded",
        awardedTo: "Metro Steel",
        awardDate: "2026-11-05",
        baselineGateId: "gate-0",
      },
    ];

    const ledger = bidPackageLedger(live, awards, {
      pricing: {
        sourceId: privateBook.id,
        reader: READER,
        extra: [privateBook],
        awardAmountsMinor: { "BP-03": 210_000 }, // $2,100 lump sum for BP-03; BP-05 intentionally omitted!
        changeOrderAmountsMinor: { "co-c1": 105_000, "co-c2": 65_000 },
      },
    });

    // Model is strictly untouched — zero prices persisted.
    expect(JSON.stringify(live)).toBe(beforeSnapshot);
    expect(JSON.stringify(live)).not.toContain("210000");
    expect(JSON.stringify(live)).not.toContain("contract-rates");

    const concrete = ledger.packages[0]!;
    // Rate-book pricing on concrete:
    // Baseline: 10 m * $200 = $2,000 (200_000 minor)
    // Approved CO-001: 5 m * $200 = $1,000 (100_000 minor)
    // Revised contract: 15 m * $200 = $3,000 (300_000 minor)
    // Pending CO-002: 3 m * $200 = $600 (60_000 minor)
    // Rejected CO-003 is NOT in approved or pending totals!
    // Unaccounted drift: live is 12 m vs revised 15 m => -3 m * $200 = -$600 (-60_000 minor)
    expect(concrete.pricing?.baseline?.total).toEqual(usd(200_000));
    expect(concrete.pricing?.baseline?.unpricedLineCount).toBe(0);
    expect(concrete.pricing?.approvedChangeOrders?.total).toEqual(usd(100_000));
    expect(concrete.pricing?.revisedContract?.total).toEqual(usd(300_000));
    expect(concrete.pricing?.pendingChangeOrders?.total).toEqual(usd(60_000));
    expect(concrete.pricing?.unaccountedModelDrift?.total).toEqual(usd(-60_000));
    // Lump-sum contract pricing on concrete:
    expect(concrete.pricing?.contract).toEqual({
      currency: "USD",
      awardAmount: usd(210_000),
      approvedChangeOrdersAmount: usd(105_000),
      revisedContractAmount: usd(315_000),
      pendingExposureAmount: usd(65_000),
      unpricedApprovedChangeOrderIds: [],
      unpricedPendingChangeOrderIds: [],
    });

    // Steel has NO rate in privateBook AND NO lump-sum awardAmount -> reported honestly as null + unpriced, NEVER $0!
    const steel = ledger.packages[1]!;
    expect(steel.pricing?.baseline?.total).toBeNull();
    expect(steel.pricing?.baseline?.coverage.status).toBe("unpriced");
    expect(steel.pricing?.baseline?.unpricedLines.map((u) => u.label)).toEqual(["05 12 00"]);
    expect(steel.pricing?.contract?.awardAmount).toBeNull();
    expect(steel.pricing?.contract?.revisedContractAmount).toBeNull();

    // Ledger-level rollup refuses to fake a combined total when BP-05 is unpriced!
    expect(ledger.pricing?.unpricedPackageIds).toEqual(["BP-05"]);
    expect(ledger.pricing?.baselineTotal).toBeNull();
    expect(ledger.pricing?.contractAwardTotal).toBeNull();

    // Unauthorized reader is refused without leaking whether the rate book exists.
    expect(() =>
      bidPackageLedger(live, awards, {
        pricing: { sourceId: privateBook.id, reader: "other-contractor", sources: [privateBook] },
      }),
    ).toThrow(/no price list .* you can read/i);
  });

  it("works cleanly on a second independent classification scheme and supports demolition work lines", () => {
    let m = modelOf([
      levelRecord(),
      wall("u1", 0, 10_000, ALT_SCHEME, "B2010"),
      wall("u2", 3000, 8_000, ALT_SCHEME, "B2010"),
    ]);
    m = commit(m, { type: "set_element_phases", ids: ["u2"], phaseCreated: "phase-existing" });
    m = commit(m, { type: "demolish_elements", ids: ["u2"], phaseId: "phase-new" });

    const ledger = bidPackageLedger(
      m,
      [
        {
          package: { id: "UF-ENV", label: "Exterior Enclosure", system: ALT_SCHEME, codes: ["B20"] },
          status: "bidding",
          changeOrders: [
            {
              id: "add-demo",
              number: "ADD-01",
              title: "Additional selective demolition",
              status: "approved",
              date: "2026-12-01",
              reason: "Addendum 1 demo scope",
              lines: [{ code: "B2010", measure: "qto.length", deltaQuantity: 2, unit: "m", work: "demolition" }],
            },
          ],
        },
      ],
      {
        pricing: {
          sourceId: "uf-book",
          reader: READER,
          sources: [
            book("uf-book", [
              rate(ALT_SCHEME, "B2010", "qto.length", "m", 30_000),
              rate(ALT_SCHEME, "B2010", "qto.length", "m", 8_000, { work: "demolition" }),
            ]),
          ],
        },
      },
    );

    const entry = ledger.packages[0]!;
    expect(entry.status).toBe("bidding");
    expect(entry.awardedTo).toBeNull();
    expect(entry.baselineSource).toBe("live_model");
    // Baseline: 10 m new ($3,000) + 8 m demo ($640) = $3,640
    expect(entry.pricing?.baseline?.total).toEqual(usd(364_000));
    // Approved addendum: +2 m demo ($160)
    expect(entry.pricing?.approvedChangeOrders?.total).toEqual(usd(16_000));
    expect(entry.pricing?.revisedContract?.total).toEqual(usd(380_000));
  });

  it("validates fail-closed: calendar dates, duplicates, statuses, non-finite deltas, and forbids money keys on award/CO records", () => {
    expect(isCalendarIsoDate("2024-02-29")).toBe(true);
    expect(isCalendarIsoDate("2025-02-29")).toBe(false);
    expect(isCalendarIsoDate("2026-02-30")).toBe(false);
    expect(isCalendarIsoDate("2026-13-01")).toBe(false);
    expect(isCalendarIsoDate("2026-1-5")).toBe(false);

    // Unknown option key
    expect(bidPackageLedgerProblems([], { bogusOption: true })).toContain(
      "unknown option bogusOption (known: system, phaseId, pricing)",
    );

    // Money/price fields on award or change order are strictly rejected!
    const moneyProblems = bidPackageLedgerProblems([
      {
        package: BP_CONCRETE,
        status: "awarded",
        awardedTo: "Apex",
        awardDate: "2026-02-30", // invalid calendar date!
        awardAmount: 100000, // forbidden money key!
        changeOrders: [
          {
            id: "co-1",
            number: "CO-001",
            title: "First",
            status: "approved",
            date: "2026-11-10",
            reason: "Reason",
            cost: 5000, // forbidden money key!
            lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: Number.NaN, unit: "m" }],
          },
          {
            id: "co-1", // duplicate id!
            number: "co-001", // duplicate number (case-insensitive)!
            title: "Dup",
            status: "bogus" as never, // invalid status!
            date: "2025-02-29", // invalid leap day!
            reason: "Dup",
            lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 1, unit: "bananas" }],
          },
        ],
      },
    ]);
    expect(moneyProblems.some((p) => p.includes("unknown key awardAmount"))).toBe(true);
    expect(moneyProblems.some((p) => p.includes("awardDate must be a valid ISO calendar date"))).toBe(true);
    expect(moneyProblems.some((p) => p.includes("unknown key cost"))).toBe(true);
    expect(moneyProblems.some((p) => p.includes("deltaQuantity must be a finite number"))).toBe(true);
    expect(moneyProblems.some((p) => p.includes('duplicate change order id "co-1"'))).toBe(true);
    expect(moneyProblems.some((p) => p.includes('duplicate change order number "co-001"'))).toBe(true);
    expect(moneyProblems.some((p) => p.includes('status must be "proposed", "approved", "rejected", or "void"'))).toBe(true);
    expect(moneyProblems.some((p) => p.includes("date must be a valid ISO calendar date"))).toBe(true);
    expect(moneyProblems.some((p) => p.includes("unit must be a recognized unit code"))).toBe(true);

    // Duplicate package id + unknown pricing keys
    const dupPkg = bidPackageLedgerProblems(
      [
        { package: BP_CONCRETE, status: "bidding" },
        { package: BP_CONCRETE, status: "bidding" },
      ],
      { pricing: { sourceId: "x", reader: "y", badPricingKey: 1 } },
    );
    expect(dupPkg.some((p) => p.includes("duplicate package id BP-03"))).toBe(true);
    expect(dupPkg.some((p) => p.includes("unknown key badPricingKey"))).toBe(true);
  });
});
