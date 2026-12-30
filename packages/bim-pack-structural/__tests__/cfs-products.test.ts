/**
 * @jest-environment node
 *
 * A selected product is the steel, whatever its name suggests. Each of these
 * failed when a designation's digits were read in its place, or when two
 * spellings of one designation counted as two sections.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { canRoll, cfsProductSchema, cfsPunchouts, cfsSelectSchema, cfsWallValues, comparePublished, productEvidence, publishedConflict, selectCfsSection, parseCfsDesignation, sectionFor, studTrackMisfit, type CfsProduct, type CfsRollFormer } from "@permitzip/bim-pack-structural";
import { cfsRollFormerSchema, evidenceOf } from "../src/cfs/cfs-catalog";
import { CFS_ROLL_FORMERS, rollFormerRecord } from "../src/cfs/cfs-roll-formers";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type SteelWallInfo, type SteelWallSpec } from "@permitzip/bim-script";
import { cfsDeckSheet } from "../src/cfs/cfs-deck-views";
import { floor, read as readDeck, roof } from "./fixtures/steel-deck";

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

/** A synthetic table for the sizes the designation gives, to the digits a table prints. */
const PRINTED = { areaIn2: 0.556, weightLbPerFt: 1.89, ixIn4: 2.86, sxIn3: 0.953, rxIn: 2.27, iyIn4: 0.18, ryIn: 0.57, jIn4: 0.000594, cwIn6: 1.35, edition: "S100-16", source: "TEST table" } as const;

describe("a maker's printed properties beside its sizes", () => {
  const rows = (more: Partial<CfsProduct>) => comparePublished({ ...product(), published: PRINTED, ...more } as CfsProduct);
  const off = (more: Partial<CfsProduct>) => rows(more).filter((r) => r.status === "differs").map((r) => r.key);

  it("agrees where the record is copied right, and catches the next row's thickness", () => {
    expect(rows({}).map((r) => [r.key, r.status])).toEqual(["areaIn2", "weightLbPerFt", "ixIn4", "sxIn3", "rxIn", "iyIn4", "ryIn", "jIn4", "cwIn6"].map((k) => [k, "agrees"]));
    for (const thicknessIn of [0.0451, 0.0713]) expect(off({ dimensions: { thicknessIn } })).toEqual(expect.arrayContaining(["areaIn2", "ixIn4", "jIn4"]));
    expect(off({ dimensions: { flangeIn: 2 } })).toEqual(expect.arrayContaining(["ixIn4", "iyIn4", "cwIn6"]));
    expect(comparePublished(product() as CfsProduct)).toEqual([]);
  });

  it("holds each property to its own tolerance, on both sides", () => {
    const area = rows({}).find((r) => r.key === "areaIn2")!.calculated!;
    for (const [share, status] of [[1.0299, "agrees"], [1.0301, "differs"], [0.9701, "agrees"], [0.9699, "differs"]] as const) expect(rows({ published: { areaIn2: area * share, edition: "S100-16", source: "TEST" } })[0]!.status).toBe(status);
  });

  it("takes warping worked out with round bends or with square corners, and nothing past them", () => {
    const cw = (cwIn6: number) => rows({ published: { cwIn6, edition: "S100-16", source: "TEST" } })[0]!;
    const near = cw(1.0).calculated!; const far = cw(3).calculated!;
    expect(far).toBeGreaterThan(near * 1.03);
    expect([cw(near).status, cw(far).status, cw(near * 0.94).status, cw(far * 1.06).status]).toEqual(["agrees", "agrees", "differs", "differs"]);
  });

  it("compares an effective modulus only where it was worked to the same edition", () => {
    const sxe = (edition: "S100-12" | "S100-16" | "S100-24" | "not_stated", sxeIn3 = 0.9) => rows({ published: { sxeIn3, edition, source: "TEST" } })[0]!;
    expect(sxe("S100-16").calculated).toBeGreaterThan(0.5);
    expect(sxe("S100-16", sxe("S100-16").calculated!).status).toBe("agrees");
    expect(sxe("S100-12")).toMatchObject({ status: "not_compared", calculated: null, why: expect.stringMatching(/S100-12/) });
    expect(sxe("S100-24").status).toBe("not_compared");
    expect(sxe("not_stated").why).toMatch(/doesn't state/);
  });

  it("says why a shape it can't work out isn't compared", () => {
    expect(rows({ designation: "150F125-33", published: { areaIn2: 0.2, edition: "not_stated", source: "TEST" } })[0]).toMatchObject({ status: "not_compared", why: expect.any(String) });
  });

  it("never calls a product verified because its numbers agree", () => {
    expect(productEvidence({ ...product({ status: "unverified" }), published: PRINTED } as CfsProduct)).toBe("unverified, printed properties match its sizes");
    expect(publishedConflict({ ...product(), published: PRINTED } as CfsProduct)).toBeNull();
  });

  it.each([{ edition: "S100-16", source: "TEST" }, { areaIn2: -1, edition: "S100-16", source: "TEST" }, { areaIn2: 0.5, source: "TEST" }, { areaIn2: 0.5, edition: "S100-99", source: "TEST" }, { areaIn2: 0.5, edition: "S100-16" }, { areaIn2: 0.5, edition: "S100-16", source: "TEST", ix: 3 }])("refuses a record that states %j", (published) => {
    expect(cfsWallValues(spec("w", [product({ published: published as never })]))).toHaveProperty("refused");
  });
});

describe("a wall whose product doesn't match its own table", () => {
  const wrong = product({ dimensions: { thicknessIn: 0.0713 }, published: PRINTED });
  it("isn't accepted quietly, though the product is marked verified", async () => {
    const w = await framed([wrong]);
    const r = await w.read(w.model);
    expect(r.unresolved).toEqual([expect.stringMatching(/600S162-54 doesn't match its own table: area is printed as 0.556 in2 and its sizes give 0.693/)]);
    expect(r.findings.filter((f) => f.code === "product-mismatch").map((f) => f.severity)).toEqual(["warning"]);
    await expect(w.accept(w.model)).rejects.toThrow(/own table/);
    expect((await w.read(await w.accept(w.model, "Maker confirms the table is old"))).choice).toBe("current");
  });
  it("is quiet for a product nothing in the wall uses, or one not selected", async () => {
    for (const other of [{ ...wrong, designation: "800S162-54" }, { ...wrong, selected: false }]) {
      const w = await framed([product(), other]);
      expect((await w.read(w.model)).unresolved).toEqual([]);
    }
  });
  it("makes an acceptance stale when a printed figure is added, changed or taken out", async () => {
    const w = await framed([product()]);
    const done = await w.accept(w.model);
    const again = (published: Product["published"]) => (m: ModelState) => run(m, (ctx) => { structural.steelWall(ctx, spec(w.wall, [product(published ? { published } : {})])); });
    expect((await w.read(await again(PRINTED)(done))).choice).toBe("stale");
    const with_ = await w.accept(await again(PRINTED)(done));
    expect((await w.read(with_)).choice).toBe("current");
    for (const p of [{ ...PRINTED, areaIn2: 0.557 }, { ...PRINTED, edition: "S100-12" as const }, undefined]) expect((await w.read(await again(p)(with_))).choice).toBe("stale");
    // And no strength moved: a printed figure enters no check.
    const checks = async (m: ModelState) => (await w.read(m)).design;
    expect(await checks(with_)).toEqual(await checks(done));
  });
  it("sends a guest neither the figures nor their source", async () => {
    const w = await framed([wrong]);
    const text = JSON.stringify(playCopy(w.model).model.elements);
    for (const word of ["TEST table", "0.556", "published", "S100-16"]) expect(text).not.toContain(word);
  });
});

it("works a product out again when any part of its record changes, and not otherwise", () => {
  const p = cfsProductSchema.parse({ ...product({ designation: "600S162-54", dimensions: { thicknessIn: 0.0566 } }), published: { areaIn2: 0.556, edition: "S100-16", source: "TEST table" } });
  const first = comparePublished(p);
  expect(comparePublished(structuredClone(p))).toBe(first);
  expect(first[0]?.status).toBe("agrees");
  expect(comparePublished({ ...p, dimensions: { ...p.dimensions, thicknessIn: 0.0713 } })[0]?.status).toBe("differs");
  expect(comparePublished({ ...p, published: { ...p.published!, areaIn2: 0.7 } })[0]?.status).toBe("differs");
  for (let i = 0; i < 250; i++) comparePublished({ ...p, productId: `P${i}` });
  expect(comparePublished(p)).toEqual(first);
});

describe("the same on a floor and a roof", () => {
  const joist = (thicknessIn: number, designation: string) => ({ ...product({ designation, dimensions: { thicknessIn } }), published: { areaIn2: designation.startsWith("10") ? 0.783 : 0.67, edition: "S100-16" as const, source: "TEST table" } });
  it.each([["floor", "SF", "1000S162-54", floor], ["roof", "SR", "800S162-54", roof]] as const)("%s", async (_kind, id, designation, make) => {
    const right = await make({ spec: { products: [joist(0.0566, designation)] } } as never);
    const wrong = await make({ spec: { products: [joist(0.0713, designation)] } } as never);
    const codes = (m: ModelState) => readDeck(m, id).findings.map((f) => f.code);
    expect(readDeck(right, id).members.some((m) => m.designation === designation)).toBe(true);
    expect(codes(right)).not.toContain("product-mismatch");
    expect(codes(wrong)).toContain("product-mismatch");
    expect(readDeck(right, id).unresolved.join()).not.toMatch(/own table/);
    expect(readDeck(wrong, id).unresolved.join()).toMatch(/own table/);
    const printed = (m: ModelState) => JSON.stringify(cfsDeckSheet(m, { subjectId: id } as never));
    expect(printed(right)).toContain("printed properties match its sizes");
    expect(printed(wrong)).toMatch(/printed area doesn.t match its sizes/);
    const theirs = JSON.stringify(playCopy(wrong).model.elements);
    for (const word of ["TEST table", "published", "S100-16"]) expect(theirs).not.toContain(word);
  });
});

describe("trying a maker's products on one member", () => {
  const member = { fyKsi: 50, fuKsi: 65, materialSource: "TEST steel", method: "ASD", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: "TEST bridging", axialLb: 600, uniformPlf: 20, combination: "TEST", loadSource: "TEST loads", service: { uniformPlf: 14, spanOver: 360, source: "TEST" }, end: { kind: "connector", source: "TEST clip" }, momentAmplification: undefined };
  const rank = (candidates: readonly object[], more: object = {}) => { const { momentAmplification: _m, ...m } = member; return selectCfsSection(cfsSelectSchema.parse({ member: m, candidates, ...more })); };
  const offer = (more: Partial<Product> = {}) => { const { selected: _s, ...p } = product(more); return { designation: "600S162-54", product: p }; };

  it("checks the product's own size and strength, not its name's", () => {
    const [plain] = rank([{ designation: "600S162-54" }]);
    const [thin] = rank([offer({ dimensions: { thicknessIn: 0.05 }, fyKsi: 33, fuKsi: 45 })]);
    expect([plain!.verdict, thin!.verdict]).toEqual(["fits", "fits"]);
    expect(thin!.weightLbPerFt!).toBeLessThan(plain!.weightLbPerFt!);
    expect(thin!.worst!).toBeGreaterThan(plain!.worst!);
    expect(thin).toMatchObject({ product: "TEST", evidence: "marked verified, no record of how" });
    expect(plain).not.toHaveProperty("product");
  });
  it("rejects one that contradicts its own table, one the machine can't roll, and an unverified one where only verified will do", () => {
    const machine = { machine: "TEST", kinds: ["stud"], websIn: [3.625], source: "TEST sheet", status: "verified" };
    expect(rank([offer({ dimensions: { thicknessIn: 0.0713 }, published: PRINTED })])[0]).toMatchObject({ verdict: "rejected", reason: expect.stringMatching(/own table/) });
    expect(rank([offer()], { rollFormer: machine })[0]).toMatchObject({ verdict: "rejected", reason: expect.stringMatching(/roll former can't/), rolling: { answer: "cannot" } });
    expect(rank([offer({ status: "unverified" })], { verifiedOnly: true })[0]!.verdict).toBe("rejected");
    expect(rank([offer()], { verifiedOnly: true, rollFormer: { ...machine, websIn: undefined } })[0]).toMatchObject({ verdict: "fits", reason: expect.stringMatching(/unknown/) });
  });
  it("refuses a product of another section, and a second set of facts beside it", () => {
    const bad = (c: object) => { const { momentAmplification: _m, ...m } = member; return cfsSelectSchema.safeParse({ member: m, candidates: [c] }).success; };
    expect(bad({ ...offer(), designation: "600S162-68" })).toBe(false);
    expect(bad({ ...offer(), fyKsi: 33 })).toBe(false);
    expect(bad({ ...offer(), availability: "verified" })).toBe(false);
    expect(bad(offer())).toBe(true);
  });
});
