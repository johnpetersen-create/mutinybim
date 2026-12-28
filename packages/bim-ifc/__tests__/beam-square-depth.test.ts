/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * A beam whose stated depth is square to it. Every reader of its body (section views, 3D, mesh export, clash, takeoff,
 * the load path and IFC) must give it the same vertical depth, whatever its section and slope, and a beam that doesn't
 * say so must keep the vertical depth it always had.
 */
import { asRevision, beamDepthScale, DEFAULT_SETTINGS, landImport, measureElement, type Beam, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { elementSolid } from "../../bim-kernel/src/drawing/solids";
import { extractExportScene } from "../../bim-kernel/src/export/mesh-scene";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { elementShape } from "@permitzip/bim-lint";
import { elementSolids } from "@permitzip/bim-viewer-3d";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { beamBodyOf } from "../../bim-pack-structural/src/frame";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

installFirstPartyAddOns();

const IN = 25.4;
const LEVEL_MM = 4000;
const RUN = 6000;
const PROJECT = { id: "5d0c8a14-2b7f-4c36-9e51-0a7d3f6b8c92", name: "Synthetic sloped beams" };
const READ = { sourceId: "rt", label: "Round trip", disciplines: ["architecture", "structure"] as const };

/** One beam of each kind of body. `depthMm` and `areaMm2` are the section's own, as stated. */
const SECTIONS = {
  "a 2x12": { create: { size: { widthMm: 1.5 * IN, depthMm: 11.25 * IN } }, depthMm: 11.25 * IN },
  "a W16X26": { create: { classId: "struct.beam_steel", values: { "struct.section": "W16X26" } }, depthMm: 15.7 * IN },
  "a precast tee": { create: { classId: "struct.beam_precast", values: { "struct.section": "12DT34" } }, depthMm: 34 * IN },
  "a precast tee with a blockout": {
    create: { classId: "struct.beam_precast", values: { "struct.section": "12DT34", "struct.blockouts": JSON.stringify([{ along: 3000, side: "left", length: 600, depth: 300 }]) } },
    depthMm: 34 * IN,
  },
  "an angle drawn as its own outline": {
    create: { sectionOutline: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 90 }, { x: 100, y: 90 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
    depthMm: 100,
  },
} as const;
const SLOPES = { level: 0, "4:12": 4 / 12, "12:12": 1 } as const;

function modelWith(section: keyof typeof SECTIONS, slope: number, measured: "square" | "vertical" | undefined, rollDeg?: number): { model: ModelState; beam: Beam } {
  const m = twoLevels("square-depth");
  const line = { kind: "line", start: { x: 0, y: 0 }, end: { x: RUN, y: 0 } } as const;
  m.ok({ type: "create_element", elementId: "b", levelId: "L2", kind: "beam", placement: line, ...SECTIONS[section].create, endOffsetMm: RUN * slope, ...(measured ? { depthMeasured: measured } : {}) });
  if (rollDeg !== undefined) m.ok({ type: "set_element_placement", elementId: "b", placement: { ...line, levelId: "L2", startOffsetMm: 0, endOffsetMm: RUN * slope, lateral: "center", vertical: "top", rollDeg } });
  return { model: m.head, beam: beamOf(m.head) };
}

function beamOf(model: ModelState): Beam {
  const found = Object.values(model.elements).filter((el): el is Beam => el.kind === "beam");
  const [beam] = found;
  if (!beam || found.length !== 1) throw new Error(`expected one beam, found ${found.length}`);
  return beam;
}

const span = (z: readonly number[]) => Math.max(...z) - Math.min(...z);
/** The enclosed volume of a closed triangle mesh. */
function meshVolume(p: ArrayLike<number>, indices: ArrayLike<number>): number {
  let six = 0;
  const at = (i: number) => [p[3 * i] ?? NaN, p[3 * i + 1] ?? NaN, p[3 * i + 2] ?? NaN] as const;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [at(indices[i] ?? NaN), at(indices[i + 1] ?? NaN), at(indices[i + 2] ?? NaN)];
    six += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return Math.abs(six) / 6;
}

/** How tall each reader makes the beam's body, top held, less the rise: its vertical depth. */
function verticalDepths(model: ModelState, beam: Beam, rise: number): Record<string, number> {
  const cut = elementSolid(model, beam, LEVEL_MM);
  const cutZ = cut?.mesh ? Array.from(cut.mesh.positions).filter((_, i) => i % 3 === 2) : (cut?.pieces ?? []).flatMap((piece) => [...piece.r0, ...piece.r1].map((q) => q.z));
  const shownZ = elementSolids(beam, undefined, model).flatMap((s) => {
    const mesh = s.mesh ? Array.from(s.mesh.positions).filter((_, i) => i % 3 === 1) : [-s.size[1] / 2, s.size[1] / 2];
    return mesh.map((y) => (y + s.center[1]) * 1000);
  });
  const scene = extractExportScene(model, { kind: "model" }).boundsMm;
  const clash = elementShape(model.elements, beam, () => null);
  const clashZ = (clash?.pieces() ?? []).flatMap((piece) => piece.points.map((q) => q.z));
  const body = beamBodyOf(model.elements, beam, { startOffsetMm: 0, endOffsetMm: rise, vertical: "top" }, LEVEL_MM);
  const file = readIfcSource(exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" }).text, { ...READ, disciplines: [...READ.disciplines] });
  const product = file.products.find((p) => p.entity === "IfcBeam");
  const bounds = product?.geometry.bounds;
  return {
    "section view": span(cutZ) - rise,
    "3D view": span(shownZ) - rise,
    "mesh export": scene ? scene.max[2] - scene.min[2] - rise : NaN,
    clash: span(clashZ) - rise,
    "clash box": clash ? clash.box.max.z - clash.box.min.z - rise : NaN,
    "load path": body.dropMm ?? NaN,
    IFC: bounds ? bounds.max.z - bounds.min.z - rise : NaN,
  };
}

describe.each(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[])("%s", (section) => {
  describe.each(Object.entries(SLOPES))("at %s", (_name, slope) => {
    it.each(["square", "vertical", undefined] as const)("has one vertical depth in every reader when its depth is measured %s", (measured) => {
      const { model, beam } = modelWith(section, slope, measured);
      const want = SECTIONS[section].depthMm * (measured === "square" ? Math.hypot(1, slope) : 1);
      for (const [reader, got] of Object.entries(verticalDepths(model, beam, RUN * slope))) expect({ reader, off: Math.abs(got - want) < 0.05, got, want }).toMatchObject({ off: true });
      // Its top stays on its line: only the underside moves.
      expect(elementShape(model.elements, beam, () => null)?.box.max.z).toBeCloseTo(LEVEL_MM + RUN * slope, 3);
    });

    it("is measured by its length along the slope once its depth is square to it", () => {
      const sloped = RUN * Math.hypot(1, slope) / 1000;
      const volume = (measured: "square" | "vertical") => {
        const { model, beam } = modelWith(section, slope, measured);
        return measureElement(model.elements, beam)?.values ?? {};
      };
      const [square, vertical] = [volume("square"), volume("vertical")];
      expect(square["qto.length"]).toBeCloseTo(sloped, 6);
      expect(square["qto.volume"]).toBeGreaterThan(0);
      if (section === "a W16X26") {
        // A rolled shape's weight per foot is the catalogue's, over its length on the slope, whichever way its depth is measured.
        expect(square).toEqual(vertical);
        expect((square["qto.mass"] ?? 0) / sloped).toBeCloseTo(38.69, 1);
      } else {
        expect((square["qto.volume"] ?? 0) / (vertical["qto.volume"] ?? 1)).toBeCloseTo(Math.hypot(1, slope), 9);
        // The takeoff is the drawn body's own volume.
        const { model, beam } = modelWith(section, slope, "square");
        const solid = elementSolid(model, beam, LEVEL_MM);
        if (solid?.mesh) expect(square["qto.volume"]).toBeCloseTo(meshVolume(solid.mesh.positions, solid.mesh.indices) / 1e9, 6);
      }
    });
  });
});

it("keeps a rolled shape's flange width and web thickness, and makes the flange as thick square to the slope as its catalogue says", () => {
  const { model, beam } = modelWith("a W16X26", 1, "square");
  const pieces = elementShape(model.elements, beam, () => null)?.pieces() ?? [];
  expect(pieces).toHaveLength(3);
  const size = pieces.map(({ points }) => ({ wide: span(points.map((q) => q.y)) / IN, tall: (span(points.map((q) => q.z)) - RUN) / IN }));
  const [top, web] = size;
  expect(top?.wide).toBeCloseTo(5.5, 3);
  expect((top?.tall ?? 0) / Math.SQRT2).toBeCloseTo(0.345, 3);
  expect(web?.wide).toBeCloseTo(0.25, 3);
});

it("deepens a rolled beam before it is turned, the same in clash and IFC", () => {
  const { model, beam } = modelWith("a 2x12", 4 / 12, "square", 90);
  const box = elementShape(model.elements, beam, () => null)?.box;
  // On its side, the depth across the beam in plan is the stated one, square to it.
  expect(span([box?.min.y ?? NaN, box?.max.y ?? NaN])).toBeCloseTo(11.25 * IN, 3);
  const file = readIfcSource(exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" }).text, { ...READ, disciplines: [...READ.disciplines] });
  const bounds = file.products.find((p) => p.entity === "IfcBeam")?.geometry.bounds;
  for (const axis of ["x", "y"] as const) {
    expect(bounds?.min[axis]).toBeCloseTo(box?.min[axis] ?? NaN, 3);
    expect(bounds?.max[axis]).toBeCloseTo(box?.max[axis] ?? NaN, 3);
  }
});

describe("our own IFC file, read back", () => {
  const empty = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const readBack = (model: ModelState, edit = (text: string) => text) => {
    const text = edit(exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" }).text);
    const back = importIfc(text, { model: empty(), referenceId: "ref", sourceKey: "rt", ...READ, disciplines: [...READ.disciplines] });
    return { text, back, after: landImport(empty(), back.records).model };
  };
  const boxOf = (model: ModelState, el: BimElement) => elementShape(model.elements, el, () => null)?.box;

  it.each([["4:12", 4 / 12, undefined], ["12:12", 1, undefined], ["4:12, falling", -4 / 12, undefined], ["4:12, rolled 30°", 4 / 12, 30], ["level", 0, undefined]] as const)("gives a 2x12 at %s its stated size and the same body", (_name, slope, roll) => {
    const { model, beam } = modelWith("a 2x12", slope, "square", roll);
    const { text, after } = readBack(model);
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('DepthMeasured',$,IFCLABEL('SquareToMember')");
    const got = beamOf(after);
    expect(got.depthMeasured).toBe("square");
    if (slope !== 0) expect(got.depthMm).toBe(11.25 * IN);
    expect(got.widthMm).toBeCloseTo(1.5 * IN, 1);
    const [want, box] = [boxOf(model, beam), boxOf(after, got)];
    for (const axis of ["x", "y", "z"] as const) {
      expect(Math.abs((box?.min[axis] ?? NaN) - (want?.min[axis] ?? NaN))).toBeLessThan(0.11);
      expect(Math.abs((box?.max[axis] ?? NaN) - (want?.max[axis] ?? NaN))).toBeLessThan(0.11);
    }
  });

  it("keeps a sloped beam linked when its stated depth doesn't make the body in the file, or isn't one", () => {
    const { model } = modelWith("a 2x12", 4 / 12, "square");
    for (const edit of [
      (text: string) => text.replace(/('StatedDepth',\$,IFC\w+\()([\d.]+)/, (_, head: string, n: string) => `${head}${Number(n) + 5}`),
      (text: string) => text.replace("'SquareToMember'", "'Sideways'"),
    ]) {
      const { text, back } = readBack(model, edit);
      expect(text).not.toBe(exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" }).text);
      expect(back.records.some((el) => el.kind === "beam")).toBe(false);
    }
  });
});

it("agrees with the kernel's ratio", () => {
  expect(beamDepthScale(modelWith("a 2x12", 4 / 12, "square").beam)).toBeCloseTo(1.0540925533894598, 12);
});
