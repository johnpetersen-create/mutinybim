/**
 * @jest-environment node
 *
 * A selected product is the steel, whatever its name suggests. Each of these
 * failed when a designation's digits were read in its place, or when two
 * spellings of one designation counted as two sections.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { canRoll, cfsPunchouts, cfsWallValues, parseCfsDesignation, sectionFor, studTrackMisfit, type CfsProduct, type CfsRollFormer } from "@permitzip/bim-pack-structural";
import { cfsRollFormerSchema, evidenceOf } from "../src/cfs/cfs-catalog";
import { CFS_ROLL_FORMERS, rollFormerRecord } from "../src/cfs/cfs-roll-formers";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type SteelWallInfo, type SteelWallSpec } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations"];
const { ft, in: inch } = units;

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:cfs-products" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

type Product = NonNullable<SteelWallSpec["products"]>[number];
const product = (more: Partial<Product> = {}): Product => ({ designation: "600S162-54", maker: "TEST", fyKsi: 50, fuKsi: 65, source: "TEST sheet 1", status: "verified", selected: true, ...more });
/** Every member and item settled, so that only the product can leave something open. */
const spec = (wallId: string, products: readonly Product[] | undefined, more: Partial<SteelWallSpec["layout"]> = {}): SteelWallSpec => ({
  wallId, ...(products ? { products } : {}),
  layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", ...more },
  design: {
    method: "ASD", combination: "synthetic", loadSource: "Synthetic test loads", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic test steel", studAxialLb: 300, transversePsf: 15, servicePsf: 10, spanOver: 360,
    seat: { gapIn: 0.125, source: "Synthetic note" },
    separately: { connections: "Synthetic calc 1", anchorage: "Synthetic calc 2", top_track: "Synthetic calc 3", uplift: "Synthetic calc 4", lateral: "Synthetic calc 5" },
  },
});
async function framed(products?: readonly Product[], more: Partial<SteelWallSpec["layout"]> = {}) {
  let set = ""; let wall = "";
  const model = await run({ modelId: "cfs-products", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
    for (const [key, instrument, edition] of [["aisi_s100", "AISI S100", "2016"], ["aisi_s240", "AISI S240", "2015"]] as const) ctx.edit({
      type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: instrument, value: `${instrument}-${edition}`,
      inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
    });
    const level = building.level(ctx, { name: "L1", elevation: ft(0) });
    wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(12), y: ft(0) }, thickness: inch(6.5), height: ft(9) });
    set = structural.steelWall(ctx, spec(wall, products, more));
  });
  const read = async (m: ModelState): Promise<SteelWallInfo> => {
    let out: SteelWallInfo | null = null;
    await run(m, (ctx) => { out = structural.steelWallOf(ctx, set); ctx.report("read", true); });
    if (!out) throw new Error("not read");
    return out;
  };
  const accept = (m: ModelState, despite?: string) => run(m, (ctx) => { structural.acceptSteelWall(ctx, set, despite ? { despite } : undefined); });
  return { model, set, wall, read, accept };
}

describe("an unverified product can't be accepted quietly", () => {
  it.each(["600S162-54", "600s162-54", "  600s162-54 "])("however %j is typed", async (designation) => {
    const w = await framed([product({ designation, status: "unverified" })]);
    const r = await w.read(w.model);
    expect(r.unresolved).toEqual([expect.stringMatching(/600S162-54 is not verified/)]);
    await expect(w.accept(w.model)).rejects.toThrow(/not verified against its maker/);
  });

  it("is accepted once verified, and any change to the product makes that stale", async () => {
    const w = await framed([product({ designation: "600s162-54" })]);
    const done = await w.accept(w.model);
    expect((await w.read(done)).choice).toBe("current");
    for (const changed of [{ fyKsi: 45 }, { dimensions: { lipIn: 0.55 } }, { status: "unverified" as const }, { selected: false }]) {
      const after = await run(done, (ctx) => { structural.steelWall(ctx, spec(w.wall, [product({ designation: "600s162-54", ...changed })])); });
      expect((await w.read(after)).choice).toBe("stale");
    }
  });

  it("goes ahead only with a reason, which is kept with what was open", async () => {
    const w = await framed([product({ status: "unverified" })]);
    const r = await w.read(await w.accept(w.model, "Mill certificate expected with the delivery"));
    expect(r.acceptance).toEqual({ state: "current", despite: "Mill certificate expected with the delivery" });
    expect(r.unresolved).toHaveLength(1);
  });

  it("refuses two selected products for one section, in any spelling", async () => {
    await expect(framed([product(), product({ designation: "600s162-54 ", fyKsi: 33 })])).rejects.toThrow(/Two selected products stand for 600S162-54/);
    expect(cfsWallValues(spec("w", [product(), product({ selected: false })]))).toHaveProperty("values");
  });

  it("frames nothing from a stored pair, whatever wrote it", async () => {
    const w = await framed([product()]);
    const pair = JSON.stringify([product(), product({ designation: "600s162-54", fyKsi: 33 })]);
    const model = await run(w.model, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: [w.set], values: { "struct.cfs_products": pair.slice(0, 400), "struct.cfs_products_2": pair.slice(400) || null } }); });
    const r = await w.read(model);
    expect([r.members.length, r.findings.some((f) => f.code === "product-twice" && f.severity === "error")]).toEqual([0, true]);
  });
});

describe("a machine and a track are matched to the product's own size", () => {
  const machine: CfsRollFormer = { machine: "TEST", kinds: ["stud", "track"], websIn: [3.504], flangeRangeIn: [1.5, 1.75], lipIn: 0.5, thicknessIn: [0.03, 0.06], maxFyKsi: 80, source: "TEST sheet", status: "verified" };
  const metric = (webIn: number, more: object = {}): CfsProduct => ({ designation: "362S162-54", maker: "TEST", fyKsi: 50, source: "TEST", status: "verified", selected: true, dimensions: { webIn, ...more } });

  it("tells two products with one designation apart", () => {
    expect(canRoll("362S162-54", 50, machine, [metric(3.504)]).answer).toBe("can");
    expect(canRoll("362S162-54", 50, machine, [metric(3.622)])).toEqual({ answer: "cannot", reasons: ["no 3.62 in web"] });
    expect(canRoll("362S162-54", 50, machine)).toEqual({ answer: "cannot", reasons: ["no 3.63 in web"] });
  });

  it("reads a track's web inside its flanges, not over them", () => {
    const track: CfsProduct = { ...metric(3.504), designation: "350T150-54" };
    const p = sectionFor([track], "350T150-54");
    expect(p.ok && [p.shape.webIn, p.shape.depthIn > p.shape.webIn]).toEqual([3.504, true]);
    expect(canRoll("350T150-54", 50, machine, [track]).answer).toBe("can");
  });

  it("judges the machine by the product's own steel, at 0.95 of its design thickness", () => {
    expect(canRoll("362S162-54", 50, machine, [metric(3.504, { thicknessIn: 0.0713 })])).toEqual({ answer: "cannot", reasons: ["67.7 mil is outside its steel thickness"] });
    expect(canRoll("362S162-54", 50, { ...machine, thicknessIn: undefined, mils: [54] }, [metric(3.504, { thicknessIn: 0.0713 })]).answer).toBe("cannot");
    expect(canRoll("362S162-54", 50, { ...machine, thicknessIn: undefined, mils: [54] }, [metric(3.504)]).answer).toBe("can");
  });

  it("fits a stud to its track by both webs, within the standard's rolling tolerances", () => {
    const shape = (d: string, webIn?: number) => { const p = parseCfsDesignation(d, webIn ? { webIn } : {}); if (!p.ok) throw new Error(p.reason); return p.shape; };
    const fits = (stud: number | undefined, track: number | undefined) => studTrackMisfit(shape("600S162-54", stud), shape("600T125-54", track)) === null;
    expect([fits(undefined, undefined), fits(5.906, 5.906), fits(6.03, undefined), fits(5.88, undefined)]).toEqual([true, true, true, true]);
    expect([fits(6.04, undefined), fits(undefined, 5.906), fits(5.8, undefined)]).toEqual([false, false, false]);
    expect(studTrackMisfit(shape("362S162-54"), shape("600T125-54"))).toMatch(/3.625 in deep and the track is 6 in/);
  });

  it("won't frame a 6 in stud in a 150 mm track because both are called 600", async () => {
    const w = await framed([product({ designation: "600T125-54", dimensions: { webIn: 5.906 } })]);
    const r = await w.read(w.model);
    expect(r.members).toHaveLength(0);
    expect(r.findings.find((f) => f.code === "track-depth")?.message).toMatch(/5.906 in as entered/);
    const both = await framed([product({ dimensions: { webIn: 5.906 } }), product({ designation: "600T125-54", dimensions: { webIn: 5.906 } })]);
    expect((await both.read(both.model)).members.length).toBeGreaterThan(5);
  });

  it("holds a framed wall's machine to the products selected for it, not to their names", async () => {
    const tooled: CfsRollFormer = { ...machine, websIn: [6], flangeRangeIn: [1.2, 1.75], lipIn: undefined };
    const cannot = async (webIn?: number) => {
      const sized = webIn ? { dimensions: { webIn } } : {};
      const w = await framed([product(sized), product({ designation: "600T125-54", ...sized })]);
      const model = await run(w.model, (ctx) => { structural.steelWall(ctx, { ...spec(w.wall, [product(sized), product({ designation: "600T125-54", ...sized })]), rollFormer: tooled }); });
      return (await w.read(model)).findings.filter((f) => f.code === "cannot-roll").map((f) => f.message);
    };
    expect(await cannot()).toEqual([]);
    expect(await cannot(5.906)).toEqual([expect.stringMatching(/can't make 600S162-54: no 5.91 in web/), expect.stringMatching(/can't make 600T125-54: no 5.91 in web/)]);
  });

  it("proposes punchouts for the web that is rolled", () => {
    expect(cfsPunchouts("largest", sectionFor([metric(3.504)], "362S162-54"))).toMatchObject({ widthIn: 1.752 });
    expect(cfsPunchouts("largest", "362S162-54")).toMatchObject({ widthIn: 1.8125 });
  });
});

describe("what stands behind a record", () => {
  const base: CfsProduct = { designation: "600S162-54", maker: "TEST", fyKsi: 50, source: "TEST sheet 1", status: "verified", selected: true };
  it("tells unverified, only said to be, read, and measured apart", () => {
    expect(evidenceOf({ ...base, status: "unverified" })).toBe("unverified");
    expect(evidenceOf(base)).toBe("marked verified, no record of how");
    expect(evidenceOf({ ...base, checked: { how: "document", record: "submittal 12", on: "2026-12-26" } })).toBe("checked against its document 2026-12-26, submittal 12");
    expect(evidenceOf({ ...base, checked: { how: "measured", record: "gauge log 3", on: "2026-12-26" } })).toMatch(/^measured/);
  });
  it("can't be both checked and unverified, for a product or a machine", async () => {
    const checked = { how: "measured" as const, record: "gauge log 3", on: "2026-12-26" };
    await expect(framed([product({ status: "unverified", checked })])).rejects.toThrow(/was checked, and is unverified/);
    expect(cfsRollFormerSchema.safeParse({ machine: "TEST", kinds: ["stud"], source: "TEST", status: "unverified", checked }).success).toBe(false);
    expect(cfsRollFormerSchema.safeParse({ machine: "TEST", kinds: ["stud"], source: "TEST", status: "verified", checked }).success).toBe(true);
  });
  it("ships no machine as verified: a published figure is not a machine someone checked", () => {
    expect(CFS_ROLL_FORMERS.map((r) => rollFormerRecord(r.id)?.status)).toEqual(CFS_ROLL_FORMERS.map(() => "unverified"));
  });
});
