/**
 * @jest-environment node
 *
 * Connectors on cold-formed steel: a strength holds only for what its document covers. Every product is made up.
 */
import type { SteelFloorSpec } from "@permitzip/bim-script";
import { cfsConnectorSchema, cfsScrewSchema, checkCfsConnector, checkCfsScrews, type CfsConnectorInput } from "../src";
import { DESIGN, floor, read, row } from "./fixtures/steel-deck";

const TEN = { size: "No. 10", count: 4 };
const example: CfsConnectorInput = {
  method: "ASD", combination: "D + L", loadSource: "Synthetic", demand: { downLb: 900, alongLb: 100 },
  product: {
    kind: "clip", name: "Synthetic clip", document: "Synthetic calculation C-4", evidence: "calculated", method: "ASD", strengths: { downLb: 1800, upLb: 700, alongLb: 500 },
    limits: { substrate: "steel", memberMils: 54, memberFuKsi: 65, supportMils: 54, memberScrews: TEN, supportScrews: TEN, edgeIn: 0.5, gapIn: 0.125 },
  },
  installed: { substrate: "steel", memberMils: 54, memberFuKsi: 65, supportMils: 68, memberScrews: TEN, supportScrews: TEN, edgeIn: 0.6, gapIn: 0.0625, source: "Synthetic detail" },
};
const run = (more: { product?: object; limits?: object; installed?: object; demand?: object; method?: "LRFD" } = {}) => {
  const r = checkCfsConnector(cfsConnectorSchema.parse({ ...example, ...(more.method ? { method: more.method } : {}), product: { ...example.product, ...more.product, limits: { ...example.product.limits, ...more.limits } }, installed: { ...example.installed, ...more.installed }, demand: more.demand ?? example.demand }));
  if ("refused" in r) throw new Error(r.refused);
  return r;
};
const at = (r: ReturnType<typeof run>, key: string) => r.checks.find((c) => c.key === key);

describe("a connector", () => {
  it("is its load over its document's strength, and loads two ways add", () => {
    const r = run();
    expect(at(r, "downLb")!.ratio).toBeCloseTo(900 / 1800, 12);
    expect(at(r, "alongLb")!.ratio).toBeCloseTo(100 / 500, 12);
    expect(at(r, "together")!.ratio).toBeCloseTo(0.7, 12);
    expect(r).toMatchObject({ passes: true, complete: true, applies: true });
    expect(at(run({ product: { interaction: { power: 2, source: "Synthetic" } } }), "together")!.ratio).toBeCloseTo(0.25 + 0.04, 12);
    // Each way fits alone and the two together don't.
    expect(run({ demand: { downLb: 1500, alongLb: 200 } }).passes).toBe(false);
    // Down and up take turns: the worse of the two goes with the load along.
    expect(at(run({ demand: { downLb: 900, upLb: 560, alongLb: 50 } }), "together")!.ratio).toBeCloseTo(0.8 + 0.1, 12);
  });

  it.each<[string, Parameters<typeof run>[0], RegExp]>([
    ["thinner steel", { installed: { supportMils: 43 } }, /needs 54/],
    ["weaker steel", { installed: { memberFuKsi: 45 } }, /needs 65/],
    ["another support", { installed: { substrate: "concrete" } }, /for steel, and this is on concrete/],
    ["other screws", { installed: { memberScrews: { size: "No. 8", count: 4 } } }, /with No\. 10/],
    ["fewer screws", { installed: { supportScrews: { size: "No. 10", count: 3 } } }, /with 4/],
    ["a closer edge", { installed: { edgeIn: 0.3 } }, /needs 0\.5/],
    ["a wider gap", { installed: { gapIn: 0.25 } }, /allows 0\.125/],
  ])("gives no strength on %s than its document covers", (_name, more, why) => {
    const r = run(more);
    expect(r).toMatchObject({ passes: false, applies: false });
    expect(at(r, "downLb")).toMatchObject({ status: "unsupported", capacity: null });
    expect(at(r, "downLb")!.how).toMatch(why);
    expect(at(r, "together")).toBeUndefined();
  });

  it("is open where a limit is not answered, a way has no strength, or nothing stands behind it", () => {
    const quiet = run({ installed: { supportMils: undefined } });
    expect(at(quiet, "supportMils")!.status).toBe("not_checked");
    expect(quiet).toMatchObject({ complete: false, applies: false });
    expect(at(run({ demand: { outLb: 10 } }), "outLb")).toMatchObject({ status: "not_checked" });
    const bare = run({ product: { evidence: "unverified" } });
    expect(bare).toMatchObject({ complete: false, passes: false, applies: false });
    expect(at(bare, "downLb")!.how).toMatch(/No document, test or calculation/);
  });

  it("refuses no load and a mixed method, and hands the support on", () => {
    expect(() => run({ demand: {} })).toThrow(/no load/);
    expect(() => run({ method: "LRFD" })).toThrow(/strengths are ASD/);
    expect(run({ limits: { substrate: "concrete", supportMils: undefined }, installed: { substrate: "concrete" } }).external.join(" ")).toMatch(/ACI 318 Chapter 17/);
  });
});

describe("a connector in a floor", () => {
  const { memberMils: _m, memberFuKsi: _f, ...installed } = example.installed;
  const design = (product: object, kind = "tail_header") => ({ ...DESIGN, connections: { [kind]: { product: { ...example.product, ...product }, installed } } }) as NonNullable<SteelFloorSpec["design"]>;
  it("takes its load and the members' steel from the framing", async () => {
    const good = row(read(await floor({ spec: { design: design({}) } }), "SF"), "Connection: Tail to header");
    expect(good.status).toBe("ok");
    expect(good.checks.find((c) => c.key === "memberMils")).toMatchObject({ demand: 54, status: "ok" });
    // The joists are 54 mil. A document for 68 gives them nothing.
    const thin = row(read(await floor({ spec: { design: design({ limits: { ...example.product.limits, memberMils: 68 } }) } }), "SF"), "Connection: Tail to header");
    expect(thin.status).toBe("over");
    expect(thin.checks.find((c) => c.key === "downLb")!.status).toBe("unsupported");
  });
});

describe("a screwed joint near an end", () => {
  const sheet = { thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65 };
  const joint = (more: object) => checkCfsScrews(cfsScrewSchema.parse({ head: sheet, far: sheet, screw: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1500, source: "TEST" }, count: 2, shearLb: 300, spacingIn: 1, edgeIn: 0.3, loadSource: "TEST", method: "ASD", ...more }));
  it("counts tearing out: 0.6 Fu over two planes a screw, over 3", () => {
    const tear = (r: ReturnType<typeof joint>) => r.joint.find((c) => c.key === "tear_out")!;
    expect(tear(joint({})).capacity).toBeCloseTo((2 * 0.6 * 65_000 * 2 * 0.0566 * (0.3 - 0.095)) / 3, 6);
    expect(tear(joint({ endIn: 0.8 })).capacity).toBeCloseTo((2 * 0.6 * 65_000 * 2 * 0.0566 * (0.8 - 0.095)) / 3, 6);
    // Its shear and edge distance alone would pass this one.
    const close = joint({ shearLb: 700 });
    expect(close.joint.filter((c) => c.status === "over").map((c) => c.key)).toEqual(["tear_out"]);
    expect(close.passes).toBe(false);
  });
});
