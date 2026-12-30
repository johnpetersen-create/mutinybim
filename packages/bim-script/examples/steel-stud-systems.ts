// SPDX-License-Identifier: Apache-2.0
/**
 * One cold-formed steel wall carried all the way: its members, and everything
 * around them that a wall needs before it is a design.
 *
 * A 28 ft bearing wall with a window, joists that miss its studs, uplift, a
 * tall strap-braced bay and a sheathed panel.
 *
 * 1. A selected stud product: its maker's dimensions and strength stand in for
 *    the generic section in the drawing, the checks and the takeoff. It is
 *    marked unverified, so the acceptance says so.
 * 2. The wall's systems (structural.steelWall, systems): joists landing on the
 *    top track, head and sill track, the header as assembled, uplift, anchors
 *    and two bracing panels. Places, heights and sections come from the wall.
 * 3. A change to the wall: joists moved in line, and a taller uplift, each
 *    worked out again.
 * 4. The same calculations on their own: a joist over three supports with a
 *    cantilever (structural.steelSpans), two studs as one column
 *    (structural.steelBuiltUpColumn), a header (structural.steelHeader), a
 *    track (structural.steelTrack), an uplift path (structural.steelUplift)
 *    and a Type II shear wall (structural.steelShearWall), a seismic one under
 *    S400-15 and S400-20, a stud end under both editions of S240, then a stud bent
 *    both ways and one under load off its shear center (structural.steelMember),
 *    alone and with compression, and a clip by its document's limits
 *    (structural.steelConnector).
 * 5. The prescriptive standard for a whole house, with what is still missing.
 *
 * Loads, connection strengths and table values are SAMPLE numbers. The table
 * values are not the standards': read those yourself and cite the row.
 *
 * Run it: `npm run example -- steel-stud-systems`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const IN = 25.4;
const X0 = 1560 * 12;
const Y0 = -520 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const L = 336;
const H = 109;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const NOT_A_TABLE = "SAMPLE, not a standard's value";

/** ClarkDietrich's published stud and track, as far as this wall needs them. Compare with the current page before use. */
const CATALOG = "ClarkDietrich structural stud and track pages, read 2026-12-26";
const products = [
  { designation: "600S162-54", maker: "ClarkDietrich", productId: "600S162-54 (50 ksi)", fyKsi: 50, fuKsi: 65, source: CATALOG, status: "unverified" as const, selected: true, dimensions: { webIn: 6, flangeIn: 1.625, lipIn: 0.5, thicknessIn: 0.0566, radiusIn: 0.0849 } },
  { designation: "600T125-54", maker: "ClarkDietrich", productId: "600T125-54 (50 ksi)", fyKsi: 50, fuKsi: 65, source: CATALOG, status: "unverified" as const, selected: true, // The maker prints 6.198 in outside to outside. A track's web is given between its flanges.
    dimensions: { webIn: 6.198 - 2 * 0.0566, flangeIn: 1.25, thicknessIn: 0.0566, radiusIn: 0.0849 } },
];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "component", "determination"] },
  parameters: {},
  notes: { publicNote: "Take one steel stud wall through its track, header, uplift, anchors and bracing panels from stated SAMPLE loads, and run the steel system calculations on their own." },
  run(ctx) {
    for (const [key, instrument, edition, name] of [["aisi_s100", "AISI S100", "2016", "AISI S100-16"], ["aisi_s240", "AISI S240", "2015", "AISI S240-15"]] as const) {
      const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`);
      if (!has) ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
      });
    }
    const level = building.level(ctx, { name: "CFS Systems Level", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(L, 0), thickness: inch(6.125), height: inch(H) });
    building.wallOpening(ctx, { wall, along: inch(168), sill: inch(36), width: inch(48), height: inch(44), mark: "N1" });

    // 1 and 2. The wall, its product and its systems.
    const chord = { gravityLb: 800, leastGravityLb: 300, lyIn: 48, ltIn: 48, bracingSource: "SAMPLE: bridging at 48 in", end: { kind: "connector" as const, source: "SAMPLE: hold-down on each chord" } };
    const spec = (joistsFromIn: number, upliftLb: number) => ({
      wallId: wall, products,
      layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, bearing: "bearing" as const, header: "800S162-68", jacks: 1, kings: 1, punchouts: structural.steelPunchouts("standard", "600S162-54", products), bridging: { kind: "channel" as const, designation: "150U050-54", maxSpacingMm: 48 * IN } },
      design: {
        method: "ASD" as const, combination: "SAMPLE: D + L, and D + 0.6W taken together", loadSource: SAMPLE, fyKsi: 50, fuKsi: 65, trackFuKsi: 65, trackFyKsi: 50, materialSource: "SAMPLE: ASTM A1003 ST50H",
        studAxialLb: 600, transversePsf: 18, servicePsf: 12, spanOver: 240, headerPlf: { "*": 450 }, headerServicePlf: { "*": 360 }, seat: { gapIn: 0.125, source: SAMPLE },
        bracing: { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["*"], source: SAMPLE },
        separately: { connections: "SAMPLE: clip and sheathing screws, calculation C-4" },
      },
      systems: {
        landing: { spacingMm: 16 * IN, firstMm: joistsFromIn * IN, loadLb: 120, source: "SAMPLE: joist reactions" },
        openings: { bracedIn: "held" as const, bracingSource: "SAMPLE: board screwed to the track's legs at 12 in", end: { availableLb: 400, source: "SAMPLE: detail 2/S-900" } },
        header: { assembly: "box" as const, detail: "SAMPLE: detail 4/S-900", topTrackFlanges: "down_over_header" as const, ends: { availableLb: 1600, source: "SAMPLE: detail 4/S-900" } },
        uplift: {
          combination: "SAMPLE: 0.6D + 0.6W", source: "SAMPLE: roof uplift less dead load", studLb: upliftLb, headerPlf: 60, offAnchorIn: 4,
          screws: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, count: 2, edgeIn: 0.6, source: "SAMPLE, from no maker" }, opening: { headerTieLb: 500, holdDownLb: 900, kingNetAreaIn2: 0.3, source: "SAMPLE: detail 6/S-900" },
        },
        anchors: { spacingMm: 32 * IN, shearLb: 900, tensionLb: 1200, bearingLb: 4000, source: "SAMPLE: detail 5/S-900, least of anchor, concrete and washer" },
        panels: [
          {
            kind: "strap" as const, name: "A", fromMm: 0, toMm: 48.8125 * IN, shearLb: 420, combination: "SAMPLE: 0.6D + 0.6W", loadSource: SAMPLE, basis: "other" as const, chord: { ...chord, count: 1 as const },
            strap: { widthIn: 2, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1 as const, source: "SAMPLE: 43 mil, Grade 33" }, strapEnd: { kind: "welded" as const, availableLb: 2500, source: "SAMPLE: detail 3/S-900" },
            // Over twice as tall as long, so the chords bend as a frame with the top track lying flat between them.
            frame: { topInertiaIn4: 0.05, topAreaIn2: 0.48, holdDownHeightIn: 10, source: "SAMPLE: top track, and a 10 in hold-down" },
            holdDown: { availableLb: 3500, stretchIn: 0.1, source: "SAMPLE, from no maker" }, shearAnchorage: { availableLb: 1500, source: SAMPLE }, drift: { amplify: 1, limitIn: H / 200, source: "SAMPLE: height over 200" },
          },
          {
            kind: "sheathed" as const, name: "B", fromMm: 239.1875 * IN, toMm: L * IN, shearLb: 1200, combination: "SAMPLE: 0.6D + 0.6W", loadSource: SAMPLE, basis: "other" as const, chord: { ...chord, count: 1 as const },
            sheathing: { material: "wood" as const, nominalPlf: 900, table: { document: NOT_A_TABLE, table: "SAMPLE table", row: "SAMPLE row, 6 in edges", maxAspect: 2, minMils: 33 }, blocked: true, edgeScrewIn: 6, stiffness: { thicknessIn: 0.4375, panel: "osb" as const, gKsi: 200, source: SAMPLE }, detail: "SAMPLE: detail 7/S-900" },
            holdDown: { availableLb: 3500, stretchIn: 0.1, source: "SAMPLE, from no maker" }, shearAnchorage: { availableLb: 2000, source: SAMPLE }, collector: { share: 0.6, availableLb: 1500, source: SAMPLE }, drift: { amplify: 1, limitIn: H / 200, source: "SAMPLE: height over 200" },
          },
        ],
      },
    });
    const framing = structural.steelWall(ctx, spec(5, 150));
    const read = structural.steelWallOf(ctx, framing);
    ctx.report("2. The wall", {
      framed: read.complete, engineering: read.engineering, studs: read.members.filter((m) => m.role.endsWith("stud")).length,
      checks: read.design.map((d) => `${d.target}: ${d.status}, ${d.why}`), items: read.separate.map((i) => `${i.label}: ${i.status}, ${i.why}`), panels: read.panels.map((p) => `${p.name}: ${p.made}, ${p.status}, hold-down ${Math.round(p.holdDownLb ?? 0)} lb`), open: read.unresolved,
    });
    structural.acceptSteelWall(ctx, framing, { despite: "SAMPLE: products still to be compared with the maker's current sheets" });

    // 3. The wall changes, and so does the answer.
    const top = (r: ReturnType<typeof structural.steelWallOf>) => r.design.find((d) => d.target.startsWith("Top track"));
    const before = top(read);
    structural.steelWall(ctx, spec(0.8125, 150));
    const inLine = structural.steelWallOf(ctx, framing);
    structural.steelWall(ctx, spec(5, 1500));
    const pulled = structural.steelWallOf(ctx, framing);
    structural.steelWall(ctx, spec(5, 150));
    ctx.report("3. Changes", {
      joistsBetweenStuds: before?.why, joistsInLine: top(inLine)?.why, acceptanceThen: inLine.choice, tenTimesTheUplift: pulled.design.filter((d) => d.status === "over").map((d) => `${d.target}: ${d.why}`), putBack: structural.steelWallOf(ctx, framing).choice,
    });

    // 4. The calculations on their own.
    const steel = { fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H", method: "ASD" as const, combination: "SAMPLE: D + L", loadSource: SAMPLE };
    const say = (r: { readonly passes: boolean; readonly checks: readonly { readonly label: string; readonly ratio: number | null; readonly status: string }[] }) => `${r.passes ? "passes" : "does not pass"}: ${r.checks.map((c) => `${c.label} ${c.ratio === null ? c.status : c.ratio.toFixed(2)}`).join(", ")}`;
    const joist = structural.steelSpans({
      ...steel, designation: "1000S162-54", spansFt: [12, 14], rightOverhangFt: 2, bearingIn: [1.5, 3.5, 3.5], steadyPlf: 13.3, patternPlf: 53.3, braces: { topIn: "held", bottomIn: 48, source: SAMPLE }, freeEndHeld: true, holdDown: { availableLb: 300, source: SAMPLE },
      service: { steadyPlf: 0, patternPlf: 53.3, spanOver: 360, source: "SAMPLE: L/360" },
    });
    const pair = { ...steel, designation: "600S162-54", heightFt: 9, lyIn: 54, ltIn: 54, bracingSource: SAMPLE, axialLb: 9000, ends: { kind: "seated" as const, gapIn: 0.0625, source: SAMPLE } };
    const together = structural.steelBuiltUpColumn({ ...pair, fasteners: { spacingIn: 12, availableLb: 900, source: "SAMPLE, from no maker" } });
    const apart = structural.steelBuiltUpColumn({ ...pair, fasteners: { spacingIn: 48, availableLb: 900, source: "SAMPLE, from no maker" } });
    // Back to back, with a load 4 in clear of a jack: open until someone says what shows each web takes half of it.
    const backToBack = { ...steel, designation: "800S162-54", assembly: "back_to_back" as const, detail: "SAMPLE: detail 6/S-900", spanFt: 5, uniformPlf: 200, bearingIn: 1.625, concentrated: { loadLb: 270, lengthIn: 1.625, clearIn: 4 }, fasteners: { spacingIn: 3, gaugeIn: 5, tensionLb: 3000, source: SAMPLE }, service: { uniformPlf: 150, spanOver: 360, source: SAMPLE } };
    const pairedHeaders = [structural.steelHeader(backToBack), structural.steelHeader({ ...backToBack, webShare: { each: "half", flanges: "fastened", source: "SAMPLE: detail 6/S-900" } })].map((r) => { const end = r.checks.find((c) => c.key === "end"); return end?.capacity ? `end holds ${Math.round(end.capacity)} lb` : `end ${end?.status ?? "missing"}`; });
    const header = structural.steelHeader({ ...steel, designation: "1000S162-54", assembly: "box", detail: "SAMPLE: detail 4/S-900", spanFt: 6.25, uniformPlf: 450, bearingIn: 3, concentrated: { loadLb: 600, lengthIn: 1.625 }, topTrack: { thicknessIn: 0.0566, flangeIn: 1.25, flanges: "down_over_header" }, service: { uniformPlf: 600, spanOver: 360, source: SAMPLE } });
    const track = structural.steelTrack({ ...steel, designation: "600T150-54", use: "between_studs", spanIn: 16, spans: 3, points: [{ atIn: 5, loadLb: 250 }] });
    const uplift = structural.steelUplift({
      method: "ASD", combination: "SAMPLE: 0.6D + 0.6W", loadSource: SAMPLE, materialSource: SAMPLE, upliftLb: 220, stud: { designation: "600S162-54", fyKsi: 50, fuKsi: 65 }, track: { designation: "600T150-54", fyKsi: 50, fuKsi: 65 },
      screws: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, count: 2, source: "SAMPLE, from no maker", edgeIn: 0.6 }, base: { kind: "track", anchorSpacingIn: 32, studSpacingIn: 16, offAnchorIn: 4, anchorLb: 1500, source: SAMPLE },
    });
    // A clip by the document its strengths come from, on the steel it was given for and on thinner steel.
    const clip = (supportMils: number) => structural.steelConnector({
      method: "ASD", combination: "SAMPLE: D + L", loadSource: SAMPLE, demand: { downLb: 900, alongLb: 100 },
      product: { kind: "clip", name: "SAMPLE clip, from no maker", document: "SAMPLE: calculation C-4, by the project", evidence: "calculated", method: "ASD", strengths: { downLb: 1800, alongLb: 500 }, limits: { substrate: "steel", supportMils: 54, supportScrews: { size: "No. 10", count: 4 }, edgeIn: 0.5 } },
      installed: { substrate: "steel", supportMils, supportScrews: { size: "No. 10", count: 4 }, edgeIn: 0.6, source: "SAMPLE: detail 3/S-900" },
    });
    const perforated = structural.steelShearWall({
      basis: "other", method: "ASD", type: "II", heightFt: 9, lengthFt: 16, segmentsFt: [5, 6], openingHeightFt: 4, shearLb: 2400, combination: "SAMPLE: 0.6D + 0.6W", loadSource: SAMPLE,
      sheathing: { material: "wood", nominalPlf: 900, table: { document: NOT_A_TABLE, table: "SAMPLE table", row: "SAMPLE row, 6 in edges", maxAspect: 2, minMils: 33 }, blocked: true, edgeScrewIn: 6, detail: "SAMPLE: detail 7/S-900" }, framing: { stud: "600S162-54", track: "600T125-54", fyKsi: 50, spacingIn: 16 },
      chord: { ...chord, designation: "600S162-54", count: 2, fyKsi: 50, fuKsi: 65, materialSource: SAMPLE }, holdDown: { availableLb: 4500, stretchIn: 0.1, source: SAMPLE }, shearAnchorage: { availableLb: 4000, source: SAMPLE }, collector: { share: 0.5, availableLb: 2000, source: SAMPLE }, anchorageUplift: { availablePlf: 500, source: SAMPLE },
      // The standards have no equation for a Type II wall's movement, so a test or an analysis of this wall states it.
      measured: { deflectionIn: 0.21, shearLb: 2600, heightFt: 9, lengthFt: 16, withHoldDown: true, source: "SAMPLE: finite element model, by the project" }, drift: { amplify: 1, limitIn: 0.54, source: "SAMPLE: H/200" },
    });
    // One seismic wall under each edition. S400-20 works out from the finish what the chords and hold-downs hold, and asks for the building's lean.
    const quake = {
      basis: "seismic" as const, method: "LRFD" as const, heightFt: 9, lengthFt: 8, shearLb: 2800, combination: "SAMPLE: 1.2D + 1.0E", loadSource: SAMPLE,
      sheathing: { material: "wood" as const, nominalPlf: 900, table: { document: NOT_A_TABLE, table: "SAMPLE table", row: "SAMPLE row, 6 in edges", maxAspect: 2, minMils: 33 }, blocked: true, edgeScrewIn: 6, stiffness: { thicknessIn: 0.4375, panel: "osb" as const, gKsi: 200, source: SAMPLE }, detail: "SAMPLE: detail 7/S-900" },
      framing: { stud: "600S162-54", track: "600T125-54", fyKsi: 50, spacingIn: 16 }, chord: { ...chord, designation: "600S162-68", count: 2 as const, fyKsi: 50, fuKsi: 65, materialSource: SAMPLE },
      holdDown: { availableLb: 15_000, stretchIn: 0.1, source: SAMPLE }, shearAnchorage: { availableLb: 14_000, source: SAMPLE }, collector: { share: 0.5, availableLb: 8000, source: SAMPLE }, drift: { amplify: 4, limitIn: 2.7, source: "SAMPLE: 2.5% of the height" },
    };
    const quakes = [structural.steelShearWall(quake), structural.steelShearWall({
      ...quake, edition: "2020", finish: { kind: "stated", meanPlf: 220, source: "SAMPLE: board on the other face, from its test report" }, sway: { kind: "factor", b2: 1.08, method: "LRFD", source: "SAMPLE: story 1, east-west" },
    })];
    // S240-20 counts a wider track leg under a stud away from openings.
    const seated = (edition: "2015" | "2020") => structural.steelMember({ ...steel, edition, designation: "600S162-54", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: SAMPLE, axialLb: 0, uniformPlf: 60, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, flangeIn: 2 } }).checks.find((c) => c.key === "end");
    // Two studs say how they are put together. Back to back beside an opening they can also punch through the track.
    const paired = (pair: "back_to_back" | "back_to_back_jamb") => structural.steelMember({ ...steel, edition: "2020", designation: "600S162-54", count: 2, lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: SAMPLE, axialLb: 0, uniformPlf: 60, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, flangeIn: 1.25, pair } }).checks.find((c) => c.key === "end");
    // A loaded stud beside an opening takes the lower of two rules, and which one that is can differ between ASD and LRFD.
    const jambEnd = (method: "ASD" | "LRFD") => structural.steelMember({ ...steel, method, edition: "2020", designation: "600S162-68", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: SAMPLE, axialLb: 600, uniformPlf: 60, end: { kind: "track", thicknessIn: 0.0713, fuKsi: 65, place: "opening_lips" } }).checks.find((c) => c.key === "end");
    const stud = { ...steel, designation: "600S162-54", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: SAMPLE, uniformPlf: 24, service: { uniformPlf: 16, spanOver: 240, source: SAMPLE }, end: { kind: "connector" as const, source: SAMPLE } };
    const bothWays = structural.steelMember({ ...stud, axialLb: 800, weakAxis: { uniformPlf: 5, spanIn: 54, compresses: "lips", servicePlf: 5, source: SAMPLE } });
    const offCenter = structural.steelMember({ ...stud, axialLb: 0, twist: { offsetIn: 0.8, source: SAMPLE } });
    // Compression with twist is past S100 H4. The engineer chooses the second-order analysis, or it stays unchecked.
    const loaded = { ...stud, axialLb: 800, uniformPlf: 16 };
    const both = (combined?: { source: string }) => structural.steelMember({ ...loaded, twist: { offsetIn: 0.8, source: SAMPLE, ...(combined ? { combined } : {}) } }).checks.find((c) => c.key === "twist");
    ctx.report("4. On their own", {
      joist: say(joist), columnTiedAt12: `${together.acts}, ${say(together)}`, columnTiedAt48: `${apart.acts}: ${apart.why[0] ?? ""}`, header: say(header), pairedHeaders, track: say(track), uplift: say(uplift),
      clip: say(clip(68)), clipOnThinSteel: say(clip(33)),
      typeTwoWall: `opening factor ${perforated.openingFactor.toFixed(3)}, ${say(perforated)}`, seismicWall: quakes.map((r) => `S400-${r.edition.slice(2)}: chords and hold-downs hold ${Math.round(r.designShearLb)} lb${r.expected ? `, ${r.expected.factor.toFixed(3)} times nominal` : ""}, ${say(r)}`), studEndInTrack: [seated("2015"), seated("2020"), paired("back_to_back"), paired("back_to_back_jamb")].map((c) => `${c?.clause}: ${Math.round(c?.capacity ?? 0)} lb`), loadedEndBesideOpening: (["ASD", "LRFD"] as const).map((m) => { const c = jambEnd(m); return `${m}, ${c?.clause}: ${Math.round(c?.capacity ?? 0)} lb`; }),
      studBothWays: say(bothWays), studOffCenter: say(offCenter), compressedAndTwisted: { asked: both()?.how, chosen: both({ source: SAMPLE })?.how },
    });

    // 5. The prescriptive standard. It says what is missing, and a value outside a limit ends it.
    const house = {
      scope: ["walls", "floors"] as const, stories: 2, storyHeightFt: 9.1, studLengthFt: H / 12, meanRoofHeightFt: 24, wind: { mph: 115, exposure: "B" as const }, groundSnowPsf: 25, seismicCategory: "B" as const, floorDeadPsf: 10, floorLivePsf: 40, roofDeadPsf: 12, wallDeadPsf: 10, roofSlopePer12: 6,
      members: [{ member: "First floor studs", requiredMils: 43, providedMils: 54, source: "SAMPLE: the table for these loads, read by the engineer", designation: "550S162-54", fyKsi: 50, trackMils: 54 }],
      spans: [{ member: "Floor joists", use: "floor_joist" as const, table: "SAMPLE: table D3-1", row: "SAMPLE: 16 in, 40 psf", spanFt: 14, bearing: { lengthIn: 1.5, interior: false }, allowed: [{ designation: "800S162-54", spanFt: 13 }, { designation: "1000S162-43", spanFt: 14.5 }, { designation: "1000S162-54", spanFt: 17 }] }],
    };
    const first = structural.steelPrescriptive(house);
    ctx.report("5. Prescriptive", { verdict: first.verdict, joist: first.picks[0]?.lightest, missing: first.missing, withFourStories: structural.steelPrescriptive({ ...house, stories: 4 }).verdict });
    ctx.label(`Steel wall and its systems: ${read.engineering}. SAMPLE values, not for construction.`);
  },
});
