// SPDX-License-Identifier: Apache-2.0
/**
 * Cold-formed steel walls and floor joists, framed and checked from stated
 * loads, with one wall left in wood.
 *
 * A 20 ft x 14 ft room under a framed floor: steel studs on three sides (a door
 * and a window in the south wall), a wood stud wall on the fourth, and steel
 * joists across the 14 ft.
 *
 * 1. Records: AISI S100-16 and S240-15, SAMPLE ones where the model has none.
 *    Without them the walls are framed and nothing is checked.
 * 2. Walls (structural.steelWall): the engineer states studs, track, spacing,
 *    bearing, header, punchouts, bridging and loads. The members come from
 *    the wall and its openings.
 * 3. Floor (structural.frameFloor with a steel joist size) and its reactions
 *    (structural.gravityTransfer), and the joist's own check
 *    (structural.steelMember).
 * 4. Choices compared: whole walls (structural.steelWallOptions) and single
 *    members (structural.steelSections), one stud by the Effective Width and
 *    the Direct Strength Method, a product's printed properties beside its
 *    sizes (structural.steelProductCheck), the properties of a Z, a hat, an
 *    angle and a built-up pair (structural.steelSection), then a screwed joint
 *    (structural.steelScrews), a strap-braced wall (structural.steelStrapWall)
 *    and the prescriptive standard's limits (structural.steelPrescriptive).
 *    Nothing is chosen by itself.
 * 5. An acceptance is refused while something is open. Each open item is
 *    settled in the design, then the sizes are accepted (structural.acceptSteelWall). A higher wind load
 *    makes the acceptance stale; the first load put back makes it current.
 *
 * Every load, strength and product is a SAMPLE number.
 *
 * Run it: `npm run example -- steel-stud-framing`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const IN = 25.4;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1500 * 12;
const Y0 = -520 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const W = 240;
const D = 168;
const T = 3.0625;
/** Level 2 less the 3/4 in. deck and a 10 in. joist. */
const WALL = 120 - 10.75;
const SAMPLE = "SAMPLE: stated by the engineer for this example";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "column", "component", "part", "determination"] },
  parameters: {},
  notes: { publicNote: "Frame a small room in cold-formed steel, with one wood wall and steel floor joists, and check its studs, header, jacks, kings and joists to AISI S100-16 from stated SAMPLE loads." },
  run(ctx) {
    // 1. Codes of Record. Only a model without one gets a SAMPLE.
    for (const [key, instrument, edition, name] of [["aisi_s100", "AISI S100", "2016", "AISI S100-16"], ["aisi_s240", "AISI S240", "2015", "AISI S240-15"]] as const) {
      const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`);
      if (!has) ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
      });
    }

    const l1 = building.level(ctx, { name: "CFS Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "CFS Level 2", elevation: ft(10) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level: l1, from: at(...from), to: at(...to), thickness: inch(2 * T), height: inch(WALL) });
    const south = wall([T, T], [W - T, T]);
    const north = wall([T, D - T], [W - T, D - T]);
    const west = wall([T, T], [T, D - T]);
    const east = wall([W - T, T], [W - T, D - T]);
    building.wallOpening(ctx, { wall: south, along: ft(5), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
    building.wallOpening(ctx, { wall: south, along: ft(13), sill: inch(36), width: inch(48), height: inch(44), mark: "N1" });
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(W, 0), at(W, D), at(0, D)] });

    // 2. The walls. Punchouts and bridging as the engineer states them; bearing is stated, never assumed.
    const layout = {
      stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, bearing: "bearing" as const, header: "800S162-68", jacks: 1, kings: 1, coating: "G60 (SAMPLE)",
      punchouts: structural.steelPunchouts("standard", "600S162-54"), bridging: { kind: "channel" as const, designation: "150U050-54", maxSpacingMm: 48 * IN },
    };
    const design = (transversePsf: number) => ({
      method: "ASD" as const, combination: "SAMPLE: D + L, and D + 0.6W taken together", loadSource: SAMPLE, fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H",
      studAxialLb: 600, transversePsf, servicePsf: 12, spanOver: 360, headerPlf: { "*": 450 }, headerServicePlf: { "*": 360 },
      // The gap left between a stud and its track, and what the bridging and its anchors are good for. Drawn bridging with none of this braces nothing.
      seat: { gapIn: 0.125, source: "SAMPLE: studs seated tight, general note" },
      bracing: { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["*"], source: "SAMPLE: clip at each stud, and each row tied to a braced bay" },
    });
    // What the member checks can't settle, and where each is worked out.
    const separately = Object.fromEntries((["connections", "anchorage", "top_track", "opening_track", "header_ends", "uplift", "lateral"] as const).map((k) => [k, `SAMPLE: calculation ${k}`]));
    const fasteners = {
      studToTrack: { size: "No. 8", perEnd: 2, source: SAMPLE }, wastePercent: 10,
      layers: [{ face: "left" as const, board: "Gypsum board (SAMPLE)", screw: { size: "No. 6", source: SAMPLE }, sheetWidthIn: 48, sheetHeightIn: 96, edgeIn: 12, fieldIn: 12 }],
    };
    const spec = (wallId: string, psf: number, settled = false) => ({ wallId, layout, fasteners, design: { ...design(psf), ...(settled ? { separately } : {}) } });
    const framing = structural.steelWall(ctx, spec(south, 18));
    structural.steelWall(ctx, spec(north, 18));
    structural.steelWall(ctx, spec(east, 18));
    structural.frameWall(ctx, { wall: west, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    const read = structural.steelWallOf(ctx, framing);
    ctx.report("2. South wall", {
      code: read.code, framed: read.complete, engineering: read.engineering,
      cutList: read.cutList.map((c) => `${c.count} x ${c.designation} ${c.role} at ${Math.round((c.lengthMm / IN) * 16) / 16} in`),
      takeoff: read.takeoff.map((t) => `${t.designation}: ${t.pieces} pieces, ${Math.round(t.lengthMm / 304.8)} ft, ${t.weightLb === null ? "-" : Math.round(t.weightLb)} lb`),
      checks: read.design.map((d) => `${d.target}: ${d.status}, ${d.why}`),
      screws: read.screws.map((s) => `${s.use}: ${s.net} ${s.screw}, order ${s.order}`),
      clearPunchouts: read.passages.filter((p) => p.use === "open").map((p) => `${Math.round(p.zMm / IN)} in up`),
      findings: read.findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 3. Steel joists on the two long walls, and what they bring down.
    const floor = structural.frameFloor(ctx, { floor: deck, joistSize: "1000S162-54", rimSize: "1000T125-54", spacing: inch(16), direction: 90, supports: [south, north] });
    const transfer = structural.gravityTransfer(ctx, { framing: [floor], floorLoads: { dead: { psf: 10, source: "SAMPLE dead load takeoff" }, live: { psf: 40, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } } });
    const joist = structural.steelMember({
      designation: "1000S162-54", fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H", method: "ASD", lengthFt: (D - 6) / 12, lyIn: 12, ltIn: 12, bracingSource: "SAMPLE: deck screwed to the top flange at 12 in",
      axialLb: 0, uniformPlf: (50 * 16) / 12, combination: "D + L", loadSource: "10 psf dead and 40 psf live (SAMPLE) at 16 in", service: { uniformPlf: (40 * 16) / 12, spanOver: 360, source: "SAMPLE: live load, L/360" },
      end: { kind: "connector", source: "SAMPLE: clip angle and web stiffener at each bearing" },
    });
    ctx.report("3. Floor joists", { transfer, joist: joist.checks.map((c) => `${c.label}: ${c.ratio === null ? c.status : c.ratio.toFixed(2)}`), passes: joist.passes });

    // 4. Compared, not chosen.
    const sections = structural.steelSections({
      member: { fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H", method: "ASD", lengthFt: WALL / 12, lyIn: 48, ltIn: 48, bracingSource: "bridging at 48 in", axialLb: 600, uniformPlf: 24, combination: "D + 0.6W", loadSource: SAMPLE, service: { uniformPlf: 16, spanOver: 360, source: SAMPLE }, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, seat: { gapIn: 0.125, source: SAMPLE } } },
      candidates: [{ designation: "600S162-33", fyKsi: 33 }, { designation: "600S162-43", fyKsi: 33 }, { designation: "600S162-54" }, { designation: "362S162-43", fyKsi: 33 }],
    });
    // A product's printed properties beside what its sizes give. The second record has the thickness of the next row of the table.
    const product = (thicknessIn: number) => ({
      designation: "600S162-54", maker: "SAMPLE, from no maker", fyKsi: 50, fuKsi: 65, source: "SAMPLE: a made-up table", status: "unverified" as const, dimensions: { flangeIn: 1.625, lipIn: 0.5, thicknessIn },
      published: { areaIn2: 0.556, ixIn4: 2.86, sxIn3: 0.953, iyIn4: 0.18, jIn4: 0.000594, edition: "S100-16" as const, source: "SAMPLE: a made-up table" },
    });
    ctx.report("4b. Printed against its sizes", [0.0566, 0.0713].map((t) => structural.steelProductCheck(product(t)).map((r) => `${r.label}: printed ${r.published}, sizes give ${r.calculated === null ? r.why : r.calculated.toPrecision(3)}, ${r.status}`)));
    // Other shapes bent from sheet: properties, and the outline to draw one with. Nothing here checks a Z's or a hat's strength.
    const sheet = { thicknessIn: 0.0713, radiusIn: 0.107, source: SAMPLE };
    const girt = structural.steelSection({ kind: "z", webIn: 8, flangeIn: 2.5, lipIn: 0.9, lipAngleDeg: 50, ...sheet });
    const drawn = building.beam(ctx, { level: l2, from: at(-24, 0), to: at(-24, D), outline: (girt.outline ?? []).map((p) => ({ x: inch(p.x - girt.boxIn.width / 2), y: inch(p.y - girt.boxIn.depth) })), label: "Z girt (SAMPLE, not checked)" });
    ctx.report("4c. Other shapes", {
      drawn, ...Object.fromEntries([girt, structural.steelSection({ kind: "hat", depthIn: 1.5, topIn: 2, brimIn: 0.75, webAngleDeg: 70, ...sheet }), structural.steelSection({ kind: "angle", legsIn: [2, 3], ...sheet }), structural.steelSection({ kind: "pair", of: { kind: "designation", designation: "600S162-54" }, arrangement: "back_to_back" })]
        .map((r) => [r.name, { symmetric: r.symmetry, area: r.properties.areaIn2, ix: r.properties.ixIn4, iy: r.properties.iyIn4, ixy: r.properties.ixyIn4, j: r.properties.jIn4, cw: r.properties.cwIn6, shearCenter: r.properties.shearCenterIn, strength: r.checks }])),
    });
    // The same stud by S100's two methods. The Direct Strength Method reads local buckling from a catalog, or from a run you state.
    const stud = { designation: "600S162-54", fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H", method: "ASD" as const, lengthFt: WALL / 12, lyIn: 48, ltIn: 48, bracingSource: "bridging at 48 in", axialLb: 600, uniformPlf: 24, combination: "D + 0.6W", loadSource: SAMPLE };
    const pressed = (m: Parameters<typeof structural.steelMember>[0]) => { const c = structural.steelMember(m).checks.find((x) => x.key === "compression"); return `${c?.status}, ${c?.capacity ? `${Math.round(c.capacity)} lb` : c?.how} (${c?.clause})`; };
    const run = { action: "compression" as const, section: { webIn: 7.25, flangeIn: 1.625, lipIn: 0.5, thicknessIn: 0.0566, radiusIn: 0.0849 }, localKsi: 9.8, localHalfWaveIn: 5.5, program: "SAMPLE: CUFSM 5", date: "2026-12-29", source: SAMPLE };
    ctx.report("4a. Two methods", {
      effectiveWidth: pressed(stud), directStrength: pressed({ ...stud, directStrength: {} }),
      notInTheCatalog: pressed({ ...stud, designation: "725S162-54", directStrength: {} }), stated: pressed({ ...stud, designation: "725S162-54", directStrength: { stated: [run] } }),
    });
    const walls = structural.steelWallOptions(ctx, framing, [{ name: "as framed" }, { name: "43 mil studs", stud: "600S162-43" }, { name: "68 mil studs", stud: "600S162-68", track: "600T125-68" }, { name: "24 in spacing", spacingMm: 24 * IN }]);
    const screws = structural.steelScrews({ head: { thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65 }, far: { thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65 }, screw: { size: "No. 10-16", diameterIn: 0.19, nominalShearLb: 1500, source: "SAMPLE, from no maker" }, count: 4, shearLb: 450, loadSource: "SAMPLE: joist reaction into a clip", method: "ASD", spacingIn: 0.75, edgeIn: 0.5 });
    const strap = structural.steelStrapWall({
      basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 3000, combination: "SAMPLE: 1.2D + 1.0E", loadSource: SAMPLE,
      strap: { widthIn: 4, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1, ry: 1.5, rt: 1.2, source: "SAMPLE: 43 mil, Grade 33" }, strapEnd: { kind: "welded", availableLb: 10_000, source: SAMPLE },
      chord: { designation: "600S162-68", count: 2, fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H", gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: "SAMPLE: bridging at mid-height", end: { kind: "connector", source: SAMPLE } },
      holdDown: { availableLb: 9000, stretchIn: 0.1, source: SAMPLE }, shearAnchorage: { availableLb: 8000, source: SAMPLE }, drift: { amplify: 3.5, limitIn: 2.7, source: SAMPLE },
      // The building's lean adds to the shear. Say it is in there, give the B2 that adds it, or say why none is needed.
      sway: { kind: "included", source: "SAMPLE: second-order lateral analysis" },
    });
    // Under S400-20 the wall's finish adds to what the chords, hold-downs and track hold, and not to the strap's own ends.
    const strap2020 = structural.steelStrapWall({
      edition: "2020", finish: { kind: "stated", meanPlf: 500, source: "SAMPLE: finish test report" },
      basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 5640, combination: "SAMPLE: 1.2D + 1.0E", loadSource: SAMPLE,
      strap: { widthIn: 4, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 2, ry: 1.1, rt: 1.1, source: "SAMPLE: 54 mil, Grade 50" }, strapEnd: { kind: "welded", availableLb: 30_000, source: SAMPLE },
      chord: { designation: "600S250-97", count: 2, fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H", gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: "SAMPLE: bridging at mid-height", end: { kind: "connector", source: SAMPLE } },
      holdDown: { availableLb: 26_000, stretchIn: 0.1, source: SAMPLE }, shearAnchorage: { availableLb: 24_000, source: SAMPLE }, drift: { amplify: 3.5, limitIn: 2.7, source: SAMPLE },
      sway: { kind: "factor", b2: 1.08, method: "LRFD", source: "SAMPLE: story 1, east-west, 1.2D + 1.0E" },
    });
    const prescriptive = structural.steelPrescriptive({ stories: 1, storyHeightFt: 9.1, studLengthFt: WALL / 12, meanRoofHeightFt: 12, wind: { mph: 115, exposure: "B" }, seismicCategory: "B" });
    ctx.report("4. Choices", {
      walls: walls.map((w) => `${w.name}: ${w.verdict}${w.weightLb ? `, ${Math.round(w.weightLb)} lb` : ""}${w.reasons[0] ? `, ${w.reasons[0]}` : ""}`),
      strapWall: { edition: strap.edition, passes: strap.passes, lean: strap.sway?.kind, compare: strap.checks.flatMap((c) => (c.caution ? [`${c.label}: ${c.caution}`] : [])), holdDownLb: Math.round(strap.upliftLb), stillNeeds: strap.external.length },
      strapWall2020: { edition: strap2020.edition, passes: strap2020.passes, shearWithLeanLb: Math.round(strap2020.sway?.shearLb ?? 0), strapEndsLb: Math.round(strap2020.designTensionLb), chordsAndTrackLb: Math.round(strap2020.expected?.wallShearLb ?? 0), factor: strap2020.expected?.factor, finishSetBy: strap2020.expected?.governs, holdDownLb: Math.round(strap2020.upliftLb) }, prescriptive: prescriptive.verdict, sections: sections.map((s) => `${s.designation}: ${s.verdict}, ${s.reason}`), screws: { shear: `${Math.round(screws.demand ?? 0)} of ${Math.round(screws.capacity ?? 0)} lb`, joint: screws.passes } });

    // 5. The checks pass, and the wall is still open: the connections, anchorage and the rest are worked out elsewhere, so say where.
    const open = structural.steelWallOf(ctx, framing).unresolved;
    structural.steelWall(ctx, spec(south, 18, true));
    // An acceptance is for these loads only. A higher wind makes it stale; putting it back makes it current.
    structural.acceptSteelWall(ctx, framing);
    const accepted = structural.steelWallOf(ctx, framing).choice;
    structural.steelWall(ctx, spec(south, 22, true));
    const higherWind = structural.steelWallOf(ctx, framing).choice;
    structural.steelWall(ctx, spec(south, 18, true));
    ctx.report("5. Acceptance", { openBefore: open, accepted, higherWind, putBack: structural.steelWallOf(ctx, framing).choice });
    ctx.label(`Steel framing: ${read.members.length} pieces in the south wall, ${read.design.filter((d) => d.status === "ok").length} of ${read.design.length} member checks pass. SAMPLE values, not for construction.`);
  },
});
