// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- wall-finish-bands
 * With --showcase and showcase set to true, measures the break room side of office 219 on Showcase A-1131 instead.
 * The heights below are example inputs. Take the real ones from the project's specification or the code that applies.
 */
import { building, cost, defineScript, rendering, units, type WallFinishBandTakeoff } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", default: false, label: "Measure office 219 on Showcase A-1131" } },
  run(ctx, params) {
    const m2 = (area: { readonly value: number } | null) => area?.value ?? null;
    const tell = (title: string, t: WallFinishBandTakeoff) => ctx.report(title, {
      complete: t.complete,
      bands: t.totals.map((b) => ({ band: b.bandId, faces: b.faces, grossM2: m2(b.grossArea), netM2: m2(b.netArea) })),
      leftForTheWallsOwnFinishM2: t.remainders.map((r) => ({ wall: r.wallId, netM2: m2(r.netArea) })),
      cover: t.cover.map((c) => ({ rule: c.requirementId, wall: c.wallId, status: c.status, bareM2: c.uncovered.map((u) => m2(u.area)) })),
    });

    if (params.showcase) {
      const place = { faces: [{ wallId: "w-dh-ops-w", spaceId: "sp-219b" }, { wallId: "w-dh-noc-s", spaceId: "sp-219b" }] };
      tell("Office 219B wainscot", cost.wallFinishBands(ctx, {
        bands: [{ id: "wainscot", materialId: "architecture.ceramic_tile", to: units.ft(4), ...place }],
        required: [{ id: "washable", source: "Example project standard", to: units.ft(4), ...place }],
      }));
      return;
    }

    ctx.note({ publicNote: "Build a washroom to measure its tile wainscot and splashback." });
    const at = (x: number, y: number) => ({ x: m(x), y: m(y) });
    const level = building.level(ctx, { name: "Tile level", elevation: m(100) });
    const paint = rendering.defineMaterial(ctx, { id: "project.wall_paint", name: "Paint, white", category: "finish", color: "#f4f1ea" });
    const tile = rendering.defineMaterial(ctx, { id: "project.wall_tile", name: "Tile, grey", category: "finish", color: "#b8bcbd" });
    // Wall 1 is south, 2 east, 3 north, 4 west.
    const shell = building.walls(ctx, { level, height: mm(2700), thickness: mm(200), closed: true, points: [at(0, 0), at(3.2, 0), at(3.2, 2.7), at(0, 2.7)] });
    rendering.setMaterial(ctx, [1, 2, 3, 4].map((n) => shell.element(n)), paint);
    building.door(ctx, { wall: shell.element(1), along: m(1), width: mm(900), height: mm(2100) });
    building.window(ctx, { wall: shell.element(2), along: m(1.35), width: mm(600), height: mm(900), sill: mm(900) });
    const room = building.spaceInWalls(ctx, { level, inside: at(1.6, 1.3), number: "101", name: "Washroom" });

    const others = [1, 2, 4].map((n) => ({ wallId: shell.element(n), spaceId: room }));
    const basin = [{ wallId: shell.element(3), spaceId: room }];
    const work = (splashTop: number) => cost.wallFinishBands(ctx, {
      bands: [
        { id: "wainscot", materialId: tile, to: mm(1200), faces: others },
        { id: "splashback", materialId: tile, to: mm(splashTop), faces: basin },
      ],
      required: [
        { id: "walls", source: "Example project standard", to: mm(1200), materialIds: [tile], spaceIds: [room] },
        { id: "basin", source: "Example project standard", to: mm(1500), materialIds: [tile], faces: basin },
      ],
    });
    const first = work(1350);
    tell("Splashback to 1.35 m", first);
    const raised = work(1500);
    tell("Splashback raised to 1.5 m", raised);
    ctx.report("The first takeoff is still current", first.digest === raised.digest);
  },
});
