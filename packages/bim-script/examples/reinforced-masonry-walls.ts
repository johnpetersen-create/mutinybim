// SPDX-License-Identifier: Apache-2.0
/**
 * Reinforced masonry walls on footings, laid block by block and checked from
 * stated loads, with one low wall under a wood-framed one.
 *
 * A 24 ft x 16 ft garage in 8 in concrete masonry, 10 ft high. The south wall
 * has a door and a window, the west wall a window under a precast lintel. The
 * east wall is 4 ft of masonry with a wood wall bolted on top. The north wall
 * has a movement joint, joint reinforcement, brick outside and a short masonry
 * wall tied to its inside face.
 *
 * 1. Record: TMS 402-16, a SAMPLE one where the model has none. Without it the
 *    walls are laid and nothing is checked.
 * 2. Footings, walls and openings. The walls run between the corners' centre
 *    lines, so their outside faces land on the 8 in module.
 * 3. Masonry (structural.masonryWall): the engineer states units, grout,
 *    bars, lintels, support, bearing and loads. Units and cuts follow.
 *    masonryModule gives the sizes that need no cut unit. The north wall's
 *    dowels are worked out in its footing, clear of the footing's bars, the
 *    east wall's bolts under the plate, and the junction with the short wall.
 *    Each lintel has a mark (ML1 to ML3). Tags in the elevations and one lintel
 *    schedule read its size, bearing and bars from the lintel as laid
 *    (structural.tagMasonryLintels).
 * 4. A lintel, a taller wall and a special shear wall by strength design, then
 *    a lintel by allowable stress and a wall with no bars
 *    (structural.masonryCheck).
 * 5. The south wall is accepted (structural.acceptMasonryWall). It takes
 *    a reason, because the unit is not compared with its maker yet. More wind
 *    makes the acceptance stale; the first load put back makes it current.
 *
 * Every load, strength and unit dimension is a SAMPLE number.
 *
 * Run it: `npm run example -- reinforced-masonry-walls`.
 */
import { building, defineScript, documents, structural, units } from "@permitzip/bim-script";

const { ft, in: inch, mm } = units;
const IN = 25.4;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1500 * 12;
const Y0 = -640 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
/** Outside to outside, 24 ft and 16 ft less one joint, and half a unit's thickness. */
const W = 287.625;
const D = 191.625;
const T = 7.625 / 2;
/** The short wall inside, by its middle. */
const INSIDE = 99.8125;
const SAMPLE = "SAMPLE: stated by the engineer for this example";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "column", "component", "part", "determination", "view", "sheet", "viewport", "drawing_item"] },
  parameters: {},
  notes: { publicNote: "Build a small garage in reinforced concrete masonry on strip footings, with a low wall under a wood-framed one, and check it to TMS 402-16 from stated SAMPLE loads." },
  run(ctx) {
    // 1. The Code of Record. Only a model without one gets a SAMPLE.
    const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.tms402");
    if (!has) ctx.edit({
      type: "record_determination", determinationId: "det-code-structural-tms402-sample", subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: "Structural Code of Record: TMS 402-16 (SAMPLE)", value: "TMS 402-16",
      inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2016", confidence: "low",
    });

    // 2. Footings with their tops at the walls' base, then the walls.
    const l1 = building.level(ctx, { name: "Masonry Level 1", elevation: ft(0) });
    const footing = (mark: string, x: number, y: number, long: number, turn: boolean) => building.footing(ctx, { level: l1, at: at(x, y), width: inch(long), depth: inch(24), thickness: inch(12), rotationDeg: turn ? 90 : 0, mark });
    const fSouth = footing("MF1", W / 2, T, W + 16, false);
    const fNorth = footing("MF2", W / 2, D - T, W + 24, false);
    const fWest = footing("MF3", T, D / 2, D + 16, true);
    const fEast = footing("MF4", W - T, D / 2, D + 16, true);
    const fInside = footing("MF5", INSIDE, D - 2 * T - 42, 84, true);
    // The north footing's bars, 3 in clear of its bottom, for the dowels to be laid out against.
    building.rebarMat(ctx, { level: l1, at: at(W / 2, D - T), xLength: inch(W + 18), yLength: inch(20), xCount: 4, yCount: 1, spacing: inch(5.5), diameter: inch(0.625), bottomCenter: inch(-8.6875), clearGap: inch(0), lower: "x", mark: "MF2" });
    const wall = (from: [number, number], to: [number, number], heightIn: number) => building.wall(ctx, { level: l1, from: at(...from), to: at(...to), thickness: inch(2 * T), height: inch(heightIn), material: "architecture.cmu" });
    const south = wall([T, T], [W - T, T], 120);
    const north = wall([T, D - T], [W - T, D - T], 120);
    const west = wall([T, T], [T, D - T], 120);
    const east = wall([W - T, T], [W - T, D - T], 48);
    const inside = wall([INSIDE, D - 2 * T], [INSIDE, D - 2 * T - 72], 64);
    const wood = building.wall(ctx, { level: l1, from: at(W - T, 2 * T), to: at(W - T, D - 2 * T), thickness: inch(5.5), height: inch(72), base: { offset: inch(48) } });
    const door = building.door(ctx, { wall: south, along: inch(68), width: inch(40.375), height: inch(88), mark: "MD1" });
    const window = building.window(ctx, { wall: south, along: inch(188), sill: inch(40), width: inch(48.375), height: inch(48), mark: "MN1" });

    const small = building.window(ctx, { wall: west, along: inch(72), sill: inch(64), width: inch(24.375), height: inch(24), mark: "MN2" });
    const module = structural.masonryModule("height", ft(9));
    ctx.report("2. A 9 ft wall in courses", { on: module.onModule, under: module.under, over: module.over });

    // 3. The masonry. Bearing, support and every bar are stated.
    const layout = {
      unit: { nominalThicknessIn: 8 as const, faceShellIn: 1.25, webIn: 1, densityPcf: 115, source: "SAMPLE: a unit data sheet", status: "unverified" as const },
      bearing: "bearing" as const, grout: "partial" as const, vertical: { size: 5, spacingIn: 32 }, jambCells: 1, bondBeams: [{ at: "top" as const, bars: { size: 5, count: 2 } }], cornerBars: { legIn: 30 },
      lintel: { courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5 }, dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: true }, lapIn: 24, longestBarFt: 20, groutPcf: 140, wastePct: { units: 5, mortar: 10, grout: 10, bars: 5 },
    };
    const design = (transversePsf: number) => ({
      method: "strength" as const, combination: "SAMPLE: 0.9D + 1.0W and 1.2D + 1.0W + L taken together", loadSource: SAMPLE, material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE: strengths stated for this example" },
      wall: { axialPlf: 900, eccentricityIn: 1, wallPsf: 55, transversePsf, ductilityAxialPlf: 1200, service: { axialPlf: 700, wallPsf: 46, transversePsf: 15 }, ends: "pinned" as const },
      // Each strip beside an opening takes half of what the opening sheds.
      strips: { widthIn: 48, source: SAMPLE },
      // What this can't work out, and where it is worked out.
      separately: {
        base: "SAMPLE: footing and dowel calculation F-1", top: "SAMPLE: roof diaphragm calculation R-2", anchors: "SAMPLE: bolt calculation A-1",
        movement_joints: "SAMPLE: none in walls this short, note 4 on S-501", lateral: "SAMPLE: lateral calculation L-1",
      },
    });
    // The low wall's top beam has none to meet in the tall walls, so how it is tied there is stated.
    const junctions = { [east]: { how: "tied" as const, detail: "SAMPLE: bent dowels lap the low wall's top beam" } };
    // What the drawings call each lintel. Nothing numbers them: a number that moved with the openings would name the wrong one.
    const named = { [door]: { lintelMark: "ML1" }, [window]: { lintelMark: "ML2" } };
    const masonry = structural.masonryWall(ctx, {
      wallId: south, layout: { ...layout, supportId: fSouth, junctions, openings: named },
      design: {
        ...design(25),
        segments: [{ name: "east of the window", fromIn: 216, toIn: 287.625, axialLb: 6000, shearLb: 2500, momentLbFt: 12_000, ductilityAxialLb: 6500, type: "ordinary", frictionMu: 0.7 }],
        lintels: { "*": { uniformPlf: 1100, service: { uniformPlf: 800, spanOver: 600 } } },
      },
    });
    const stated = design(25).separately;
    const northSet = structural.masonryWall(ctx, {
      wallId: north,
      layout: {
        ...layout, supportId: fNorth, junctions: { ...junctions, [west]: { how: "tied", detail: "SAMPLE: the two lower beams' bars are hooked at the corner" } },
        // Beams at the heights the short wall has them too, so bent bars can tie the two.
        bondBeams: ["top" as const, 64, 24].map((top) => ({ at: top, bars: { size: 5, count: 2 } })),
        movementJoints: { widthIn: 0.375, at: [191.8125], source: SAMPLE, beamBars: "cut", cells: 1 },
        jointReinforcement: { product: "SAMPLE ladder wire", wireIn: 0.148, widthIn: 6, everyCourses: 2, lengthIn: 120, lapIn: 6, source: SAMPLE },
        // Three courses of brick to a course of block, so the ties meet a bed joint of each.
        veneer: {
          side: "left", unit: { thicknessIn: 3.625, highIn: 2.25, lengthIn: 7.625, weightPsf: 40, source: SAMPLE }, jointIn: 5 / 12, cavityIn: 2, ties: { product: "SAMPLE adjustable tie", acrossIn: 24, upIn: 16, attachment: "bed_joint", source: SAMPLE },
          support: "SAMPLE: stands on the footing", flashing: { detail: "SAMPLE: detail 5 on S-501", weepIn: 24 }, jointsAt: [191.8125], jointWidthIn: 0.375, pastStartIn: 0, pastEndIn: 0,
        },
      },
      design: {
        ...design(25), base: { concrete: "ACI 318-19", fcPsi: 4000, coverIn: 3, source: SAMPLE },
        separately: { top: stated.top, movement_joints: "SAMPLE: one joint, note 4 on S-501", lateral: stated.lateral },
      },
    });
    const insideSet = structural.masonryWall(ctx, {
      wallId: inside,
      layout: { ...layout, bearing: "non_bearing", supportId: fInside, bondBeams: ["top" as const, 24].map((top) => ({ at: top, bars: { size: 5, count: 2 } })), junctions: { [north]: { how: "tied", detail: "SAMPLE: bent bars at both beams", bars: { legIn: 30 } } } },
      design: {
        ...design(5), wall: { axialPlf: 0, wallPsf: 55, transversePsf: 5, ductilityAxialPlf: 0, service: { axialPlf: 0, wallPsf: 46, transversePsf: 5 }, ends: "pinned" },
        junctions: { [north]: { bars: { size: 5, count: 2 }, legIn: 30, factoredShearLb: 1500, source: SAMPLE } },
      },
    });
    const westSet = structural.masonryWall(ctx, {
      // Solid, with its bars clear of the lintel's bearings: a precast piece can't take a bar through it.
      wallId: west,
      layout: {
        ...layout, grout: "solid", vertical: { size: 5, spacingIn: 48 }, jambCells: 0, supportId: fWest,
        openings: { [small]: { lintelMark: "ML3", lintel: { type: "precast", courses: 1, bearingIn: 7.625, product: "SAMPLE 8 in precast lintel", source: "SAMPLE: its maker's load table", capacityPlf: 2000, weightPlf: 60 } } },
      },
      design: { ...design(25), lintels: { "*": { uniformPlf: 1100 } } },
    });
    const low = structural.masonryWall(ctx, {
      wallId: east,
      layout: { ...layout, supportId: fEast, aboveId: wood, anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, source: "SAMPLE: bolts stated by the engineer" } },
      design: { ...design(25), anchors: { type: "headed", fyPsi: 36_000, upliftPlf: 200, alongPlf: 100, acrossPlf: 140, source: SAMPLE }, separately: { base: stated.base, top: stated.top, movement_joints: stated.movement_joints, lateral: stated.lateral } },
    });
    structural.frameWall(ctx, { wall: wood, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    const read = structural.masonryWallOf(ctx, masonry);
    const q = read.quantities;
    ctx.report("3. South wall", {
      code: read.code, complete: read.complete, courses: read.courses, support: read.support.why,
      units: q.units.map((u) => `${u.pieces} ${u.kind} (${u.sizeIn}), ${u.toOrder} to order`),
      bars: q.bars.map((b) => `No. ${b.size}: ${Math.round(b.lengthFt)} ft in ${b.pieces} pieces, ${Math.round(b.weightLb)} lb`),
      mortar: `${q.mortarFt3.toFixed(1)} cu ft`, grout: `${q.groutFt3.toFixed(1)} cu ft`, weight: `${Math.round(q.weightLb ?? 0)} lb, ${Math.round(q.facePsf ?? 0)} psf`,
      lintels: read.lintels.map((p) => `${p.mark ?? "no mark"}: ${(p.clearMm / IN).toFixed(1)} in clear, bears ${p.bearingMm.map((b) => (b / IN).toFixed(2)).join(" and ")} in`),
      engineering: read.engineering, checks: read.design.map((d) => `${d.target}: ${d.status}, ${d.why}`), findings: read.findings.map((f) => `${f.severity}: ${f.message}`),
    });
    const under = structural.masonryWallOf(ctx, low);
    ctx.report("3. Low wall under the wood wall", { courses: under.courses, bolts: under.quantities.anchors, checks: under.design.map((d) => `${d.target}: ${d.status}, ${d.why}`), findings: under.findings.map((f) => `${f.severity}: ${f.message}`) });

    const n = structural.masonryWallOf(ctx, northSet);
    const met = structural.masonryWallOf(ctx, insideSet);
    ctx.report("3. North wall", {
      joints: n.joints.map((j) => `${j.kind} at ${(j.atMm / IN).toFixed(1)} in`), wire: `${Math.round(n.quantities.jointReinforcement?.lengthFt ?? 0)} ft`,
      brick: n.veneer && `${n.veneer.whole} whole, ${n.veneer.cut} cut, ${n.veneer.ties} ties, ${Math.round(n.veneer.weightLb ?? 0)} lb beside the wall's own ${Math.round(n.quantities.weightLb ?? 0)} lb`,
      settled: n.separate.map((i) => `${i.label}: ${i.status}`), checks: [...n.design, ...met.design].map((d) => `${d.target}: ${d.status}, ${d.why}`),
      junction: met.junctions.map((j) => `${j.how}, ${j.bars} bent bars, ${Math.round(j.barFt)} ft`), unresolved: n.unresolved,
    });

    // The lintels on the drawings: one schedule, and tags in the elevations that read the same lintels and name its sheet.
    const elevation = (name: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>, long: number) => {
      const view = documents.elevationView(ctx, { name, from, to, direction: 1, depth: ft(2), scale: 32, discipline: "structure", crop: { from: { x: ft(-1), y: ft(-1) }, to: { x: inch(long + 12), y: ft(11) } } });
      // With the plain walls and the openings hidden the units show. The openings keep black tags in a structure view.
      documents.setView(ctx, view, { hideElements: [south, north, west, east, inside, wood, door, window, small], categoryOverrides: { "arch.door": { halftone: false }, "arch.window": { halftone: false } } });
      return view;
    };
    const southView = elevation("Masonry South Elevation", at(0, -6), at(W, -6), W);
    const westView = elevation("Masonry West Elevation", at(-6, D), at(-6, 0), D);
    const lintels = documents.schedule(ctx, { template: "struct:schedule_template:masonry_lintel_schedule", name: "GARAGE MASONRY LINTELS" });
    const sheet = documents.sheet(ctx, { number: "S-501M", name: "MASONRY ELEVATIONS" });
    documents.place(ctx, sheet, southView, { x: mm(170), y: mm(100) });
    documents.place(ctx, sheet, westView, { x: mm(430), y: mm(100) });
    documents.place(ctx, sheet, lintels, { x: mm(200), y: mm(220) });
    const tags = [...structural.tagMasonryLintels(ctx, masonry, { view: southView }), ...structural.tagMasonryLintels(ctx, westSet, { view: westView })];
    ctx.report("3. Lintels", { tagged: tags.length, schedule: documents.scheduleRows(ctx, lintels, { units: "display" }).rows.map((r) => Object.values(r.display).join(" | ")) });

    // 4. The same checks by themselves.
    const words = { unit: layout.unit, material: design(0).material, combination: "SAMPLE: 1.2D + 1.6L", loadSource: SAMPLE };
    const lintel = structural.masonryCheck({ lintel: { ...words, clearSpanIn: 96, depthIn: 15.625, barDepthIn: 12.5, bar: 5, count: 1, bearingIn: 7.625, uniformPlf: 1100, lateralSupportIn: 96, service: { uniformPlf: 800, spanOver: 600 } } });
    const tall = structural.masonryCheck({ wall: { ...words, grout: "partial", bar: 5, spacingIn: 32, lapIn: 24, heightFt: 20, ...design(25).wall } });
    // A special shear wall is held to the shear that goes with 1.25 times its own bending strength.
    const special = structural.masonryCheck({ shearWall: {
      ...words, grout: "solid", lengthIn: 119.625, heightFt: 10, bars: [4, 28, 60, 92, 116].map((atIn) => ({ atIn, size: 5 })), horizontal: { size: 5, count: 2, spacingIn: 32, fromTopIn: 4, hooked: true },
      axialLb: 9000, shearLb: 20_000, momentLbFt: 200_000, ductilityAxialLb: 10_000, type: "special", frictionMu: 0.7,
    } });
    // Allowable stress design takes service loads, and says so.
    const asd = structural.masonryCheck({ lintelAllowable: { ...words, combination: "SAMPLE: D + L", loads: "service", clearSpanIn: 96, depthIn: 15.625, barDepthIn: 12.5, bar: 5, count: 1, bearingIn: 7.625, uniformPlf: 600, lateralSupportIn: 96 } });
    const plain = structural.masonryCheck({ plainWall: {
      method: "allowable", loads: "service", unit: layout.unit, grout: "none", fmPsi: 2000, tensionPsi: 20, tensionSource: "SAMPLE: read the edition's table for the mortar and unit", heightFt: 10,
      wall: { axialPlf: 700, wallPsf: 46, transversePsf: 5 }, combination: "SAMPLE: D + 0.6W", loadSource: SAMPLE,
    } });
    const ratios = (r: typeof asd) => r.checks.map((c) => `${c.label}: ${c.ratio === null ? c.status : c.ratio.toFixed(2)}`);
    ctx.report("4. Other methods", { lintelByAllowableStress: ratios(asd), wallWithNoBars: ratios(plain) });
    ctx.report("4. A lintel, a taller wall and a special shear wall", {
      special: special.checks.map((c) => `${c.label}: ${c.ratio === null ? c.status : c.ratio.toFixed(2)}`),
      lintel: lintel.checks.map((c) => `${c.label}: ${c.ratio === null ? c.status : c.ratio.toFixed(2)}`), tallWall: tall.checks.map((c) => `${c.label}: ${c.ratio === null ? c.status : c.ratio.toFixed(2)}`) });

    // 5. An acceptance is for these loads only. Anything still open needs a reason, which stays with the wall.
    ctx.report("5. Open before acceptance", [...read.unresolved]);
    const reason = { despite: "SAMPLE: unit dimensions are compared with the maker's sheet before ordering" };
    structural.acceptMasonryWall(ctx, masonry, reason);
    const accepted = structural.masonryWallOf(ctx, masonry).choice;
    const write = (psf: number) => structural.masonryWall(ctx, { wallId: south, layout: { ...layout, supportId: fSouth, junctions, openings: named }, design: { ...design(psf), segments: [{ name: "east of the window", fromIn: 216, toIn: 287.625, axialLb: 6000, shearLb: 2500, momentLbFt: 12_000, ductilityAxialLb: 6500, type: "ordinary", frictionMu: 0.7 }], lintels: { "*": { uniformPlf: 1100, service: { uniformPlf: 800, spanOver: 600 } } } } });
    write(30);
    const moreWind = structural.masonryWallOf(ctx, masonry).choice;
    write(25);
    ctx.report("5. Acceptance", { accepted, moreWind, putBack: structural.masonryWallOf(ctx, masonry).choice });
    ctx.label(`Masonry: ${read.units.length} units in the south wall, ${q.groutFt3.toFixed(0)} cu ft of grout. SAMPLE values, not for construction.`);
  },
});
