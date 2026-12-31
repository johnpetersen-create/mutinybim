/**
 * @jest-environment node
 *
 * #2268 Later Step 1 in the script kit: `civil.yieldMassing` turns a parcel's
 * site yield study into reviewable block massing edits (levels, floor slabs,
 * roof slab, group) verified directly via `civil.massingFit` and comparable
 * via `civil.compareMassing`, refusing blocked or incomplete studies with zero
 * elements staged.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, gatedRecordFeatures, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, civil, defineScript, runScript, searchReference, sliceModel, units, type CivilYieldMassing, type CivilYieldStudySpec } from "../src";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [xy(x0, y0), xy(x1, y0), xy(x1, y1), xy(x0, y1)];
const sf = (m: { kind: string } | null | undefined) => (m ? Math.round(units.in_(m as never, "ft2")) : null);
const set = PackSet.create([CIVIL_PACK]);
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

let seq = 0;
async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, seed: readonly Command[] = []) {
  const modelId = `yield-massing-kit-${++seq}`;
  bindModelPacks(modelId, set);
  let start: ModelState = { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of seed) {
    const result = withUpgradePolicy(() => true, () => executeCommand(start, command));
    if (!result.ok) throw new Error(result.error.message);
    start = result.model;
  }
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return await runScript(script, { slice: sliceModel(start, reads, [], FEATURES), values: {}, scriptHash: `sha256:${modelId}`, packs: set });
}

async function refusal(body: (ctx: Ctx) => void): Promise<string> {
  try {
    await run(body);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return "not refused";
}

/** A 200 × 100 ft parcel (20,000 sf) storing FAR 2.5, with a 180 × 80 ft setback zone (14,400 sf). */
function seedLot(ctx: Ctx, withSetback = true) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  civil.siteZone(ctx, { id: "lot", name: "Lot B-1", purpose: "civil.parcel", level, outline: rect(0, 0, 200, 100) });
  if (withSetback) {
    civil.siteZone(ctx, { id: "lot-setback", name: "Lot B-1 setbacks", purpose: "civil.setback", level, outline: rect(10, 10, 190, 90) });
  }
  civil.setZoningRequirements(ctx, "lot", { maxFar: 2.5 });
  return level;
}

const baseSpec = (overrides: Partial<CivilYieldStudySpec> = {}): CivilYieldStudySpec => ({
  display: "imperial",
  controls: {
    maxHeight: { value: ft(65), source: "Test table, height", verified: true },
    maxFar: { fromParcel: true, verified: true },
    maxCoveragePct: { value: 60, source: "Test table, coverage", verified: true },
  },
  floorToFloor: { ground: ft(15), typical: ft(10.5) },
  efficiency: 0.82,
  unitSize: units.of("area", 850, "ft2"),
  parkingPerUnit: 1,
  basis: "Test assumptions",
  ...overrides,
});

describe("civil.yieldMassing in the script kit (#2268)", () => {
  it("generates levels, mixed-use slabs, roof slab, and group verified inside every zoning control", async () => {
    let result: CivilYieldMassing | undefined;
    const out = await run((ctx) => {
      seedLot(ctx);
      result = civil.yieldMassing(ctx, "lot", baseSpec(), {
        group: "opt-yield",
        groupName: "Lot B-1 yield option",
        groundUse: "retail",
        use: "residential",
      });
    });
    expect(out.kind).toBe("edits");
    const m = result!;
    // 20,000 sf × 60% = 12,000 sf/storey; 5 storeys = 60,000 sf capped by FAR 2.5 = 50,000 sf!
    // Storeys 1–4: 12,000 sf; Storey 5: 2,000 sf.
    expect(m.groupId).toBe("opt-yield");
    expect(m.storeysBuilt).toBe(5);
    expect(m.floorSlabIds).toHaveLength(5);
    expect(m.roofSlabId).not.toBeNull();
    // Base Level 1 reused + 4 upper levels + 1 roof level = 6 levels total.
    expect(m.levelIds).toHaveLength(6);
    expect(units.in_(m.height, "ft")).toBeCloseTo(57, 2);
    expect(sf(m.grossArea)).toBe(50_000);
    expect(sf(m.study.grossArea)).toBe(50_000);
    expect(m.floors.map((f) => f.use)).toEqual(["retail", "residential", "residential", "residential", "residential"]);
    expect(m.fit).toMatchObject({
      state: "checked",
      envelope: "inside",
      storeys: 5,
      breaches: [],
      roofIds: [m.roofSlabId],
    });
    expect(m.fit.checks.map((c) => [c.control, c.result])).toEqual([
      ["setbacks", "inside"], ["height", "inside"], ["coverage", "inside"], ["far", "inside"],
    ]);
  });

  it("handles upper-storey stepBacks, compares two yield options with civil.compareMassing + proForma", async () => {
    let stepped: CivilYieldMassing | undefined;
    let unstepped: CivilYieldMassing | undefined;
    let cmp: ReturnType<typeof civil.compareMassing> | undefined;
    const usd = (d: number) => ({ minor: Math.round(d * 100), currency: "USD" });

    await run((ctx) => {
      seedLot(ctx);
      stepped = civil.yieldMassing(ctx, "lot", baseSpec({
        controls: {
          maxHeight: { value: ft(65), source: "Test table, height", verified: true },
          maxFar: { value: 4, source: "Test table, FAR", verified: true },
          maxCoveragePct: { value: 80, source: "Test table, coverage", verified: true },
        },
        stepBacks: [{ fromStorey: 4, inset: ft(15), source: "Upper step-back" }],
      }), { group: "opt-stepped", groupName: "Stepped option", groundUse: "retail", use: "residential" });

      unstepped = civil.yieldMassing(ctx, "lot", baseSpec({
        controls: {
          maxHeight: { value: ft(65), source: "Test table, height", verified: true },
          maxFar: { value: 2.0, source: "Test table, FAR", verified: true },
          maxCoveragePct: { value: 60, source: "Test table, coverage", verified: true },
        },
      }), { group: "opt-compact", groupName: "Compact FAR option", groundUse: "retail", use: "residential" });

      cmp = civil.compareMassing(ctx, "lot", {
        options: [stepped.groupId, unstepped.groupId],
        controls: {
          maxHeight: { value: ft(65), source: "Test table, height", verified: true },
          maxFar: { value: 4, source: "Test table, FAR", verified: true },
          maxCoveragePct: { value: 80, source: "Test table, coverage", verified: true },
        },
        proForma: {
          currency: "USD",
          columns: "none",
          capRate: 0.05,
          vacancy: 0.05,
          opex: { shareOfIncome: 0.3 },
          softCostShare: 0.2,
          uses: {
            retail: { hardCost: { amount: usd(250), per: "ft2" } },
            residential: { hardCost: { amount: usd(200), per: "ft2" } },
          },
        },
      });
    });

    // Stepped: 3 storeys × 14,400 + 2 storeys × (150 × 50 = 7,500) = 58,200 sf
    expect(stepped!.floors.map((f) => sf(f.actualArea))).toEqual([14_400, 14_400, 14_400, 7_500, 7_500]);
    expect(stepped!.fit).toMatchObject({ state: "checked", envelope: "inside", breaches: [] });
    // Compact FAR 2.0 → 40,000 sf at 12,000/storey → 3 full + 1 partial (4,000 sf), storey 5 omitted!
    expect(unstepped!.storeysBuilt).toBe(4);
    expect(unstepped!.floors.map((f) => sf(f.actualArea))).toEqual([12_000, 12_000, 12_000, 4_000]);
    expect(unstepped!.fit).toMatchObject({ state: "checked", envelope: "inside", breaches: [] });
    // Comparison sees both options cleanly inside the envelope with valid hard costs (roof ignored!).
    expect(cmp!.rows).toHaveLength(2);
    expect(cmp!.rows.every((r) => r.envelope === "inside" && r.cost !== null)).toBe(true);
  });

  it("supports derived setbacks (spec.envelope) with no drawn setback zone and preserves unverified status", async () => {
    let result: CivilYieldMassing | undefined;
    await run((ctx) => {
      seedLot(ctx, false);
      result = civil.yieldMassing(ctx, "lot", baseSpec({
        envelope: {
          edges: ["front", "side", "rear", "side"],
          setbacks: {
            front: { value: ft(15), source: "Code front", verified: true },
            side: { value: ft(10), source: "Code side", verified: true },
            rear: { value: ft(15), source: "Code rear", verified: true },
          },
        },
        controls: {
          maxHeight: { value: ft(65), source: "Code height", verified: true },
          maxFar: { fromParcel: true }, // unverified
          maxCoveragePct: { value: 60, source: "Code coverage", verified: true },
        },
      }), { group: "opt-derived" });
    });
    expect(result!.study.state).toBe("not_checked");
    expect(result!.study.unverified).toContain("FAR limit");
    expect(result!.fit.envelope).toBe("inside");
    expect(result!.fit.state).toBe("not_checked");
    expect(result!.fit.unverified).toContain("FAR limit");
    expect(result!.fit.breaches).toEqual([]);
  });

  it("refuses blocked studies, missing controls, and zero-storey envelopes with zero elements staged", async () => {
    const blockedMsg = await refusal((ctx) => {
      seedLot(ctx, false);
      civil.yieldMassing(ctx, "lot", baseSpec(), { group: "never-written" });
    });
    expect(blockedMsg).toMatch(/No building setback zone/);

    const missingMsg = await refusal((ctx) => {
      seedLot(ctx);
      civil.yieldMassing(ctx, "lot", baseSpec({
        controls: { maxHeight: { value: ft(65), source: "Test", verified: true }, maxFar: { fromParcel: true, verified: true } },
      }), { group: "never-written" });
    });
    expect(missingMsg).toMatch(/controls\.maxCoveragePct/);

    const zeroStoreysMsg = await refusal((ctx) => {
      seedLot(ctx);
      civil.yieldMassing(ctx, "lot", baseSpec({
        controls: { ...baseSpec().controls, maxHeight: { value: ft(10), source: "Low cap", verified: true } },
      }), { group: "never-written" });
    });
    expect(zeroStoreysMsg).toMatch(/no storeys/i);

    // Verify a refusal inside a caught block leaves zero elements staged in the model.
    const out = await run((ctx) => {
      seedLot(ctx, false);
      expect(() => civil.yieldMassing(ctx, "lot", baseSpec(), { group: "never-written" })).toThrow(/No building setback zone/);
      expect(ctx.model.find("never-written")).toBeUndefined();
    });
    type Cmd = { type: string; kind?: string; groupId?: string };
    const cmds = out.kind === "edits"
      ? (out as unknown as { batches: { commands?: Cmd[] }[] }).batches.flatMap((b) => b.commands ?? [])
      : [];
    expect(cmds.filter((c) => c.type === "create_group" || (c.type === "create_element" && c.kind === "slab"))).toEqual([]);
  });

  it("refuses unknown options, reserved roof uses, and non-empty groups before writing", async () => {
    const badOpt = await refusal((ctx) => {
      civil.yieldMassing(ctx, "lot", baseSpec(), { groupNmae: "typo" } as never);
    });
    expect(badOpt).toMatch(/"groupNmae".*"groupName"/);

    const badRoofUse = await refusal((ctx) => {
      seedLot(ctx);
      civil.yieldMassing(ctx, "lot", baseSpec(), { use: "struct.roof_ordinary" });
    });
    expect(badRoofUse).toMatch(/reserved for roofs/);

    const duplicateGroup = await refusal((ctx) => {
      seedLot(ctx);
      civil.yieldMassing(ctx, "lot", baseSpec(), { group: "shared-group" });
      civil.yieldMassing(ctx, "lot", baseSpec(), { group: "shared-group" });
    });
    expect(duplicateGroup).toMatch(/already holds/);
  });

  it("is discoverable via reference search without breaking core lookups", () => {
    expect(searchReference("yield study to massing", 5).map((r) => r.name)).toContain("civil.yieldMassing");
    expect(searchReference("generate massing from yield study", 5).map((r) => r.name)).toContain("civil.yieldMassing");
    expect(searchReference("which PDF pages are linked", 3).map((r) => r.name)).toContain("documents.underlays");
  });
});
