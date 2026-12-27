/**
 * @jest-environment node
 *
 * Wave 9 (#835.2): 6 SMACNA/ASHRAE mechanical detail assemblies contributed
 * by `@permitzip/bim-pack-mechanical` through `DETAIL_ASSEMBLY_POINT`.
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  commandSchema,
  detailAssemblies,
  detailAssemblyById,
  detailAssemblyCommands,
  detailComponent,
  executeCommand,
  type DrawingItem,
  type ModelState,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { runPackConformance } from "@permitzip/bim-pack";
import { THERMAL_POINTS } from "@permitzip/bim-pack-thermal";
import { MECHANICAL_DETAIL_ASSEMBLIES, MECHANICAL_PACK } from "../src";

const EXPECTED_IDS = [
  "mechanical.duct_branch_takeoff_45",
  "mechanical.duct_90_tee_split",
  "mechanical.duct_offset_45",
  "mechanical.duct_radius_elbow_vanes",
  "mechanical.duct_trapeze_hanger",
  "mechanical.pipe_clevis_hanger_insulated",
] as const;

function emptyModel(): ModelState {
  return {
    modelId: "wave9-mech-assemblies-835",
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

describe("Wave 9 #835.2 — Mechanical SMACNA detail assemblies", () => {
  const packSet = PackSet.create([MECHANICAL_PACK]);

  it("contributes all 6 required SMACNA/ASHRAE assemblies and passes pack conformance", () => {
    expect(MECHANICAL_DETAIL_ASSEMBLIES.map((a) => a.id)).toEqual([...EXPECTED_IDS]);
    const conformance = runPackConformance(MECHANICAL_PACK, { points: THERMAL_POINTS });
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);

    withPackSet(packSet, () => {
      const registered = detailAssemblies({ discipline: "mechanical" });
      expect(registered.map((a) => a.id)).toEqual([...EXPECTED_IDS]);
      for (const id of EXPECTED_IDS) {
        const def = detailAssemblyById(id);
        expect(def).toBeDefined();
        expect(def?.items.length).toBeGreaterThanOrEqual(8);
        expect(def?.standardRef).toBeTruthy();
      }
    });
  });

  it("uses only verified detail component symbolIds resolvable under MECHANICAL_PACK", () => {
    withPackSet(packSet, () => {
      for (const assembly of MECHANICAL_DETAIL_ASSEMBLIES) {
        for (const item of assembly.items) {
          if (item.kind === "component" || item.kind === "repeat") {
            expect(detailComponent(item.component.symbolId)).toBeDefined();
          }
        }
      }
    });
  });

  it("keeps hanger callouts outside the slab hatch with the anchor leader inside", () => {
    const hanger = MECHANICAL_DETAIL_ASSEMBLIES.find((a) => a.id === "mechanical.duct_trapeze_hanger");
    const slab = hanger?.items.find((item) => item.id === "slab");
    if (slab?.kind !== "region") throw new Error("Missing slab");
    const right = Math.max(...slab.points.map((point) => point.x));
    for (const id of ["note-anchor", "note-rod", "note-strut"]) {
      const note = hanger?.items.find((item) => item.id === id);
      if (note?.kind !== "text_note") throw new Error("Missing " + id);
      expect(note.at.x).toBeGreaterThan(right);
      expect(note.leader?.x).toBeLessThan(right);
      if (id === "note-anchor") {
        expect(note.leader?.y).toBeGreaterThan(Math.min(...slab.points.map((point) => point.y)));
        expect(note.leader?.y).toBeLessThan(Math.max(...slab.points.map((point) => point.y)));
      }
    }
  });

  it("executes all 6 assemblies cleanly through executeCommand into real detail views", () => {
    withPackSet(packSet, () => {
      let model = emptyModel();
      model = run(model, {
        type: "create_sheet",
        sheetId: "sheet-m501",
        number: "M-501",
        name: "Mechanical Details",
        discipline: "mechanical",
      });

      MECHANICAL_DETAIL_ASSEMBLIES.forEach((assembly, idx) => {
        const viewId = `det-${idx + 1}`;
        const viewportId = `vp-${idx + 1}`;
        const cmds = detailAssemblyCommands(assembly, {
          ownerId: viewId,
          idPrefix: `m-${idx + 1}`,
          origin: { x: 0, y: 0 },
          detailGroup: assembly.id,
        });

        model = run(model, {
          type: "batch_edits",
          label: `Place ${assembly.name}`,
          commands: [
            {
              type: "create_view",
              viewId,
              name: assembly.name,
              viewType: "detail",
              props: { scale: assembly.defaultScale ?? 12, discipline: "mechanical" },
            },
            ...cmds,
            { type: "set_view_crop", viewId, fit: true },
            {
              type: "place_viewport",
              viewportId,
              sheetId: "sheet-m501",
              viewId,
              center: { x: 180 + (idx % 3) * 200, y: 180 + Math.floor(idx / 3) * 200 },
              scale: assembly.defaultScale ?? 12,
            },
          ],
        });

        const viewItems = Object.values(model.elements).filter(
          (el): el is DrawingItem => el.kind === "drawing_item" && !el.deleted && el.ownerId === viewId,
        );
        expect(viewItems).toHaveLength(assembly.items.length);
        expect(viewItems.some((it) => it.shape === "component")).toBe(true);
        expect(viewItems.some((it) => it.shape === "text")).toBe(true);
        expect(model.elements[viewportId]?.kind).toBe("viewport");
      });
    });
  });
});
