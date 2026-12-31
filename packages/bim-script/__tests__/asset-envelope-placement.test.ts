/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  DEFAULT_SETTINGS, MATERIAL_ID_KEY, asRevision, executeCommand, generateAssetBasis, planCommit, validateModel, withUpgradePolicy,
  type AssetDesignBasis, type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { asRoof, roofPlane } from "@permitzip/bim-pack-architecture";
import { building, defineScript, runScript, searchReference, sliceModel } from "../src";

const LEVEL = "envelope-level";
const LEVEL_Z = 250;
const PIN = `sha256:${"e".repeat(64)}`;
const specified = { state: "specified" as const, basis: PIN };
const corners = (...pairs: [string, string][]) => pairs.map(([x, y]) => ({ x, y }));
const notched = corners(["x0", "y0"], ["x3", "y0"], ["x3", "y3"], ["x2", "y3"], ["x2", "y2"], ["x0", "y2"]);

function basis(envelopes: NonNullable<AssetDesignBasis["envelopes"]>, revision = "r1"): AssetDesignBasis {
  const at = (marks: number[], axis: string) => marks.map((m, i) => ({ id: `${axis}${i}`, label: `${axis.toUpperCase()}${i}`, at: m }));
  return { assetId: "cover-case", revision, name: "Covered hall", unit: "m", datum: { mode: "local" },
    grid: { x: at([0, 4, 8, 12], "x"), y: at([0, 5, 10, 14], "y") },
    zones: [{ id: "hall", label: "Hall", x0: "x0", x1: "x3", y0: "y0", y1: "y3", floor: 0, top: 4.4, reference: specified }],
    members: [], sections: [{ id: "cut", axis: "x", station: "x1" }], envelopes };
}
const floor = { id: "deck", label: "Notched hall floor", surface: "floor", top: 0.1, thickness: 0.15, reference: specified, outline: notched } as const;
const shed = { id: "south", label: "Shed roof", surface: "shed_cover", underside: 4, thickness: 0.2, reference: specified,
  grade: { axis: "x", toward: "positive", rise: 0.05 }, outline: corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"], ["x0", "y2"]) } as const;
const notchedRoof = { id: "notched-roof", label: "Notched roof", surface: "flat_cover", underside: 4, thickness: 0.2, reference: specified, outline: notched } as const;
const later = { ...floor, id: "mezzanine", label: "Mezzanine", top: 2.6, reference: { state: "provisional" as const, why: "Mezzanine not yet agreed" } };

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  return apply({ modelId: "asset-envelope-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Raised level", elevationMm: LEVEL_Z });
}

function place(model: ModelState, input: AssetDesignBasis, previous?: AssetDesignBasis, locked?: readonly string[],
  kinds: readonly string[] = ["grid", "part", "part_type", "organization", "slab", "architecture.roof", "wall"]) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: [...kinds] }, parameters: {},
    run(ctx) {
      try {
        const out = building.placeAssetBasis(ctx, input, { level: LEVEL, reviewedSha256: building.previewAssetBasis(input).sha256, ...(previous ? { previous } : {}), ...(locked ? { locked } : {}) });
        ctx.report("placed", { gridIds: out.gridIds, envelopes: out.envelopes, envelopeReferenceOnly: out.envelopeReferenceOnly, walls: out.walls, wallReferenceOnly: out.wallReferenceOnly });
      } catch (error) {
        ctx.report("refused", error instanceof Error ? error.message : String(error));
      }
    },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
}

describe("asset basis floors and covers", () => {
  it("places a notched slab and a shed roof at their model heights, and keeps the rest as reference", async () => {
    const initial = base();
    const out = await place(initial, basis([floor, shed, notchedRoof, later]));
    if (out.kind !== "edits") throw new Error("expected an edit preview");
    expect(out.report).toEqual([{ label: "placed", value: {
      gridIds: expect.any(Array),
      envelopes: ["cover-case-envelope-deck", "cover-case-envelope-south"],
      envelopeReferenceOnly: [
        { id: "cover-case-envelope-notched-roof", reason: "concave_cover", detail: expect.stringMatching(/convex pieces/) },
        { id: "cover-case-envelope-mezzanine", reason: "provisional", detail: "Mezzanine not yet agreed" },
      ],
      walls: [],
      wallReferenceOnly: [],
    } }]);
    const final = out.batches.reduce(apply, initial);
    const slab = final.elements["cover-case-envelope-deck"];
    if (slab?.kind !== "slab") throw new Error("expected a native slab");
    expect(slab.outline).toEqual([{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 14000 }, { x: 8000, y: 14000 }, { x: 8000, y: 10000 }, { x: 0, y: 10000 }]);
    expect(slab.thickness).toBe(150);
    // Top at +0.10 m from model zero, stored as an offset from the raised level.
    expect(slab.placement).toMatchObject({ kind: "area", levelId: LEVEL, offsetMm: 100 - LEVEL_Z });
    const roof = asRoof(final.elements["cover-case-envelope-south"]!);
    if (!roof) throw new Error("expected a native roof");
    expect(roof).toMatchObject({ form: "shed", thicknessMm: 200, baseOffsetMm: 4000 - LEVEL_Z, slope: { rise: 0.05, directionDeg: 0 } });
    // The roof's own plane starts at the west edge, where the basis puts its low side.
    expect(roofPlane(roof)?.low.x).toBe(0);
    expect(final.elements["cover-case-envelope-notched-roof"]).toBeUndefined();
    expect(final.elements["cover-case-envelope-mezzanine"]).toBeUndefined();
  });

  it("refuses a second placement over an existing envelope and stages nothing", async () => {
    const first = await place(base(), basis([floor]));
    if (first.kind !== "edits") throw new Error("expected an edit preview");
    const placed = first.batches.reduce(apply, base());
    const out = await place(placed, { ...basis([floor]), assetId: "cover-case" });
    expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [] });
    expect(out.report?.[0]?.value).toMatch(/already|grid line/);
  });

  it("does not regenerate a changed floor or cover in place", async () => {
    const before = basis([floor, shed]);
    const first = await place(base(), before);
    if (first.kind !== "edits") throw new Error("expected an edit preview");
    const placed = first.batches.reduce(apply, base());
    const after = basis([floor, { ...shed, grade: { ...shed.grade, rise: 0.04 } }], "r2");
    const out = await place(placed, after, before);
    expect(out).toMatchObject({ kind: "edits", steps: 0, report: [{ label: "refused", value: expect.stringMatching(/does not update floors or covers/) }] });
  });

  it("refuses a revised locked reference-only envelope without staging an edit", async () => {
    const before = basis([later]);
    const first = await place(base(), before);
    if (first.kind !== "edits") throw new Error("expected an edit preview");
    const placed = first.batches.reduce(apply, base());
    const out = await place(placed, basis([{ ...later, top: 3.5 }], "r2"), before, ["cover-case-envelope-mezzanine"]);
    expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [],
      report: [{ label: "refused", value: expect.stringMatching(/changes locked cover-case-envelope-mezzanine/) }] });
  });

  it("places a flat cover and a negative y grade using the Architecture roof adapter", async () => {
    const flat = { ...notchedRoof, outline: shed.outline };
    const negative = { ...shed, grade: { ...shed.grade, axis: "y" as const, toward: "negative" as const } };
    for (const input of [flat, negative]) {
      const out = await place(base(), basis([input]));
      if (out.kind !== "edits") throw new Error("expected an edit preview");
      const placed = out.batches.reduce(apply, base());
      const roof = asRoof(placed.elements[`cover-case-envelope-${input.id}`]!);
      expect(roof).toMatchObject({ baseOffsetMm: 4000 - LEVEL_Z, thicknessMm: 200 });
      if (input.surface === "flat_cover") expect(roof?.form).toBe("flat");
      else expect(roof?.slope).toEqual({ rise: 0.05, directionDeg: 270 });
    }
  });

  it("places one native shed roof per gable plane, meeting at the ridge, and keeps a stepped pair as reference", async () => {
    const half = (y0: string, y1: string) => corners(["x0", y0], ["x3", y0], ["x3", y1], ["x0", y1]);
    const gable = { id: "gable", label: "Gable roof", surface: "multi_plane_cover" as const, underside: 4, thickness: 0.2, reference: specified,
      outline: half("y0", "y2"), planes: [
        { id: "south", outline: half("y0", "y1"), grade: { axis: "y" as const, toward: "positive" as const, rise: 0.1 } },
        { id: "north", outline: half("y1", "y2"), grade: { axis: "y" as const, toward: "negative" as const, rise: 0.1 } },
      ] };
    const stepped = { ...gable, id: "stepped", planes: [gable.planes[0]!, { ...gable.planes[1]!, grade: { ...gable.planes[1]!.grade, rise: 0.08 } }] };
    const initial = base();
    const out = await place(initial, basis([gable, stepped]));
    if (out.kind !== "edits") throw new Error("expected an edit preview");
    expect(out.report?.[0]?.value).toMatchObject({
      envelopes: ["cover-case-envelope-gable-plane-south", "cover-case-envelope-gable-plane-north"],
      envelopeReferenceOnly: [{ id: "cover-case-envelope-stepped", reason: "plane_step", detail: expect.stringMatching(/meet at different heights at grid corner/) }],
    });
    const final = out.batches.reduce(apply, initial);
    const south = asRoof(final.elements["cover-case-envelope-gable-plane-south"]!), north = asRoof(final.elements["cover-case-envelope-gable-plane-north"]!);
    if (!south || !north) throw new Error("expected two native roofs");
    expect(south).toMatchObject({ form: "shed", baseOffsetMm: 4000 - LEVEL_Z, slope: { rise: 0.1, directionDeg: 90 } });
    expect(north).toMatchObject({ form: "shed", baseOffsetMm: 4000 - LEVEL_Z, slope: { rise: 0.1, directionDeg: 270 } });
    // Each native plane rises from its own eave and both reach the same underside on the ridge line, 5 m in.
    const underside = (roof: NonNullable<typeof south>, at: { x: number; y: number }) => {
      const plane = roofPlane(roof)!;
      return roof.baseOffsetMm + (at.x - plane.low.x) * plane.rise.x + (at.y - plane.low.y) * plane.rise.y;
    };
    for (const x of [0, 6000, 12000]) {
      expect(underside(south, { x, y: 5000 })).toBeCloseTo(4500 - LEVEL_Z, 6);
      expect(underside(north, { x, y: 5000 })).toBeCloseTo(4500 - LEVEL_Z, 6);
    }
    expect(final.elements["cover-case-envelope-gable"]).toBeUndefined();
    expect(Object.keys(final.elements).filter((id) => id.startsWith("cover-case-envelope-stepped"))).toEqual([]);
    // A second run over the placed planes is refused, naming the plane already there.
    const again = await place(final, basis([gable]));
    expect(again).toMatchObject({ kind: "edits", steps: 0 });
    expect(again.report?.[0]?.value).toMatch(/already|grid line/);
  });

  it("joins the four native hip planes at both ridge ends above a raised level", async () => {
    const grade = (axis: "x" | "y", toward: "positive" | "negative") => ({ axis, toward, rise: axis === "x" ? 0.125 : 0.1 });
    const initial = base();
    const out = await place(initial, basis([{
      id: "hip", label: "Hip roof", surface: "multi_plane_cover", underside: 4, thickness: 0.2, reference: specified,
      outline: corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"], ["x0", "y2"]),
      planes: [
        { id: "south", outline: corners(["x0", "y0"], ["x3", "y0"], ["x2", "y1"], ["x1", "y1"]), grade: grade("y", "positive") },
        { id: "east", outline: corners(["x3", "y0"], ["x3", "y2"], ["x2", "y1"]), grade: grade("x", "negative") },
        { id: "north", outline: corners(["x3", "y2"], ["x0", "y2"], ["x1", "y1"], ["x2", "y1"]), grade: grade("y", "negative") },
        { id: "west", outline: corners(["x0", "y2"], ["x0", "y0"], ["x1", "y1"]), grade: grade("x", "positive") },
      ],
    }]));
    if (out.kind !== "edits") throw new Error("expected a hip preview");
    const final = out.batches.reduce(apply, initial);
    for (const [x, end] of [[4000, "west"], [8000, "east"]] as const) {
      for (const id of ["south", "north", end]) {
        const roof = asRoof(final.elements[`cover-case-envelope-hip-plane-${id}`]!);
        if (!roof) throw new Error(`missing native ${id} roof`);
        const plane = roofPlane(roof)!;
        const underside = LEVEL_Z + roof.baseOffsetMm + (x - plane.low.x) * plane.rise.x + (5000 - plane.low.y) * plane.rise.y;
        expect(underside).toBeCloseTo(4500, 6);
      }
    }
  });

  it("lists the envelope cut on the section the preview returns", () => {
    const cut = generateAssetBasis(basis([floor, shed])).sections[0]!.envelopeCuts!;
    expect(cut.map((row) => [row.envelopeId, row.from.height?.topMm, row.to.alongMm])).toEqual([
      ["cover-case-envelope-deck", 100, 10000], ["cover-case-envelope-south", 4400, 10000],
    ]);
  });

  it("finds the preview when looking for a floor, roof or envelope wall from a design basis", () => {
    expect(searchReference("shed roof from grid stations", 5).map((hit) => hit.name)).toContain("building.placeAssetBasis");
    expect(searchReference("gable roof from grid stations", 5).map((hit) => hit.name)).toContain("building.placeAssetBasis");
    expect(searchReference("asset basis envelope walls", 5).map((hit) => hit.name)).toContain("building.placeAssetBasis");
    expect(searchReference("placeAssetBasis walls", 5).map((hit) => hit.name)).toContain("building.placeAssetBasis");
    expect(searchReference("walls along envelope edges", 5).map((hit) => hit.name)).toContain("building.previewAssetBasis");
    expect(searchReference("compareAssetBases", 5).map((hit) => hit.name)).toContain("building.compareAssetBases");
  });

  describe("native walls along envelope edges", () => {
    const rect = corners(["x0", "y0"], ["x3", "y0"], ["x3", "y2"], ["x0", "y2"]);
    const rectFloor = { id: "deck", label: "Hall floor", surface: "floor", top: 0.1, thickness: 0.15, reference: specified, outline: rect } as const;
    const half = (y0: string, y1: string) => corners(["x0", y0], ["x3", y0], ["x3", y1], ["x0", y1]);
    const gable = { id: "gable", label: "Gable roof", surface: "multi_plane_cover" as const, underside: 4, thickness: 0.2, reference: specified,
      outline: half("y0", "y2"), planes: [
        { id: "south", outline: half("y0", "y1"), grade: { axis: "y" as const, toward: "positive" as const, rise: 0.1 } },
        { id: "north", outline: half("y1", "y2"), grade: { axis: "y" as const, toward: "negative" as const, rise: 0.1 } },
      ] };

    it("places native walls for explicit heights, sloped shed roofs, and peaked multi-plane gable roofs, with clean undo", async () => {
      const initial = base();
      const shedInput: AssetDesignBasis = {
        ...basis([rectFloor, shed]),
        envelopeWalls: [
          { id: "shed-shell", label: "Shed wall", envelope: "south", edges: "all", thickness: 0.2,
            base: { envelope: "deck" }, top: { cover: "south" }, material: "concrete.cast_in_place", reference: specified },
          { id: "future-wall", label: "Future partition", envelope: "deck", edges: [0], thickness: 0.15, height: 3,
            reference: { state: "provisional", why: "Partition layout pending" } },
        ],
      };
      const out = await place(initial, shedInput);
      if (out.kind !== "edits") throw new Error("expected an edit preview");
      expect(out.report?.[0]?.value).toMatchObject({
        walls: [
          "cover-case-wall-shed-shell-edge-0",
          "cover-case-wall-shed-shell-edge-1",
          "cover-case-wall-shed-shell-edge-2",
          "cover-case-wall-shed-shell-edge-3",
        ],
        wallReferenceOnly: [{ id: "cover-case-wall-future-wall", reason: "provisional", detail: "Partition layout pending" }],
      });
      const final = out.batches.reduce(apply, initial);
      expect(validateModel(final)).toEqual([]);
      // South wall (edge 0) runs along the shed slope: base 100 mm (offset -150 from raised level 250 mm), top 4000 -> 4600 mm (3750 -> 4350 above level).
      const slopedWall = final.elements["cover-case-wall-shed-shell-edge-0"];
      if (slopedWall?.kind !== "wall") throw new Error("expected native wall");
      expect(slopedWall.thickness).toBe(200);
      expect(slopedWall.values?.[MATERIAL_ID_KEY]).toBe("concrete.cast_in_place");
      expect(slopedWall.placement).toMatchObject({ kind: "line", levelId: LEVEL, startOffsetMm: 100 - LEVEL_Z, topSurface: { to: "roof", elementId: "cover-case-envelope-south" } });
      expect(slopedWall.bodyProfile).toEqual([
        { atMm: 0, baseMm: 100 - LEVEL_Z, topMm: 4000 - LEVEL_Z },
        { atMm: 12000, baseMm: 100 - LEVEL_Z, topMm: 4600 - LEVEL_Z },
      ]);
      // West wall (edge 3) is constant height under the low eave (4000 - 100 = 3900 mm), flat (no profile).
      const flatEave = final.elements["cover-case-wall-shed-shell-edge-3"];
      if (flatEave?.kind !== "wall") throw new Error("expected native eave wall");
      expect(flatEave.height).toBe(3900);
      expect(flatEave.bodyProfile).toBeUndefined();
      // Provisional wall was not placed.
      expect(final.elements["cover-case-wall-future-wall-edge-0"]).toBeUndefined();

      // Undo restores the exact initial model with zero residual walls, roofs, slabs or grids.
      let rolled = initial;
      const history: Changeset[] = [];
      const actor = { id: "test-user", name: "Test", kind: "human" as const };
      for (const [idx, batch] of out.batches.entries()) {
        const res = withUpgradePolicy(() => true, () => planCommit(rolled, [], { idempotencyKey: `req-${idx}`, actor, baseRevision: rolled.revision, command: batch }));
        if (!res.ok) throw new Error(res.error.message);
        rolled = res.model;
        history.push(res.changeset);
      }
      for (const cs of [...history].reverse()) {
        const res = withUpgradePolicy(() => true, () => planCommit(rolled, [], { idempotencyKey: `undo-${cs.revision}`, actor, baseRevision: rolled.revision, command: { type: "undo", revision: cs.revision } }, undefined, history));
        if (!res.ok) throw new Error(res.error.message);
        rolled = res.model;
        history.push(res.changeset);
      }
      expect(Object.keys(rolled.elements)).toEqual(Object.keys(initial.elements));

      // Gable multi-plane cover: east gable end wall peaks cleanly at the 4500 mm ridge!
      const gableInput: AssetDesignBasis = {
        ...basis([rectFloor, gable]),
        envelopeWalls: [
          { id: "gable-shell", label: "Gable wall", envelope: "gable", edges: [0, 1], thickness: 0.2,
            base: { envelope: "deck" }, top: { cover: "gable" }, reference: specified },
        ],
      };
      const gableOut = await place(initial, gableInput);
      if (gableOut.kind !== "edits") throw new Error("expected gable wall preview");
      const gableFinal = gableOut.batches.reduce(apply, initial);
      expect(validateModel(gableFinal)).toEqual([]);
      const gableEnd = gableFinal.elements["cover-case-wall-gable-shell-edge-1"];
      if (gableEnd?.kind !== "wall") throw new Error("expected native gable end wall");
      expect(gableEnd.height).toBe(4400); // 4500 ridge - 100 floor top
      expect(gableEnd.bodyProfile?.some((pt) => pt.topMm === 4500 - LEVEL_Z)).toBe(true);
      expect(gableEnd.bodyProfile?.[0]?.topMm).toBe(4000 - LEVEL_Z);
      expect(gableEnd.bodyProfile?.at(-1)?.topMm).toBe(4000 - LEVEL_Z);
    });

    it("refuses missing wall slice read, duplicate wall placement, changed walls in regeneration, and locked wall revisions", async () => {
      const input: AssetDesignBasis = {
        ...basis([rectFloor]),
        envelopeWalls: [
          { id: "shell", label: "Shell wall", envelope: "deck", edges: [0], thickness: 0.2, height: 3.5, reference: specified },
        ],
      };
      // Missing "wall" in reads.kinds on a model with unseen walls is refused without staging anything.
      const withUnseenWall = apply(base(), { type: "create_element", elementId: "unseen-wall", levelId: LEVEL, kind: "wall",
        placement: { kind: "line", start: { x: 20000, y: 0 }, end: { x: 25000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } });
      const missingRead = await place(withUnseenWall, input, undefined, undefined, ["grid", "part", "part_type", "organization", "slab", "architecture.roof"]);
      expect(missingRead).toMatchObject({ kind: "edits", steps: 0, batches: [],
        report: [{ label: "refused", value: expect.stringMatching(/Read all "wall" records/) }] });

      // First placement succeeds; second placement over existing wall is refused cleanly.
      const first = await place(base(), input);
      if (first.kind !== "edits") throw new Error("expected first placement");
      const placed = first.batches.reduce(apply, base());
      const again = await place(placed, input);
      expect(again).toMatchObject({ kind: "edits", steps: 0, batches: [] });
      expect(again.report?.[0]?.value).toMatch(/already|grid line/);

      // Changing a wall in-place during regeneration is refused.
      const thicker: AssetDesignBasis = {
        ...basis([rectFloor], "r2"),
        envelopeWalls: [{ id: "shell", label: "Shell wall", envelope: "deck", edges: [0], thickness: 0.3, height: 3.5, reference: specified }],
      };
      const regenChanged = await place(placed, thicker, input);
      expect(regenChanged).toMatchObject({ kind: "edits", steps: 0, batches: [],
        report: [{ label: "refused", value: expect.stringMatching(/does not update envelope walls/) }] });

      // Locking an envelope wall refuses a revision that modifies it.
      const regenLocked = await place(placed, thicker, input, ["cover-case-wall-shell"]);
      expect(regenLocked).toMatchObject({ kind: "edits", steps: 0, batches: [],
        report: [{ label: "refused", value: expect.stringMatching(/changes locked cover-case-wall-shell/) }] });
    });
  });
});
