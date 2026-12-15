/**
 * @jest-environment node
 *
 * Wave 9 (#835.2): Trade-neutral `DETAIL_ASSEMBLY_POINT` & `detailAssemblyCommands`.
 * Verifies:
 * - Multiple non-mechanical trade packs contribute assemblies through `kernel.detail_assembly` v1.
 * - `detailAssemblies(filter)` and `detailAssemblyById(id)` query the active pack set cleanly.
 * - `detailAssemblyCommands` expands deterministically with origin, uniform scale, and rotation
 *   (including non-orthogonal rectangle rotation into closed polylines) and executes cleanly
 *   through `commandSchema.parse` + `executeCommand` into a real detail view.
 * - `LIBRARY_ROW_SECTIONS` exposes `specSheets`, `detailAssemblies`, and `standardLegends`.
 */
import {
  DEFAULT_SETTINGS,
  LIBRARY_ROW_SECTIONS,
  asRevision,
  commandSchema,
  executeCommand,
  type DrawingItem,
  type ModelState,
} from "../src";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";
import {
  DETAIL_ASSEMBLY_POINT,
  detailAssemblies,
  detailAssemblyById,
  detailAssemblyCommands,
  type DetailAssemblyDef,
} from "../src/annotation/detail-assemblies";

function emptyModel(): ModelState {
  return {
    modelId: "wave9-detail-assemblies-835",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function run(model: ModelState, command: Record<string, unknown> & { readonly type: string }): ModelState {
  const res = executeCommand(model, commandSchema.parse(command));
  if (!res.ok) throw new Error("error" in res ? res.error.message : "command failed");
  return { ...res.model, revision: asRevision(model.revision + 1) };
}

const SYNTHETIC_ACOUSTICS_ASSEMBLY: DetailAssemblyDef = {
  id: "acoustics.baffle_suspension",
  name: "Suspended Acoustic Baffle Detail",
  discipline: "acoustics",
  category: "ceilings",
  description: "Overhead slab anchor with twin suspension wires and suspended acoustic baffle.",
  standardRef: "ASTM E1264",
  defaultScale: 10,
  widthMm: 600,
  heightMm: 500,
  items: [
    {
      id: "slab",
      kind: "region",
      points: [{ x: 0, y: 400 }, { x: 600, y: 400 }, { x: 600, y: 500 }, { x: 0, y: 500 }],
      fill: { pattern: "concrete", spacingMm: 2.5 },
      lineStyle: { weight: "wide" },
    },
    {
      id: "wire-l",
      kind: "line",
      points: [{ x: 150, y: 150 }, { x: 150, y: 400 }],
      lineStyle: { weight: "thin", pattern: "dashed" },
    },
    {
      id: "baffle",
      kind: "rect",
      points: [{ x: 100, y: 50 }, { x: 500, y: 150 }],
      lineStyle: { weight: "wide" },
    },
    {
      id: "insul",
      kind: "batt",
      points: [{ x: 100, y: 100 }, { x: 500, y: 100 }],
      batt: { thicknessMm: 50 },
    },
    {
      id: "anchor",
      kind: "component",
      at: { x: 150, y: 390 },
      component: { symbolId: "concrete_anchor", widthMm: 40, heightMm: 100, rotationDeg: 0 },
    },
    {
      id: "callout",
      kind: "text_note",
      at: { x: 520, y: 260 },
      width: 50,
      text: "NRC 0.85 ACOUSTIC BAFFLE",
      leader: { x: 480, y: 120 },
    },
  ],
};

const SYNTHETIC_CIVIL_ASSEMBLY: DetailAssemblyDef = {
  id: "civil.curb_inlet_section",
  name: "Storm Curb Inlet Frame Section",
  discipline: "civil",
  category: "drainage_structures",
  description: "Precast concrete throat and cast-iron frame at roadway curb.",
  standardRef: "AASHTO M306",
  defaultScale: 12,
  widthMm: 800,
  heightMm: 600,
  items: [
    { kind: "polyline", points: [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 600 }], lineStyle: { weight: "wide" } },
    { kind: "circle", points: [{ x: 400, y: 300 }, { x: 500, y: 300 }], lineStyle: { weight: "medium" } },
    { kind: "arc", points: [{ x: 400, y: 300 }, { x: 460, y: 300 }, { x: 400, y: 360 }], ccw: true },
  ],
};

function syntheticPackSet(): PackSet {
  const acousticsPack = definePack(
    { id: "acoustics", name: "Acoustics", version: "1.0.0", kernel: "^1.0.0" },
    [contribute(DETAIL_ASSEMBLY_POINT, [SYNTHETIC_ACOUSTICS_ASSEMBLY])],
  );
  const civilPack = definePack(
    { id: "civil", name: "Civil", version: "1.0.0", kernel: "^1.0.0" },
    [contribute(DETAIL_ASSEMBLY_POINT, [SYNTHETIC_CIVIL_ASSEMBLY])],
  );
  return PackSet.create([acousticsPack, civilPack]);
}

describe("Wave 9 #835.2 — trade-neutral DETAIL_ASSEMBLY_POINT", () => {
  it("exposes specSheets, detailAssemblies, and standardLegends in LIBRARY_ROW_SECTIONS", () => {
    expect(LIBRARY_ROW_SECTIONS).toEqual(
      expect.arrayContaining(["specSheets", "detailAssemblies", "standardLegends"]),
    );
  });

  it("registers and queries multiple non-mechanical trade assemblies with filters", () => {
    const set = syntheticPackSet();
    withPackSet(set, () => {
      expect(detailAssemblies().map((a) => a.id)).toEqual(
        expect.arrayContaining(["acoustics.baffle_suspension", "civil.curb_inlet_section"]),
      );
      expect(detailAssemblies({ discipline: "acoustics" }).map((a) => a.id)).toEqual([
        "acoustics.baffle_suspension",
      ]);
      expect(detailAssemblies({ category: "drainage_structures" }).map((a) => a.id)).toEqual([
        "civil.curb_inlet_section",
      ]);
      expect(detailAssemblies({ search: "AASHTO" }).map((a) => a.id)).toEqual([
        "civil.curb_inlet_section",
      ]);
      expect(detailAssemblyById("acoustics.baffle_suspension")?.name).toBe("Suspended Acoustic Baffle Detail");
      expect(detailAssemblyById("missing.assembly")).toBeUndefined();
    });
  });

  it("expands deterministically with origin, scale, and rotation transforms", () => {
    const first = detailAssemblyCommands(SYNTHETIC_ACOUSTICS_ASSEMBLY, {
      ownerId: "det-1",
      idPrefix: "asm-a",
      origin: { x: 1000, y: 2000 },
      scale: 2,
      rotationDeg: 90,
      detailGroup: "grp-acoustics",
    });
    const second = detailAssemblyCommands(SYNTHETIC_ACOUSTICS_ASSEMBLY, {
      ownerId: "det-1",
      idPrefix: "asm-a",
      origin: { x: 1000, y: 2000 },
      scale: 2,
      rotationDeg: 90,
      detailGroup: "grp-acoustics",
    });
    expect(first).toEqual(second);
    expect(first).toHaveLength(SYNTHETIC_ACOUSTICS_ASSEMBLY.items.length);

    // Deterministic IDs using explicit item suffixes
    expect(first.map((c) => ("itemId" in c ? c.itemId : ""))).toEqual([
      "asm-a-slab",
      "asm-a-wire-l",
      "asm-a-baffle",
      "asm-a-insul",
      "asm-a-anchor",
      "asm-a-callout",
    ]);

    // Check 90° rotation + 2x scale + (1000, 2000) translation on wire-l: (150, 150) -> (1000 - 300, 2000 + 300) = (700, 2300)
    const wire = first[1];
    expect(wire?.type).toBe("add_drawing_item");
    if (wire?.type === "add_drawing_item") {
      expect(wire.points).toEqual([
        { x: 700, y: 2300 },
        { x: 200, y: 2300 },
      ]);
      expect(wire.detailGroup).toBe("grp-acoustics");
    }

    // Batt thickness scales by 2x
    const batt = first[3];
    if (batt?.type === "add_drawing_item") {
      expect(batt.batt?.thicknessMm).toBe(100);
    }

    // Component dimensions scale and rotation accumulates
    const anchor = first[4];
    if (anchor?.type === "add_drawing_item") {
      expect(anchor.component).toMatchObject({
        symbolId: "concrete_anchor",
        widthMm: 80,
        heightMm: 200,
        rotationDeg: 90,
      });
    }

    // Non-orthogonal 45° rotation turns rect into a closed 4-vertex polyline
    const rotated45 = detailAssemblyCommands(SYNTHETIC_ACOUSTICS_ASSEMBLY, {
      ownerId: "det-1",
      idPrefix: "asm-45",
      rotationDeg: 45,
    });
    const baffle45 = rotated45[2];
    expect(baffle45?.type).toBe("add_drawing_item");
    if (baffle45?.type === "add_drawing_item") {
      expect(baffle45.shape).toBe("polyline");
      expect(baffle45.closed).toBe(true);
      expect(baffle45.points).toHaveLength(4);
    }

    // Items without explicit id use 1-based padded index
    const civilCmds = detailAssemblyCommands(SYNTHETIC_CIVIL_ASSEMBLY, {
      ownerId: "det-2",
      idPrefix: "civ",
    });
    expect(civilCmds.map((c) => ("itemId" in c ? c.itemId : ""))).toEqual(["civ-001", "civ-002", "civ-003"]);
  });

  it("refuses invalid transform options cleanly", () => {
    expect(() =>
      detailAssemblyCommands(SYNTHETIC_CIVIL_ASSEMBLY, { ownerId: "v1", idPrefix: "p", scale: 0 }),
    ).toThrow(/scale/i);
    expect(() =>
      detailAssemblyCommands(SYNTHETIC_CIVIL_ASSEMBLY, { ownerId: "v1", idPrefix: "   " }),
    ).toThrow(/idPrefix/i);
    expect(() =>
      detailAssemblyCommands(SYNTHETIC_CIVIL_ASSEMBLY, { ownerId: "", idPrefix: "p" }),
    ).toThrow(/ownerId/i);
  });

  it("executes expanded commands atomically inside a real detail view", () => {
    let model = emptyModel();
    model = run(model, {
      type: "create_view",
      viewId: "det-acoustics",
      name: "Acoustic Baffle Detail",
      viewType: "detail",
      props: { scale: 10 },
    });

    const cmds = detailAssemblyCommands(SYNTHETIC_ACOUSTICS_ASSEMBLY, {
      ownerId: "det-acoustics",
      idPrefix: "baffle",
      origin: { x: 100, y: 200 },
      scale: 1,
      rotationDeg: 0,
      detailGroup: SYNTHETIC_ACOUSTICS_ASSEMBLY.id,
    });

    model = run(model, {
      type: "batch_edits",
      label: "Place acoustic baffle assembly",
      commands: cmds,
    });

    const placed = Object.values(model.elements).filter(
      (el): el is DrawingItem => el.kind === "drawing_item" && !el.deleted && el.ownerId === "det-acoustics",
    );
    expect(placed).toHaveLength(SYNTHETIC_ACOUSTICS_ASSEMBLY.items.length);
    const note = placed.find((it) => it.shape === "text");
    expect(note?.note?.paragraphs[0]?.runs[0]?.text).toBe("NRC 0.85 ACOUSTIC BAFFLE");
    expect(note?.note?.leader?.to).toEqual({ x: 580, y: 320 });
  });
});
