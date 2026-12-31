/**
 * @jest-environment node
 *
 * A level beam keeps its height through an IFC round trip (#258, PR #282
 * review). Once a level beam's body was swept along the beam, the importer
 * took it as a beam, but wrote only its plan line: no placement, so its
 * offsets above the storey read 0 and its alignment `top`. A top-aligned beam
 * 1,000 mm above its storey came back 1,000 mm lower, and a centre- or
 * bottom-aligned one moved too. The importer now places the beam from the
 * sweep's height above its storey, and the exporter states which face of the
 * section the beam's line is (`MutinyBIM_Placement.Vertical`) so the
 * alignment comes back as well. A file that doesn't say is placed by the top
 * of its section; a section turned about the beam's own length stays linked.
 *
 * Its section came back as a name only: the importer didn't read the add-ons'
 * parameters (`struct.section` in `MutinyBIM_Structural`), so a steel beam
 * landed with the 400 mm fallback body, up to 90 mm off at the bottom on the
 * showcase. It now reads them. A beam with an unknown section or a verified
 * depth different from the file's stays linked.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, elementTypeValue, elementsAabb, landImport, measureElement, planIfcImport, quantityValues, type Beam, type BimElement, type ImportProduct, type ImportSource, type Level, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { showcaseBeamInventory } from "./showcase-beams-support";

const PROJECT = { id: "6c1f0a52-7d3e-4b89-9a60-1e2d3c4b5a69", name: "Synthetic beam heights" };
const READ = { sourceId: "rt", label: "Round trip", disciplines: ["architecture", "structure"] } as const;
const emptyModel = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

type Vertical = "top" | "center" | "bottom";

/** On Level 2 (4 m): level steel beams at the given offsets and alignments, and one with no class (the kernel's own body). */
function framing(): ModelState {
  const m = twoLevels("beam-height-round-trip");
  const beam = (id: string, y: number, offsetMm: number, vertical: Vertical, steel = true, section = "W16x26") => {
    const start = { x: 0, y };
    const end = { x: 6000, y };
    m.ok({ type: "create_element", elementId: id, levelId: "L2", kind: "beam", ...(steel ? { classId: "struct.beam_steel", values: { "struct.section": section, mark: id.toUpperCase() } } : {}), label: section, placement: { kind: "line", start, end } });
    m.ok({ type: "set_element_placement", elementId: id, placement: { kind: "line", levelId: "L2", start, end, startOffsetMm: offsetMm, endOffsetMm: offsetMm, lateral: "center", vertical } });
  };
  beam("top1000", 0, 1000, "top");
  beam("centre750", 2000, 750, "center");
  beam("bottom-300", 4000, -300, "bottom");
  beam("plain500", 6000, 500, "top", false);
  beam("w12", 8000, 0, "top", true, "W12x26");
  return m.head;
}

const beamOf = (m: ModelState, id: string): Beam => {
  const el = m.elements[id];
  if (el?.kind !== "beam") throw new Error(`no beam ${id}`);
  return el;
};

function levelOf(m: ModelState, el: Beam): Level {
  const p = el.placement?.kind === "line" ? el.placement : null;
  const level = p ? m.elements[p.levelId] : undefined;
  if (level?.kind !== "level") throw new Error(`${el.id} has no level`);
  return level;
}

/** Each end of the beam's line in 3D, above project zero, and which face of the section the line is. */
function line3d(m: ModelState, el: Beam) {
  const p = el.placement?.kind === "line" ? el.placement : null;
  const floor = p ? levelOf(m, el).elevationMm : 0;
  return {
    start: { ...el.start, z: floor + (p?.startOffsetMm ?? 0) },
    end: { ...el.end, z: floor + (p?.endOffsetMm ?? 0) },
    vertical: p?.vertical ?? "top",
  };
}

/** The bottom and top of the beam's body as the 3D view draws it, above project zero. */
function bodyHeights(m: ModelState, el: Beam): { readonly bottom: number; readonly top: number } {
  const box = elementsAabb(m, [el.id]);
  if (!box) throw new Error(`${el.id} has no body`);
  return { bottom: box.min.z, top: box.max.z };
}

function exported(model: ModelState): string {
  return exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" }).text;
}

/** Imports the file and lands what comes in; each original beam's landed copy, by its id. */
function landed(model: ModelState, text: string) {
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" });
  const back = importIfc(text, { model: emptyModel(), referenceId: "ref", sourceKey: "rt", ...READ });
  const after = landImport(emptyModel(), back.records).model;
  const byGuid = new Map<string, BimElement>();
  for (const r of Object.values(after.elements)) if ("provenance" in r && r.provenance?.ifcGlobalId) byGuid.set(r.provenance.ifcGlobalId, r);
  return { back, after, isLinked: (id: string) => !byGuid.has(out.report.globalIds[id] ?? ""), of: (id: string) => beamOf(after, byGuid.get(out.report.globalIds[id] ?? "")?.id ?? "") };
}

describe("a level beam keeps its height through an IFC round trip (#258)", () => {
  const model = framing();

  it.each(["top1000", "centre750", "bottom-300", "plain500"])("lands %s at the same 3D line, with the same alignment", (id) => {
    const { after, of } = landed(model, exported(model));
    const before = beamOf(model, id);
    const got = line3d(after, of(id));
    const want = line3d(model, before);
    expect(got.vertical).toBe(want.vertical);
    for (const end of ["start", "end"] as const) {
      expect(got[end].x).toBeCloseTo(want[end].x, 1);
      expect(got[end].y).toBeCloseTo(want[end].y, 1);
      expect(got[end].z).toBeCloseTo(want[end].z, 1);
    }
  });

  it.each(["top1000", "centre750", "bottom-300", "plain500", "w12"])("draws %s's body at the same heights after landing, with the same section", (id) => {
    const { after, of } = landed(model, exported(model));
    const got = of(id);
    const before = beamOf(model, id);
    expect(Math.abs(bodyHeights(after, got).top - bodyHeights(model, before).top)).toBeLessThan(1);
    expect(Math.abs(bodyHeights(after, got).bottom - bodyHeights(model, before).bottom)).toBeLessThan(1);
    expect(elementTypeValue(after.elements, got, "struct.section")).toBe(elementTypeValue(model.elements, before, "struct.section"));
  });

  it("places a beam whose file doesn't say its alignment by the top of its section", () => {
    // As another tool writes it: no MutinyBIM placement set.
    const text = exported(model).replace(/IFCPROPERTYSINGLEVALUE\('Vertical'/g, "IFCPROPERTYSINGLEVALUE('Unread'");
    const { after, of } = landed(model, text);
    const got = of("centre750");
    expect(line3d(after, got).vertical).toBe("top");
    const want = bodyHeights(model, beamOf(model, "centre750"));
    expect(line3d(after, got).start.z).toBeCloseTo(want.top, 1);
    expect(Math.abs(bodyHeights(after, got).top - want.top)).toBeLessThan(1);
    expect(Math.abs(bodyHeights(after, got).bottom - want.bottom)).toBeLessThan(1);
  });

  it.each(["X12x99", "W16x26"])("keeps a beam whose section is labelled %s on the linked model, and says why", (section) => {
    // Keep the W12x26 corners. Both unknown and incorrectly named profiles fail before depth comparison.
    const original = exported(model);
    const text = original.replace(/IFCLABEL\('W12x26'\)/g, `IFCLABEL('${section}')`);
    expect(text).not.toBe(original);
    const { back, after } = landed(model, text);
    const line = back.report.classes.find((c) => c.label === "Steel beams");
    expect(line?.converted).toBe(3);
    expect(line?.linked).toEqual([{ reason: "its drawn section does not match the stated catalogue profile", count: 1 }]);
    // The other three steel beams and the plain beam still land.
    expect(Object.values(after.elements).filter((e) => e.kind === "beam")).toHaveLength(4);
  });

  it.each([
    ["X12x99", "this model cannot verify its section depth"],
    ["W16x26", `its section would be 1'-3 11/16" deep here instead of 1'-0 3/16"`],
  ])("checks the depth of a legacy rectangular steel sweep marked %s", (section, reason) => {
    const source = readIfcSource(exported(model).replace(/IFCLABEL\('W12x26'\)/g, `IFCLABEL('${section}')`), READ);
    // Older files carried the name and swept rectangle without an exact catalogue outline.
    const base = [{ x: 0, y: 7925, z: 3690 }, { x: 0, y: 8075, z: 3690 }, { x: 0, y: 8075, z: 4000 }, { x: 0, y: 7925, z: 4000 }];
    const products = source.products.map((p): ImportProduct => p.entity === "IfcBeam" && p.tag === "W12"
      ? { ...p, catalogueProfile: false, geometry: { ...p.geometry, extrusions: [{ base, along: { x: 6000, y: 0, z: 0 } }] } }
      : p);
    const plan = planIfcImport({ ...source, products }, { model: emptyModel(), referenceId: "ref", sourceKey: "rt" });
    const line = plan.report.classes.find((c) => c.label === "Steel beams");
    expect(line?.converted).toBe(3);
    expect(line?.linked).toEqual([{ reason, count: 1 }]);
  });

  it("keeps a beam whose section is turned about its own length on the linked model, and says why", () => {
    const source = readIfcSource(exported(model), READ);
    // Turn the top1000 beam's section 30 degrees about its axis (along x): its profile's points rotate in y and z.
    const turned = source.products.map((p): ImportProduct => {
      if (p.entity !== "IfcBeam" || p.tag !== "TOP1000") return p;
      const [only] = p.geometry.extrusions;
      if (!only) throw new Error("no body");
      const n = only.base.length;
      const c = { y: only.base.reduce((s, q) => s + q.y, 0) / n, z: only.base.reduce((s, q) => s + q.z, 0) / n };
      const cos = Math.cos(Math.PI / 6);
      const sin = Math.sin(Math.PI / 6);
      const base = only.base.map((q) => ({ x: q.x, y: c.y + (q.y - c.y) * cos - (q.z - c.z) * sin, z: c.z + (q.y - c.y) * sin + (q.z - c.z) * cos }));
      return { ...p, geometry: { ...p.geometry, extrusions: [{ ...only, base }] } };
    });
    expect(turned).not.toEqual(source.products);
    const plan = planIfcImport({ ...source, products: turned } satisfies ImportSource, { model: emptyModel(), referenceId: "ref", sourceKey: "rt" });
    const line = plan.report.classes.find((c) => c.label === "Steel beams");
    expect(line?.converted).toBe(3);
    expect(line?.linked).toEqual([{ reason: "its drawn section does not match the stated catalogue profile", count: 1 }]);
  });

  it("rounds the 9 1/4 inch eave depth consistently on either axis without changing a smaller depth", () => {
    const log = twoLevels("beam-section-half-tenth");
    for (const [id, depthMm, x, y] of [["east", 234.95, 5000, 0], ["north", 234.95, 0, 5000], ["below", 234.949, -5000, 0]] as const) {
      log.ok({
        type: "create_element", elementId: id, levelId: "L1", kind: "beam",
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x, y } },
        size: { widthMm: 139.7, depthMm },
      });
    }
    const { of } = landed(log.head, exported(log.head));
    expect([of("east").depthMm, of("north").depthMm, of("below").depthMm]).toEqual([235, 235, 234.9]);
  });

  it("lands each level showcase beam (including unblocked precast members) at its original heights and keeps sloped and blocked-out beams linked", () => {
    const showcase = createShowcaseDemoModel("beam-height-showcase");
    // Showcase has 16 classed precast beams (#1217): 10 level unblocked members round-trip natively;
    // 4 sloped ramp precast members stay linked ("it slopes"); 2 blocked-out S-603 tees stay linked ("its shape is a mesh").
    const allBeams = Object.values(showcase.elements).filter((e): e is Beam => e.kind === "beam");
    const originals = allBeams.filter((e) => e.classId !== "struct.beam_precast");
    const precast = allBeams.filter((e) => e.classId === "struct.beam_precast");
    const blockedOutPrecast = precast.filter((b) => b.id === "s603-dt-a" || b.id === "s603-dt-b");
    const slopedPrecast = precast.filter((b) => b.id.startsWith("ramp-"));
    const levelPrecast = precast.filter((b) => !blockedOutPrecast.includes(b) && !slopedPrecast.includes(b));
    // S-503's two RB24/16 tie beams are plain beams whose type names the section; they come back as precast beams.
    const { steelCount, moved, stretched, connectivity, shell, feedback, plates, rafters, bay, eave, envelopes, timber, statedBay } = showcaseBeamInventory(originals);
    const { back, after, of, isLinked } = landed(showcase, exported(showcase));
    expect(back.report.classes.find((c) => c.label === "Steel beams")).toMatchObject({ converted: steelCount, linked: [] });
    expect(back.report.classes.find((c) => c.label === "Precast concrete beams")).toMatchObject({
      converted: levelPrecast.length + 2,
      linked: [
        { reason: "it slopes", count: slopedPrecast.length },
        { reason: "its shape is a mesh", count: blockedOutPrecast.length },
      ],
    });
    // The plain sloped edge and the two wood rafters have no declared precast section.
    expect(back.report.classes.find((c) => c.label === "Beams")).toMatchObject({ linked: [{ reason: "it slopes", count: 3 }] });
    for (const before of [...slopedPrecast, ...blockedOutPrecast]) expect(isLinked(before.id)).toBe(true);
    for (const before of [...originals, ...levelPrecast]) {
      if (rafters.includes(before)) {
        const { start, end } = line3d(showcase, before);
        expect(end.z - start.z).toBeCloseTo((end.y - start.y) / 3, 3);
        expect(isLinked(before.id)).toBe(true);
        continue;
      }
      if (before.id === "pc-edge") {
        const edge = line3d(showcase, before);
        expect(edge.end.z - edge.start.z).toBe(-305);
        expect(isLinked(before.id)).toBe(true);
        continue;
      }
      const got = of(before.id);
      if (stretched.includes(before) || moved.includes(before)) {
        const want = line3d(showcase, before);
        const actual = line3d(after, got);
        const girder = moved.includes(before) || before.id === "s522-girder";
        if (before.id === "s522-joist-short") {
          // At 30° the 305 mm section occupies 340.1 mm vertically.
          expect(got.placement).toMatchObject({ kind: "line", rollDeg: 30 });
        }
        expect([got.widthMm, got.depthMm]).toEqual(girder ? [305, 610] : [152, 305]);
        expect(Math.hypot(got.end.x - got.start.x, got.end.y - got.start.y)).toBeCloseTo((before.id === "s522-girder" ? 24 : 20) * 304.8, 1);
        if (moved.includes(before)) expect(actual.start.z).toBeCloseTo(10 * 304.8, 1);
        expect(actual.vertical).toBe(want.vertical);
        for (const end of ["start", "end"] as const) {
          expect(actual[end].x).toBeCloseTo(want[end].x, 1);
          expect(actual[end].y).toBeCloseTo(want[end].y, 1);
          expect(actual[end].z).toBeCloseTo(want[end].z, 1);
        }
      }
      if (connectivity.includes(before)) {
        // The bay's beams are 6 x 16 in. and its girt is 6 x 8 in.
        expect([got.widthMm, got.depthMm]).toEqual(before.id === "st-girt-1" ? [152, 203] : [152, 406]);
        expect(line3d(after, got)).toEqual(line3d(showcase, before));
      }
      if (plates.includes(before)) {
        expect([got.widthMm, got.depthMm]).toEqual([88.9, 38.1]);
        const actual = line3d(after, got);
        const expected = line3d(showcase, before);
        for (const end of ["start", "end"] as const) {
          // The plate starts on a half-tenth in plan. Verify the exact imported tenth, including ties.
          for (const axis of ["x", "y", "z"] as const) expect(actual[end][axis]).toBe(Math.round(expected[end][axis] * 10) / 10);
        }
      }
      if (envelopes.includes(before)) {
        expect(got.classId).toBe("struct.steel_joist");
        for (const key of ["struct.joist_total", "struct.joist_live"]) {
          expect(got.values?.[key]).toBeCloseTo(Number(before.values?.[key]), 3);
        }
      }
      if (shell.includes(before) || feedback.includes(before) || envelopes.includes(before)) {
        expect([got.widthMm, got.depthMm]).toEqual([before.widthMm, before.depthMm]);
        expect(line3d(after, got)).toEqual(line3d(showcase, before));
      }
      if (statedBay.includes(before)) {
        expect(got.values?.["struct.section_definition"]).toBe(before.values?.["struct.section_definition"]);
        expect(got.sectionOutline).toBeUndefined();
      }
      if (bay.includes(before)) {
        expect(got.widthMm).toBe(before.widthMm);
        expect(got.depthMm).toBe(before.depthMm);
      }
      if (eave.includes(before)) {
        expect(got.widthMm).toBe(139.7);
        // A 9 1/4 inch beam lands on the half-tenth boundary of the IFC importer.
        expect(got.depthMm).toBe(235);
      }
      if (timber.includes(before)) {
        // 7 1/2 x 11 1/4 in. is 190.5 x 285.75 mm, and the importer keeps sizes to 0.1 mm.
        expect([got.widthMm, got.depthMm]).toEqual([190.5, 285.8]);
      }
      if (before.id.startsWith("s501-tb")) {
        // Plain tie beams return as catalogue precast beams. Verify placement as well as both body heights.
        expect(got.placement).toMatchObject({ kind: "line", startOffsetMm: expect.closeTo(3 * 304.8, 3), endOffsetMm: expect.closeTo(3 * 304.8, 3) });
        expect(elementTypeValue(after.elements, got, "struct.section")).toBe("RB24/16");
      }
      if (levelPrecast.includes(before)) {
        expect(got.classId).toBe("struct.beam_precast");
        expect(got.sectionOutline).toBeUndefined();
        const actual = line3d(after, got);
        const want = line3d(showcase, before);
        expect(actual.vertical).toBe(want.vertical);
        for (const end of ["start", "end"] as const) {
          for (const axis of ["x", "y", "z"] as const) expect(Math.abs(actual[end][axis] - want[end][axis])).toBeLessThan(1);
        }
      }
      expect(elementTypeValue(after.elements, got, "struct.section")).toBe(elementTypeValue(showcase.elements, before, "struct.section"));
      expect(Math.abs(bodyHeights(after, got).top - bodyHeights(showcase, before).top)).toBeLessThan(1);
      expect(Math.abs(bodyHeights(after, got).bottom - bodyHeights(showcase, before).bottom)).toBeLessThan(1);
    }
  }, 120_000);
});

describe("sloped beam IFC geometry", () => {
  it.each([900, -900, 0])("keeps both ends plumb and the full vertical depth with a rise of %i mm", rise => {
    const m = twoLevels("plumb-beam");
    m.ok({
      type: "create_element", elementId: "ramp", levelId: "L2", kind: "beam",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 18000, y: 0 } },
      size: { widthMm: 300, depthMm: 760 }, baseOffsetMm: 100, endOffsetMm: 100 + rise,
    });
    const source = readIfcSource(exported(m.head), READ);
    const beam = source.products.find(p => p.entity === "IfcBeam")!;
    const extrusion = beam.geometry.extrusions[0]!;
    expect(extrusion.base).toHaveLength(4);
    for (const q of extrusion.base) {
      expect(q.x).toBeCloseTo(0, 3);
      expect(q.x + extrusion.along.x).toBeCloseTo(18000, 3);
      expect(Math.abs(q.y)).toBeCloseTo(150, 3);
    }
    // Level 2 is at 4000 mm. The 760 mm plumb section hangs below the 4100 mm top.
    const z = extrusion.base.map(q => q.z);
    expect(Math.min(...z)).toBeCloseTo(3340, 3);
    expect(Math.max(...z)).toBeCloseTo(4100, 3);
    expect(extrusion.along.z).toBeCloseTo(rise, 3);
  });
});

it("keeps a stated joist and girder as coordination envelopes after IFC import", () => {
  installFirstPartyAddOns();
  const log = twoLevels("joist-envelopes");
  const cases = [
    { id: "J", role: "struct.steel_joist", key: "struct.joist", value: 3500, unit: "N/m", y: 0 },
    { id: "JG", role: "struct.joist_girder", key: "struct.panel", value: 22000, unit: "N", y: 2000 },
  ] as const;
  for (const { id, role, key, value, unit, y } of cases) {
    log.ok({
      type: "create_element", elementId: id, levelId: "L2", kind: "beam", classId: role,
      placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } },
      size: { widthMm: 150, depthMm: 600 },
      values: { mark: id, ...quantityValues(key + "_total", value, unit), ...quantityValues(key + "_live", 0, unit) },
    });
  }
  const file = exported(log.head);
  const { after, of } = landed(log.head, file);
  for (const { id, role, key, value } of cases) {
    const got = of(id);
    expect(got).toMatchObject({ classId: role, widthMm: 150, depthMm: 600, values: { [key + "_total"]: value, [key + "_live"]: 0 } });
    expect(measureElement(after.elements, got)?.values).toEqual({ "qto.length": 6, "qto.count": 1 });
  }
  // A mismatched measure or an explicit length unit cannot supply a load.
  const length = file.match(/(#\d+)=IFCSIUNIT\(\*,\.LENGTHUNIT\./)?.[1];
  expect(length).toBeDefined();
  const malformed = file.replace("IFCLINEARFORCEMEASURE(3500.)", "IFCFORCEMEASURE(3500.)")
    .replace("IFCFORCEMEASURE(22000.),$", "IFCFORCEMEASURE(22000.)," + length);
  const invalid = landed(log.head, malformed);
  expect(invalid.of("J").values?.["struct.joist_total"]).toBeUndefined();
  expect(invalid.of("JG").values?.["struct.panel_total"]).toBeUndefined();
  expect(invalid.of("J").values?.["struct.joist_live"]).toBe(0);
});
