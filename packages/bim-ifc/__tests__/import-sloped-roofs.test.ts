/**
 * @jest-environment node
 *
 * #925: a roof with no shape of its own is made of its slabs (`IfcRelAggregates`), each a plate on a slope. Revit
 * writes a gable roof so (BasicHouse): two `IfcSlab` `.ROOF.` parts, each a rectangle profile in its sloped plane
 * pushed straight up its thickness. Such a roof comes in as one Architecture roof (shed, gable or hip) when its
 * plates are exactly that roof, and its slabs come in with it. Plates that aren't one roof come in a roof each; a
 * plate cut square to its slope (its edges not plumb) can't be a roof here, so the roof and its slabs stay linked.
 *
 * Fails on the code before it: the `IfcRoof` was dropped as "it has no shape of its own", and each slab stayed
 * linked as "it isn't flat (sloped or shaped)".
 */
import { asRoof, roofFaceAt } from "@permitzip/bim-pack-architecture";
import { IFC_IMPORT_RULE_POINT, type BimElement } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

const RISE = 0.25;

interface Plane {
  /** Plan rectangle: x from, x to, y from, y to. */
  readonly box: readonly [number, number, number, number];
  /** Which way it rises: +1 toward +y, -1 toward -y. */
  readonly up: 1 | -1;
  /** Its underside at its low edge, above the roof's placement. */
  readonly eaves: number;
  readonly rise?: number;
  /** Push it square to its slope instead of straight up. */
  readonly square?: true;
  /** A flat slab. */
  readonly flat?: true;
}

/** A roof at `z` on Level 1 with no shape of its own, made of these slabs. */
function roofFile(planes: readonly Plane[], thickness = 40, z = 2400, cut?: "slab" | "roof", predefined = ".NOTDEFINED."): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const storeyPlace = t.storeyPlacements.get("Level 1") ?? null;
  const roofPlace = t.place(storeyPlace, t.axis3([0, 0, z]));
  const roof = t.add("IFCROOF", `${t.guid()},$,'Roof',$,$,#${roofPlace},$,$,${predefined}`);
  const storey = t.storeys.get("Level 1");
  if (storey) t.contained.set(storey, [roof]);
  const parts = planes.map((pl) => {
    const [x0, x1, y0, y1] = pl.box;
    const rise = pl.flat ? 0 : (pl.rise ?? RISE);
    const c = 1 / Math.hypot(1, rise);
    const run = y1 - y0;
    // The profile's plane: through the middle of the plate, its normal tilted against the way it rises.
    const mid = [(x0 + x1) / 2, (y0 + y1) / 2, pl.eaves + (run / 2) * rise] as const;
    const normal = [0, -pl.up * rise * c, c] as const;
    const position = t.axis3(mid, normal, [1, 0, 0]);
    // Straight up, in the profile's own axes (its y runs up the slope when it rises toward +y).
    const along: readonly [number, number, number] = pl.square ? [0, 0, 1] : [0, pl.up * rise * c, c];
    const body = t.body([t.extrude(t.rect(x1 - x0, run / c), thickness, position, along)]);
    const place = t.place(roofPlace, t.axis3([0, 0, 0]));
    return t.add("IFCSLAB", `${t.guid()},$,'Roof plane',$,$,#${place},#${body},$,.ROOF.`);
  });
  t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${roof},(${parts.map((p) => `#${p}`).join(",")})`);
  if (cut) {
    // Through the first plane, whose underside here is 500 mm above the eaves.
    const at = t.place(roofPlace, t.axis3([6000, 2000, 0]));
    const body = t.body([t.extrude(t.rect(800, 800), 1200)]);
    const opening = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Skylight opening',$,$,#${at},#${body},$,.OPENING.`);
    t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${cut === "slab" ? parts[0] : roof},#${opening}`);
  }
  return t.text();
}

function run(text: string) {
  const host = hostModel();
  const plan = importIfc(text, { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sloped roofs", disciplines: ["architecture"] });
  const roofs = plan.records.filter((r) => String(r.kind) === "architecture.roof");
  const slabs = plan.records.filter((r) => r.kind === "slab");
  const linked = plan.report.classes.flatMap((c) => c.linked.map((l) => `${c.label}: ${l.reason}`));
  return { plan, host, roofs, slabs, linked };
}

const box = (r: BimElement) => {
  const roof = asRoof(r);
  if (!roof) throw new Error("not a roof");
  const xs = roof.outline.map((p) => p.x);
  const ys = roof.outline.map((p) => p.y);
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
};

describe("#925 a sloped roof made of its slabs comes in as a roof", () => {
  it("two planes meeting at a ridge in the middle come in as one gable roof, and its slabs with it", () => {
    const { plan, host, roofs, slabs, linked } = run(roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0 },
      { box: [0, 12_000, 4000, 8000], up: -1, eaves: 0 },
    ]));
    expect(linked).toEqual([]);
    expect(slabs).toEqual([]);
    expect(roofs).toHaveLength(1);
    expect(roofs[0]).toHaveProperty("provenance.ifcPartGlobalIds", [expect.any(String), expect.any(String)]);
    const roof = asRoof(roofs[0] as BimElement);
    expect(roof).toMatchObject({ levelId: "L1", form: "gable", thicknessMm: 40, baseOffsetMm: 2400 });
    expect(roof?.slope?.rise).toBeCloseTo(RISE, 6);
    expect([90, 270]).toContain(roof?.slope?.directionDeg);
    expect(box(roofs[0] as BimElement)).toEqual([0, 12_000, 0, 8000]);
    // Its underside: 2400 at the eaves, 2400 + 4000 / 4 at the ridge.
    if (!roof) throw new Error("no roof");
    expect(roofFaceAt(roof, host.elements, { x: 6000, y: 0 })?.underside).toBeCloseTo(2400, 3);
    expect(roofFaceAt(roof, host.elements, { x: 6000, y: 4000 })?.underside).toBeCloseTo(3400, 3);
    expect(roofFaceAt(roof, host.elements, { x: 6000, y: 8000 })?.underside).toBeCloseTo(2400, 3);
    // The roof and both its slabs are counted as brought in.
    expect(plan.report.classes.reduce((s, c) => s + c.converted, 0)).toBe(3);
  });

  it.each(["throws", "declined", "eligible"])("keeps the primary refusal when a fallback cannot convert (%s)", (gate) => {
    const text = roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0 },
      { box: [0, 12_000, 4000, 8000], up: -1, eaves: 0 },
    ], 40, 2400, "roof");
    const expected = run(text).plan.report.classes;
    let calls = 0;
    let conversions = 0;
    const plan = importIfc(text, {
      model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sloped roofs", disciplines: ["architecture"],
      rules: [...activePackSet().items(IFC_IMPORT_RULE_POINT), {
        id: "test.throw", label: "Faulty eligibility", fallbackForEntities: ["IfcRoof"],
        canFallback() { calls++; if (gate === "throws") throw new Error("broken gate"); return gate === "eligible"; },
        convert() { conversions++; return { ok: false, reason: "also unsupported" }; },
      }],
    });
    expect(calls).toBe(1);
    expect(conversions).toBe(gate === "eligible" ? 1 : 0);
    expect(plan.report.classes).toEqual(expected);
  });

  it.each(["slab", "roof"] as const)("keeps a gable linked when a separate opening cuts the %s", (cut) => {
    const { roofs, slabs, linked, plan } = run(roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0 },
      { box: [0, 12_000, 4000, 8000], up: -1, eaves: 0 },
    ], 40, 2400, cut));
    expect(roofs).toHaveLength(0);
    expect(slabs).toHaveLength(0);
    expect(linked.some((s) => s.startsWith("Roofs:") && s.includes("opening"))).toBe(true);
    expect(plan.report.classes.reduce((sum, c) => sum + c.converted, 0)).toBe(0);
  });

  it("does not turn the readable part of an incomplete gable into a shed", () => {
    const file = roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0 },
      { box: [0, 12_000, 4000, 8000], up: -1, eaves: 0 },
    ]);
    for (const damaged of [
      file.replace(/IFCSLAB\('[^']*'/, "IFCSLAB($"),
      file.replace(/(IFCRELAGGREGATES\([^;]+,\()#\d+,/, "$1#999999,"),
      file.replace(/(IFCRELAGGREGATES\([^;]+,\()#\d+,/, "$1$,"),
      file.replace(/(IFCRELAGGREGATES\([^;]+,\()#\d+,(#\d+)/, "$1$2,$2"),
    ]) {
      expect(damaged).not.toBe(file);
      const { roofs, linked, plan } = run(damaged);
      expect(roofs).toHaveLength(0);
      expect(linked.some((s) => s.includes("incomplete or repeated parts"))).toBe(true);
      expect(plan.report.classes.reduce((sum, c) => sum + c.converted, 0)).toBe(0);
    }
  });

  it("one sloped plane comes in as a shed roof rising its way", () => {
    const { roofs, linked } = run(roofFile([{ box: [0, 6000, 0, 4000], up: 1, eaves: 300 }], 200));
    expect(linked).toEqual([]);
    const roof = asRoof(roofs[0] as BimElement);
    expect(roof).toMatchObject({ form: "shed", thicknessMm: 200, baseOffsetMm: 2700, slope: { directionDeg: 90, rise: RISE } });
    expect(box(roofs[0] as BimElement)).toEqual([0, 6000, 0, 4000]);
  });

  it("two planes that aren't one gable (eaves at different heights) come in as a shed roof each", () => {
    const { roofs, slabs, linked, plan } = run(roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0 },
      { box: [0, 12_000, 4000, 7000], up: -1, eaves: 250 },
    ]));
    expect(linked).toEqual([]);
    expect(slabs).toEqual([]);
    for (const roof of roofs) expect(roof).not.toHaveProperty("provenance.ifcPartGlobalIds");
    expect(roofs.map((r) => asRoof(r)?.form)).toEqual(["shed", "shed"]);
    expect(roofs.map((r) => asRoof(r)?.baseOffsetMm)).toEqual([2400, 2650]);
    expect(roofs.map((r) => asRoof(r)?.slope?.directionDeg)).toEqual([90, 270]);
    expect(plan.report.notes.some((n) => n.includes("each came in as a roof of its own"))).toBe(true);
  });

  it("a plate pushed square to its slope stays linked, and the slabs with it, saying why", () => {
    const { roofs, linked } = run(roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0, square: true },
      { box: [0, 12_000, 4000, 8000], up: -1, eaves: 0, square: true },
    ]));
    expect(roofs).toEqual([]);
    expect(linked).toContain("Roofs: a sloped plate of it has edges that aren't plumb (cut square to its slope), and a roof here has plumb edges");
    expect(linked.some((l) => l.endsWith("it isn't flat (sloped or shaped)"))).toBe(true);
  });

  it("does not turn a rafter into a roof plane just because it has a plate-shaped body", () => {
    const text = roofFile([{ box: [0, 150, 0, 4000], up: 1, eaves: 0 }], 200)
      .replace("IFCSLAB(", "IFCMEMBER(").replace(".ROOF.", ".RAFTER.");
    const { roofs, linked } = run(text);
    expect(roofs).toEqual([]);
    expect(linked).toContain("Roofs: a part it is made of isn't a slab");
  });

  it("a roof of flat slabs leaves them to come in as slabs, as before", () => {
    const { roofs, slabs, linked } = run(roofFile([{ box: [0, 6000, 0, 4000], up: 1, eaves: 0, flat: true }], 300));
    expect(roofs).toEqual([]);
    expect(slabs).toHaveLength(1);
    expect(linked).toEqual(["Roofs: its parts are flat, and come in on their own as slabs"]);
  });

  it("standalone sloped IfcSlab .ROOF. (6000x4000 rising 1:4, extruded 200 mm straight up) comes in as a shed roof", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const rise = 0.25;
    const c = 1 / Math.hypot(1, rise);
    const position = t.axis3([3000, 2000, 2400 + 2000 * rise], [0, -rise * c, c], [1, 0, 0]);
    const body = t.body([t.extrude(t.rect(6000, 4000 / c), 200, position, [0, rise * c, c])]);
    t.product("Level 1", "IFCSLAB", "Sloped roof slab", [0, 0, 0], body, ".ROOF.");
    const { plan, host, roofs, slabs, linked } = run(t.text());
    expect(linked).toEqual([]);
    expect(slabs).toEqual([]);
    expect(roofs).toHaveLength(1);
    const roof = asRoof(roofs[0] as BimElement);
    expect(roof).toMatchObject({ levelId: "L1", form: "shed", thicknessMm: 200, baseOffsetMm: 2400, slope: { directionDeg: 90, rise: 0.25 } });
    expect(roofs[0]?.partition?.discipline).toBe("architecture");
    expect(box(roofs[0] as BimElement)).toEqual([0, 6000, 0, 4000]);
    if (!roof) throw new Error("no roof");
    expect(roofFaceAt(roof, host.elements, { x: 3000, y: 0 })?.underside).toBeCloseTo(2400, 2);
    expect(roofFaceAt(roof, host.elements, { x: 3000, y: 4000 })?.underside).toBeCloseTo(3400, 2);
    expect(plan.report.classes.find((cls) => cls.classId === "arch.roof")).toMatchObject({ converted: 1, linked: [] });
  });

  it("standalone sloped IfcSlab .FLOOR. does not turn into a roof", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const rise = 0.25;
    const c = 1 / Math.hypot(1, rise);
    const position = t.axis3([3000, 2000, 2000 * rise], [0, -rise * c, c], [1, 0, 0]);
    const body = t.body([t.extrude(t.rect(6000, 4000 / c), 200, position, [0, rise * c, c])]);
    t.product("Level 1", "IFCSLAB", "Sloped floor", [0, 0, 0], body, ".FLOOR.");
    const { roofs } = run(t.text());
    expect(roofs).toEqual([]);
  });

  it("standalone sloped IfcSlab .ROOF. with several solids (layers) or separate opening stays linked", () => {
    const rise = 0.25;
    const c = 1 / Math.hypot(1, rise);
    const layer = (t: IfcText, z0: number, thick: number) =>
      t.extrude(t.rect(6000, 4000 / c), thick, t.axis3([3000, 2000, z0 + 2000 * rise], [0, -rise * c, c], [1, 0, 0]), [0, rise * c, c]);
    // Several stacked layers in one IfcSlab .ROOF.
    const layered = IfcText.start();
    layered.storey("Level 1", 0);
    layered.product("Level 1", "IFCSLAB", "Layered roof slab", [0, 0, 0], layered.body([layer(layered, 2400, 150), layer(layered, 2550, 50)]), ".ROOF.");
    const layeredRes = run(layered.text());
    expect(layeredRes.roofs).toEqual([]);
    expect(layeredRes.linked).toHaveLength(1);
    // Separate opening cut through a standalone sloped IfcSlab .ROOF.
    const cut = IfcText.start();
    cut.storey("Level 1", 0);
    const slabId = cut.product("Level 1", "IFCSLAB", "Cut roof slab", [0, 0, 0], cut.body([layer(cut, 2400, 200)]), ".ROOF.");
    const at = cut.place(cut.storeyPlacements.get("Level 1") ?? null, cut.axis3([3000, 2000, 2000]));
    const opening = cut.add("IFCOPENINGELEMENT", `${cut.guid()},$,'Skylight',$,$,#${at},#${cut.body([cut.extrude(cut.rect(800, 800), 2000)])},$,.OPENING.`);
    cut.add("IFCRELVOIDSELEMENT", `${cut.guid()},$,$,$,#${slabId},#${opening}`);
    const cutRes = run(cut.text());
    expect(cutRes.roofs).toEqual([]);
    expect(cutRes.linked).toHaveLength(1);
  });

  it("IfcRoof marked GABLE_ROOF and SHED_ROOF convert from aggregated parts and from own sloped body", () => {
    const gable = run(roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0 },
      { box: [0, 12_000, 4000, 8000], up: -1, eaves: 0 },
    ], 40, 2400, undefined, ".GABLE_ROOF."));
    expect(gable.linked).toEqual([]);
    expect(gable.roofs).toHaveLength(1);
    expect(asRoof(gable.roofs[0] as BimElement)).toMatchObject({ form: "gable", thicknessMm: 40, baseOffsetMm: 2400 });

    const shed = run(roofFile([{ box: [0, 6000, 0, 4000], up: 1, eaves: 300 }], 200, 2400, undefined, ".SHED_ROOF."));
    expect(shed.linked).toEqual([]);
    expect(shed.roofs).toHaveLength(1);
    expect(asRoof(shed.roofs[0] as BimElement)).toMatchObject({ form: "shed", thicknessMm: 200, baseOffsetMm: 2700 });

    // An IfcRoof carrying its own sloped body with .SHED_ROOF.
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const rise = 0.25;
    const c = 1 / Math.hypot(1, rise);
    const position = t.axis3([3000, 2000, 2400 + 2000 * rise], [0, -rise * c, c], [1, 0, 0]);
    const body = t.body([t.extrude(t.rect(6000, 4000 / c), 200, position, [0, rise * c, c])]);
    t.product("Level 1", "IFCROOF", "Own-body shed", [0, 0, 0], body, ".SHED_ROOF.");
    const own = run(t.text());
    expect(own.linked).toEqual([]);
    expect(own.roofs).toHaveLength(1);
    expect(asRoof(own.roofs[0] as BimElement)).toMatchObject({ form: "shed", thicknessMm: 200, baseOffsetMm: 2400, slope: { directionDeg: 90, rise: 0.25 } });
  });

  it.each([".NOTDEFINED.", ".HIP_ROOF."] as const)("four sloped IfcSlab .ROOF. parts forming a hip (%s) come in as one hip roof", (predefined) => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const storeyPlace = t.storeyPlacements.get("Level 1") ?? null;
    const roofPlace = t.place(storeyPlace, t.axis3([0, 0, 2400]));
    const roof = t.add("IFCROOF", `${t.guid()},$,'Hip roof',$,$,#${roofPlace},$,$,${predefined}`);
    const storey = t.storeys.get("Level 1");
    if (storey) t.contained.set(storey, [roof]);
    const rise = 0.5;
    const c = 1 / Math.hypot(1, rise);
    // 10000 x 8000 rectangle, ridge from (4000,4000) to (6000,4000) at +2000 mm above eaves (2400 -> 4400).
    const face = (pts3: readonly (readonly [number, number, number])[], normal: readonly [number, number, number], xAxis: readonly [number, number, number]) => {
      const origin = pts3[0]!;
      const yAxis: readonly [number, number, number] = [
        normal[1] * xAxis[2] - normal[2] * xAxis[1],
        normal[2] * xAxis[0] - normal[0] * xAxis[2],
        normal[0] * xAxis[1] - normal[1] * xAxis[0],
      ];
      const dot3 = (a: readonly [number, number, number], b: readonly [number, number, number]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const pts2 = pts3.map((p): readonly [number, number] => {
        const d: readonly [number, number, number] = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
        return [dot3(d, xAxis), dot3(d, yAxis)];
      });
      // Extrude straight up (0, 0, 1) expressed in the face's local frame (xAxis, yAxis, normal).
      const along: readonly [number, number, number] = [xAxis[2], yAxis[2], normal[2]];
      const body = t.body([t.extrude(t.polygon(pts2), 200, t.axis3(origin, normal, xAxis), along)]);
      const place = t.place(roofPlace, t.axis3([0, 0, 0]));
      return t.add("IFCSLAB", `${t.guid()},$,'Hip face',$,$,#${place},#${body},$,.ROOF.`);
    };
    const parts = [
      face([[0, 0, 0], [10_000, 0, 0], [6000, 4000, 2000], [4000, 4000, 2000]], [0, -rise * c, c], [1, 0, 0]),
      face([[10_000, 8000, 0], [0, 8000, 0], [4000, 4000, 2000], [6000, 4000, 2000]], [0, rise * c, c], [-1, 0, 0]),
      face([[0, 8000, 0], [0, 0, 0], [4000, 4000, 2000]], [-rise * c, 0, c], [0, -1, 0]),
      face([[10_000, 0, 0], [10_000, 8000, 0], [6000, 4000, 2000]], [rise * c, 0, c], [0, 1, 0]),
    ];
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${roof},(${parts.map((p) => `#${p}`).join(",")})`);
    const { plan, host, roofs, slabs, linked } = run(t.text());
    expect(linked).toEqual([]);
    expect(slabs).toEqual([]);
    expect(roofs).toHaveLength(1);
    const r = asRoof(roofs[0] as BimElement);
    expect(r).toMatchObject({ levelId: "L1", form: "hip", thicknessMm: 200, baseOffsetMm: 2400 });
    expect(r?.slope?.rise).toBeCloseTo(rise, 6);
    expect(box(roofs[0] as BimElement)).toEqual([0, 10_000, 0, 8000]);
    if (!r) throw new Error("no hip roof");
    expect(roofFaceAt(r, host.elements, { x: 5000, y: 0 })?.underside).toBeCloseTo(2400, 2);
    expect(roofFaceAt(r, host.elements, { x: 5000, y: 4000 })?.underside).toBeCloseTo(4400, 2);
    expect(plan.report.classes.reduce((s, cls) => s + cls.converted, 0)).toBe(5);
  });

  it("refuses an unsupported or mismatched IfcRoof predefined type with a clear reason", () => {
    const dome = IfcText.start();
    dome.storey("Level 1", 0);
    dome.product("Level 1", "IFCROOF", "Dome", [0, 0, 2400], dome.body([dome.extrude(dome.rect(4000, 4000), 200)]), ".DOME_ROOF.");
    const domeRes = run(dome.text());
    expect(domeRes.roofs).toEqual([]);
    expect(domeRes.linked).toEqual(["Roofs: the file calls it DOME_ROOF, and a roof here is flat, shed, gable or hip"]);

    const wrong = run(roofFile([
      { box: [0, 12_000, 0, 4000], up: 1, eaves: 0 },
      { box: [0, 12_000, 4000, 8000], up: -1, eaves: 0 },
    ], 40, 2400, undefined, ".SHED_ROOF."));
    expect(wrong.roofs).toEqual([]);
    expect(wrong.linked).toContain("Roofs: the file calls it SHED_ROOF, but its parts make a gable roof");
  });

  it("keeps an IfcRoof linked when a slab part is composed of several solids (layers)", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const storeyPlace = t.storeyPlacements.get("Level 1") ?? null;
    const roofPlace = t.place(storeyPlace, t.axis3([0, 0, 2400]));
    const roof = t.add("IFCROOF", `${t.guid()},$,'Layered roof',$,$,#${roofPlace},$,$,.GABLE_ROOF.`);
    const storey = t.storeys.get("Level 1");
    if (storey) t.contained.set(storey, [roof]);
    const c = 1 / Math.hypot(1, RISE);
    const makeLayeredPart = (y0: number, y1: number, up: 1 | -1) => {
      const mid = [6000, (y0 + y1) / 2, ((y1 - y0) / 2) * RISE] as const;
      const normal = [0, -up * RISE * c, c] as const;
      const along: readonly [number, number, number] = [0, up * RISE * c, c];
      const l1 = t.extrude(t.rect(12_000, (y1 - y0) / c), 150, t.axis3(mid, normal, [1, 0, 0]), along);
      const l2 = t.extrude(t.rect(12_000, (y1 - y0) / c), 50, t.axis3([mid[0], mid[1], mid[2] + 150], normal, [1, 0, 0]), along);
      const place = t.place(roofPlace, t.axis3([0, 0, 0]));
      return t.add("IFCSLAB", `${t.guid()},$,'Layered plane',$,$,#${place},#${t.body([l1, l2])},$,.ROOF.`);
    };
    const parts = [makeLayeredPart(0, 4000, 1), makeLayeredPart(4000, 8000, -1)];
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${roof},(${parts.map((p) => `#${p}`).join(",")})`);
    const { roofs, linked } = run(t.text());
    expect(roofs).toEqual([]);
    expect(linked).toContain("Roofs: a part it is made of is several solids (layers or pieces)");
  });

  it("reports honestly when a window (skylight) is hosted in an IfcRoof, not a wall", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const storeyPlace = t.storeyPlacements.get("Level 1") ?? null;
    const roofPlace = t.place(storeyPlace, t.axis3([0, 0, 2400]));
    const roof = t.add("IFCROOF", `${t.guid()},$,'Flat roof',$,$,#${roofPlace},$,$,.NOTDEFINED.`);
    const slabPlace = t.place(roofPlace, t.axis3([0, 0, 0]));
    const slab = t.add("IFCSLAB", `${t.guid()},$,'Roof slab',$,$,#${slabPlace},#${t.body([t.extrude(t.rect(6000, 4000), 200)])},$,.ROOF.`);
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${roof},(#${slab})`);
    const openPlace = t.place(roofPlace, t.axis3([2000, 2000, 0]));
    const opening = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Roof light opening',$,$,#${openPlace},#${t.body([t.extrude(t.rect(900, 900), 400)])},$,.OPENING.`);
    t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${roof},#${opening}`);
    const winPlace = t.place(openPlace, t.axis3([0, 0, 0]));
    const win = t.add("IFCWINDOW", `${t.guid()},$,'Skylight',$,$,#${winPlace},#${t.body([t.extrude(t.rect(900, 900), 100)])},$,900.,900.,$,$,$`);
    t.add("IFCRELFILLSELEMENT", `${t.guid()},$,$,$,#${opening},#${win}`);
    const storey = t.storeys.get("Level 1");
    if (storey) t.contained.set(storey, [roof, win]);
    const { linked } = run(t.text());
    expect(linked).toContain("Windows: the file puts it in a roof, not a wall");
  });
});
