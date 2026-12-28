// SPDX-License-Identifier: Apache-2.0
/**
 * How deep a house's footings bear below the ground, and the bolts through its
 * sill plates.
 *
 * 1. A 28 ft x 20 ft house on 8 in stem walls, with a post pad inside, laid
 *    out from its walls.
 * 2. The ground: the undisturbed surface falls 10 in from west to east, and
 *    the finished ground is built up level. The lower of the two counts.
 * 3. A frost depth from a state table is for information only: it checks nothing.
 * 4. A confirmed 22 in frost depth, to see which footings are too shallow.
 * 5. The confirmed 18 in frost depth, the least depth in IRC 2021 R403.1.4,
 *    an exception for the inside pad, and sill bolts by R403.1.6, in plates
 *    cut to 16 ft, each bolt checked where it stands to ACI 318-19 and the NDS.
 * 6. What a bank close to the south wall, and twice the shear, would show.
 * 7. The same bolts with nothing said of their strength: placed is not checked.
 * 8. A hold-down followed from its strap to the footing, with a cast-in anchor
 *    and then with an adhesive one too short for the load.
 * 9. Insulation in place of depth where the frost goes deeper (IRC R403.3),
 *    and the foundation's height over the street gutter (R403.1.7.3).
 *
 * Every depth and source is a SAMPLE, not a design. Nothing is moved.
 *
 * Run it: `npm run example -- foundation-frost-depth`.
 */
import { building, civil, defineScript, structural, units, type FoundationDepthInfo, type FoundationDepthSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const X0 = 1700;
const Y0 = -900;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const inches = (m: { value: number } | null) => (m === null ? "not known" : `${(m.value / 0.0254).toFixed(1)} in`);

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Measure how deep a small house's footings bear below the ground beside them, against SAMPLE frost and least depths, and lay out its sill bolts." },
  run(ctx) {
    // The IRC edition the least depth and the bolt rule come from. Only a model without one gets a SAMPLE.
    if (!ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.irc")) ctx.edit({
      type: "record_determination", determinationId: "det-code-structural-irc-sample", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "Structural Code of Record: IRC 2021 (SAMPLE)", value: "IRC 2021",
      inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
    });

    // 1. The house and its foundation.
    const level = building.level(ctx, { name: "Frost example", elevation: ft(0) });
    const wall = (a: [number, number], b: [number, number]) => building.wall(ctx, { level, from: at(...a), to: at(...b), thickness: inch(5.5), height: ft(9) });
    const walls = [wall([0, 0], [28, 0]), wall([28, 0], [28, 20]), wall([28, 20], [0, 20]), wall([0, 20], [0, 0])];
    const [south, east, north, west] = walls as [string, string, string, string];
    building.door(ctx, { wall: south, along: ft(9), width: inch(36), height: inch(80) });
    const post = building.column(ctx, { level, at: at(14, 10), width: inch(5.5), depth: inch(5.5), height: ft(9), material: "wood", mark: "Inside post" });
    const strip = { width: inch(16), thickness: inch(8), top: inch(-24) };
    const laid = structural.layFoundation(ctx, {
      level,
      walls: walls.map((w, i) => ({ wall: w, strip: { ...strip, mark: `YF${i + 1}` }, stem: { thickness: inch(8), mark: `YS${i + 1}` } })),
      columns: [{ column: post, pad: { width: inch(36), thickness: inch(12), top: inch(-12), mark: "YP1" }, pedestal: { width: inch(12), mark: "YD1" } }],
    });
    for (const w of walls) structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });

    // 2. The ground, as two surfaces from their own points alone. Elevations are on the levels' zero.
    const ground = (id: string, name: string, role: "existing" | "proposed", west: number, east: number) => civil.buildGradingSurface(ctx, {
      id, name, role, level, featureLineIds: [], spotPoints: ([[-10, -10, west], [38, -10, east], [38, 30, east], [-10, 30, west]] as const).map(([x, y, z]) => ({ ...at(x, y), elevation: inch(z) })),
    });
    // The same finished ground falling 12 ft at 1 in 1 from a foot south of the south wall. Used in step 6 alone.
    const banked = civil.buildGradingSurface(ctx, {
      id: "gs-frost-banked", name: "Finished ground with a bank", role: "proposed", level, featureLineIds: [],
      spotPoints: [-60, 90].flatMap((x) => ([[-60, -150], [-13, -150], [-1, -6], [80, -6]] as const).map(([y, z]) => ({ ...at(x, y), elevation: inch(z) }))),
    });
    const undisturbed = ground("gs-frost-undisturbed", "Undisturbed ground", "existing", -3, -13);
    const finished = ground("gs-frost-finished", "Finished ground", "proposed", -6, -6);

    // 3. A depth for information only.
    const strips = [south, east, north, west].map((w) => laid.made.strips[w] ?? "");
    const spec: FoundationDepthSpec = {
      jurisdiction: "SAMPLE County", grade: { surfaces: [undisturbed, finished] },
      footings: strips.map((id) => ({ id, place: "exterior" as const })),
      // The pad inside is left out here on purpose. A footing nearby that is neither listed nor left out is reported.
      leftOut: [{ id: laid.made.pads[post] ?? "", reason: "SAMPLE: reviewed in step 5" }],
      frost: { depthIn: 24, status: "informational", source: "SAMPLE: a state-wide climate table" },
    };
    const review = structural.foundationDepth(ctx, spec);
    const report = (title: string) => {
      const r = structural.foundationDepthOf(ctx, review);
      ctx.report(title, {
        everythingChecked: r.complete,
        footings: r.footings.map((f) => `${f.mark}, ${f.place}: ${inches(f.depth)} deep. Frost ${f.frost.status}${f.frost.required ? ` (${inches(f.frost.required)})` : ""}. Least depth ${f.minimum.status}${f.minimum.required ? ` (${inches(f.minimum.required)})` : ""}`),
        findings: r.findings.map((f) => `${f.severity}: ${f.message}`),
      });
      return r;
    };
    report("3. A frost depth for information only");

    // 4. A confirmed depth deeper than some footings.
    structural.foundationDepth(ctx, { ...spec, id: review, frost: { depthIn: 22, status: "confirmed", source: "SAMPLE: a deeper frost depth, to see what falls short" } });
    report("4. If the confirmed frost depth were 22 in");

    // 5. The review as it stands, with the inside pad and the sill bolts.
    const sample = { combination: "SAMPLE: 1.2D + 1.0W + L", source: "SAMPLE: the lateral design" }, service = { combination: "SAMPLE: D + 0.6W", source: "SAMPLE: the lateral design" };
    const anchors = (alongPlf: number): NonNullable<FoundationDepthSpec["anchors"]> => ({
      rule: "irc", diameterIn: 0.5, embedIn: 7, walls, stockFt: 16,
      washer: { widthIn: 3, lengthIn: 3, thicknessIn: 0.229, holeIn: 0.5625 }, seismic: { category: "B", stories: 1, source: "SAMPLE: ground motion report" },
      design: { fcPsi: 3000, kind: "headed", fyPsi: 36_000, fuPsi: 58_000, ductile: true, headAreaIn2: 0.291, plate: { specificGravity: 0.5, fcPerpPsi: 625, source: "SAMPLE: stamped lumber grade", cd: 1.6 } },
      loads: [{ walls, strength: { alongPlf, acrossPlf: 60, ...sample }, service: { alongPlf: alongPlf * 0.6, acrossPlf: 36, ...service } }],
    });
    const final: FoundationDepthSpec = {
      ...spec, id: review, leftOut: undefined, frost: { depthIn: 18, status: "confirmed", source: "SAMPLE: building official, by letter" }, geotechnical: "SAMPLE: soil report 0000",
      footings: [...spec.footings, { id: laid.made.pads[post] ?? "", place: "interior", exception: { kind: "heated_space", source: "SAMPLE: the engineer's statement that this space stays heated" } }],
      anchors: anchors(250),
    };
    structural.foundationDepth(ctx, final);
    const r = report("5. The confirmed frost depth, 18 in");
    const names: Readonly<Record<string, string>> = { [south]: "south", [east]: "east", [north]: "north", [west]: "west" };
    ctx.report("5. Sill bolts", { rule: r.boltRule, plates: r.plates.map((p) => `${names[p.wall] ?? p.wall}, ${inches(p.length)} plate: ${p.why ?? `${p.bolts} bolts, widest gap ${inches(p.widestGap)}`}`), inConcrete: `${r.bolts.filter((b) => b.into !== null).length} of ${r.bolts.length}` });
    const worst = (x: FoundationDepthInfo) => x.bolts.flatMap((bolt) => bolt.checks).filter((c) => c.ratio !== null).sort((c, d) => (d.ratio ?? 0) - (c.ratio ?? 0))[0];
    const said = (x: FoundationDepthInfo) => { const c = worst(x); return c ? `${c.label}: ${(c.ratio ?? 0).toFixed(2)} of its strength (${c.clause})` : "none checked"; };
    ctx.report("5. The bolt nearest its limit", said(r));

    // 6. Two things that don't pass, then the review put back.
    structural.foundationDepth(ctx, { ...final, grade: { surfaces: [banked] }, anchors: anchors(500) });
    const wrong = structural.foundationDepthOf(ctx, review);
    ctx.report("6. With a bank by the south wall and twice the shear", {
      slopes: wrong.footings.filter((f) => f.slope.status !== "not_applicable").map((f) => `${f.mark}: ${f.slope.status}. ${f.slope.why}`), bolt: said(wrong),
    });

    // 7. Spacing alone. The bolts read "not_checked", and so does the review.
    const { design: _design, loads: _loads, ...layout } = anchors(250);
    structural.foundationDepth(ctx, { ...final, anchors: layout });
    const placed = structural.foundationDepthOf(ctx, review);
    ctx.report("7. Bolts placed, with no strength stated", { everythingChecked: placed.complete, bolts: `${placed.bolts.filter((b) => b.strength === "not_checked").length} of ${placed.bolts.length} not checked`, findings: placed.findings.filter((f) => f.code === "strength-unchecked").map((f) => f.message) });

    // 8. A hold-down at the south wall's west end. Every strength is typed, at the load level its own source gives.
    type HoldDown = NonNullable<FoundationDepthSpec["holdDowns"]>[number];
    const steel = { fcPsi: 3000, fyPsi: 36_000, fuPsi: 58_000, ductile: true };
    const hold = (anchor: NonNullable<HoldDown["anchor"]>): HoldDown => ({
      id: "HD1", wall: south, end: "start", offsetIn: 6,
      strength: { tensionLb: 2500, alongLb: 0, acrossLb: 0, sustainedLb: 0, combination: "SAMPLE: 0.9D + 1.0W", source: "SAMPLE: the lateral design" },
      service: { tensionLb: 1500, compressionLb: 2800, combination: "SAMPLE: 0.6D + 0.6W", source: "SAMPLE: the lateral design" },
      device: { product: "SAMPLE strap", capacityLb: 2400, level: "service", source: "SAMPLE: the maker's report" },
      post: { size: "(2) 2x6", capacityLb: 2300, level: "service", source: "SAMPLE: its nailing", alongIn: 3, acrossIn: 5.5, fcPerpPsi: 625, plateSource: "SAMPLE: stamped lumber grade" },
      anchor, footing: { capacityLb: 2600, level: "service", source: "SAMPLE: the footing's own uplift check" },
    });
    const path = (anchor: NonNullable<HoldDown["anchor"]>) => {
      structural.foundationDepth(ctx, { ...final, holdDowns: [hold(anchor)] });
      const h = structural.foundationDepthOf(ctx, review).holdDowns[0];
      return h ? { result: h.status, links: h.links.map((l) => `${l.label} (${l.name}): ${l.status}${l.ratio === null ? "" : `, ${l.ratio.toFixed(2)} of its strength`}`), liftsFooting: `${h.toFooting.strengthLb ?? "?"} lb factored, ${h.toFooting.serviceLb ?? "?"} lb service` } : "not read";
    };
    ctx.report("8. A hold-down on an adhesive anchor 6 in deep", path({
      diameterIn: 0.625, embedIn: 6,
      design: {
        ...steel, kind: "adhesive", aggregateIn: 0.75, installation: { concreteAgeDays: 28, direction: "down", source: "SAMPLE: site record" },
        report: { name: "SAMPLE adhesive", number: "SAMPLE-0000", standard: "ACI 355.4", expires: "2028-01-31", checkedOn: "2026-12-26", category: "1", seismic: false, cracked: true, criticalEdgeIn: 12, bond: { crackedPsi: 500, uncrackedPsi: 1000, conditions: "SAMPLE: dry hole" }, least: { spacingIn: 3, edgeIn: 2.5, thicknessIn: 8 } },
      },
    }));
    const cast: NonNullable<HoldDown["anchor"]> = { diameterIn: 0.625, embedIn: 14, design: { ...steel, kind: "headed", headAreaIn2: 0.671 } };
    ctx.report("8. The same on a cast-in bolt 14 in deep", path(cast));

    // 9. Insulation instead of depth, and the gutter.
    const said9 = "SAMPLE: the engineer's reading";
    structural.foundationDepth(ctx, {
      ...final, holdDowns: [hold(cast)], frost: { depthIn: 42, status: "confirmed", source: "SAMPLE: a colder site" },
      footings: [...strips.map((id) => ({ id, place: "exterior" as const, exception: { kind: "insulated_shallow" as const, source: "SAMPLE: IRC 2021 R403.3" } })), ...final.footings.slice(strips.length)],
      insulation: {
        design: "irc", airFreezingIndex: { value: 1500, source: "SAMPLE: climate record" }, heated: { monthlyMeanF: 68, source: "SAMPLE: the owner" }, unheatedSpaces: { any: false, source: "SAMPLE: no garage or porch" },
        required: { verticalR: 5, wallR: 0, cornerR: 0, aIn: 0, bIn: 0, cIn: 0, depthIn: 14, source: said9 }, provided: { verticalR: 4, wallR: 0, cornerR: 0, aIn: 0, bIn: 0, cIn: 0, material: "XPS", standard: "ASTM C578 Type IV", longTermR: true, source: "SAMPLE: its label" },
        drainage: { gradeFallsAway: true, groupISoil: true, source: "SAMPLE: soil report 0000" }, termites: { veryHeavy: false, source: "SAMPLE: the building official" },
      },
      drainage: { to: "street_gutter", at: { xIn: (X0 + 14) * 12, yIn: (Y0 - 40) * 12 }, elevationIn: -30, source: "SAMPLE: site survey" },
    });
    const cold = structural.foundationDepthOf(ctx, review);
    ctx.report("9. Insulation in place of depth, one R short", { insulation: cold.insulation?.items.filter((i) => i.status !== "met").map((i) => `${i.label}: ${i.status}. ${i.why}`), footings: cold.footings.map((f) => `${f.mark}: frost ${f.frost.status}`), overGutter: `${cold.drainage?.status}: ${cold.drainage?.footings.map((f) => `${inches(f.top)} where ${inches(f.needed)} is asked for`)[0]}` });

    // The review as it stands: step 5, with the hold-down that passes.
    structural.foundationDepth(ctx, { ...final, holdDowns: [hold(cast)], insulation: undefined, drainage: undefined });
    ctx.label(`Foundation depth: ${r.footings.length} footings and ${r.bolts.length} sill bolts. SAMPLE depths, not for construction.`);
  },
});
