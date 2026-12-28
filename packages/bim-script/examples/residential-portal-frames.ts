// SPDX-License-Identifier: Apache-2.0
/**
 * Portal frames beside a garage door, by IRC 2021 R602.10.6
 * (structural.wallBracing): what to do when the piers are too short for an
 * ordinary braced panel.
 *
 * 1. The IRC Code of Record. A model with none gets a SAMPLE IRC 2021 record.
 * 2. A 20 ft x 22 ft garage with 9 ft walls and a 16 ft door: 24 in. piers.
 * 3. The front line four ways: wood structural panels (WSP), a portal frame
 *    with hold-downs (PFH), one at a garage door (PFG), and a continuously
 *    sheathed one (CS-PF). Same piers, different length counted.
 * 4. How the frame is built, item by item against the method's figure. Each of
 *    these stops the piers counting, and the finding names the item: a 2-2x10
 *    header, no word of the bolts, the strap on the sheathed face, no anchor
 *    calculation, a leg standing on a cantilever.
 * 5. Draw the framing and the footing. The studs, header and footing are now
 *    read from the model; a footing drawn 10 in. thick contradicts the 12 in.
 *    stated, so the piers stop counting until it is put back.
 * 6. Widen the door to 17 ft. The strap was read for 16 ft, so the piers stop
 *    counting until Table R602.10.6.4 is read again. Nothing is swapped.
 *    The model is left with the 16 ft door.
 *
 * The forces and table lengths are SAMPLE numbers. The hold-down and
 * strap forces are your own reading of the figure and table; one below what the
 * code starts at is refused.
 *
 * Run it: `npm run example -- residential-portal-frames`.
 */
import { building, defineScript, structural, units, type PanelConstruction, type WallBracingSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const SAMPLE = "SAMPLE: replace with your own reading of the 2021 IRC";
const [X0, Y0] = [1500, -420];
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
type Line = WallBracingSpec["lines"][number];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "component", "determination"] },
  parameters: {},
  notes: { publicNote: "Brace a wood garage's 24 in. piers by the portal frame methods of IRC 2021 R602.10.6, on SAMPLE lengths and forces, then widen the door." },
  run(ctx) {
    const isIrc = (d: unknown) => typeof d === "object" && d !== null && "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.irc";
    if (!ctx.model.ofKind("determination").some(isIrc)) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-irc-sample", subject: { kind: "model" }, key: "code_of_record.structural.irc",
        title: "Structural Code of Record: IRC 2021 (SAMPLE)", value: "IRC 2021",
        inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "SAMPLE record for the portal frame example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no IRC Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
      });
    }
    const level = building.level(ctx, { name: "Garage Level", elevation: ft(0) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: ft(9) });
    const front = wall([0, 0], [20, 0]), back = wall([0, 22], [20, 22]), left = wall([0, 0], [0, 22]), right = wall([20, 0], [20, 22]);
    const door = building.wallOpening(ctx, { wall: front, along: ft(10), width: ft(16), height: inch(84.75), sill: ft(0) });

    const alternate: NonNullable<Line["walls"][number]["alternate"]> = {
      headerFt: 8, garageDoor: true,
      holdDown: { needLb: 3500, wallFt: 9, haveLb: 3800, source: SAMPLE },
      strap: { needLb: 1100, openingFt: 16, wallFt: 9, ponyFt: 1, mph: 115, exposure: "B", studs: "2x6", haveLb: 1500, source: SAMPLE },
    };
    const PORTAL: PanelConstruction = {
      id: "PORTAL", source: SAMPLE,
      sheathing: { material: "wood_structural_panel", thicknessIn: 0.4375, faces: 1, overHeader: true, wholeLine: true },
      fasteners: { name: "8d common", eightPenny: true, edgeIn: 3, fieldIn: 3, headerGridIn: 3 },
      header: { material: "wood", widthIn: 3, depthIn: 11.25, overPanels: true, kingNails: 6, topPlateRows: 2, topPlateIn: 3 },
      posts: { size: "2x6", atOpening: 2, atEnd: 2 },
      bolts: { count: 2, diameterIn: 0.625, washer: { widthIn: 3, lengthIn: 3, thicknessIn: 0.25 }, fromEndIn: 6 },
      foundation: { on: "concrete", continuous: true, widthIn: 16, depthIn: 12, topBar: 4, bottomBar: 4, lapIn: 24 },
      details: {
        // What Tables R602.7(1) and R602.7.5 were read for, and the studs built.
        header: { by: "table", widthIn: 3, depthIn: 11.25, spanFt: 16, jacks: 1, kings: 1, mph: 115, exposure: "B", source: SAMPLE },
        studs: { jacks: 1, kings: 1, bearing: "jacks" },
        strap: { face: "opposite_sheathing", joins: "header_to_jack", eachSideOfOpening: true, onHeaderIn: 10, onJackIn: 14, least: { onHeaderIn: 9, onJackIn: 12, source: SAMPLE } },
        // Stud to device to anchor to footing: the anchor's strength is its own calculation.
        holdDowns: { at: "both_ends", on: "end_posts", device: "embedded_strap", leastPostIn: 3, anchor: { allowableLb: 4000, calcEdgeIn: 5, calcEmbedIn: 8, edgeIn: 5.5, embedIn: 8, source: SAMPLE } },
        bolts: { embedIn: 7, inPlate: "middle_third" },
        support: { on: "foundation", offset: "none" },
      },
    };
    const line = (id: string, direction: "x" | "y", walls: Line["walls"], tableFt: number, spacingFt: number): Line =>
      ({ id, direction, walls, wind: { ft: tableFt, spacingFt, source: SAMPLE }, gypsumInside: true, blocked: true, ends: { as: "hold_down", holdDownLb: 1800, source: SAMPLE } });
    let set: string | undefined;
    const brace = (method: string, built: PanelConstruction = PORTAL) => {
      set = structural.wallBracing(ctx, {
        ...(set ? { id: set } : {}),
        basis: {
          dwelling: { kind: "detached", source: SAMPLE }, wind: { mph: 115, exposure: "B", source: SAMPLE }, seismic: { sdc: "B", source: SAMPLE }, veneer: { kind: "none", source: SAMPLE },
          upliftPath: { text: "roof ties at each rafter", source: SAMPLE },
        },
        stories: [{ level, supports: "roof", heightFt: 9, eaveToRidgeFt: 6, source: SAMPLE }],
        lines: [line("A", "x", [{ wall: front, method, ...(method === "WSP" ? {} : { alternate, construction: built.id }) }], 4.5, 22), line("B", "x", [{ wall: back, method: "WSP" }], 4.5, 22), line("1", "y", [{ wall: left, method: "WSP" }], 4, 20), line("2", "y", [{ wall: right, method: "WSP" }], 4, 20)],
        constructions: [built],
      });
      return set;
    };
    const inches = (m: { readonly value: number } | null) => (m === null ? null : `${Math.round(m.value / 0.0254)} in`);
    const show = (id: string) => {
      const r = structural.wallBracingOf(ctx, id);
      const l = r.lines[0];
      return {
        status: l?.status, needed: inches(l?.required ?? null), provided: inches(l?.provided ?? null),
        piers: l?.panels.map((p) => ({ length: inches(p.length), least: inches(p.least), countsFor: inches(p.countsFor), why: p.why, detailing: p.known.detailing, capacity: p.known.capacity })),
        fromModel: [...new Set(l?.panels.flatMap((p) => p.construction.filter((c) => c.from === "model").map((c) => `${c.item}: ${c.have}`)))],
        findings: r.findings.filter((f) => f.line === "A" && f.severity === "error").map((f) => f.message),
      };
    };
    for (const method of ["WSP", "PFG", "CS-PF", "PFH"]) ctx.report(`3. The front line as ${method}`, show(brace(method)));

    ctx.report("4. PFH with a 2-2x10 header", show(brace("PFH", { ...PORTAL, header: { material: "wood", widthIn: 3, depthIn: 9.25, overPanels: true, kingNails: 6, topPlateRows: 2, topPlateIn: 3 } })));
    const { bolts: _notStated, ...unbolted } = PORTAL;
    ctx.report("4. PFH with its bolts not stated", show(brace("PFH", unbolted)));

    const but = (change: Partial<NonNullable<PanelConstruction["details"]>>) => show(brace("PFH", { ...PORTAL, details: { ...PORTAL.details, ...change } }));
    const { strap, holdDowns } = PORTAL.details ?? {};
    if (strap) ctx.report("4. PFH with its strap on the sheathed face", but({ strap: { ...strap, face: "same_as_sheathing" } }));
    if (holdDowns) { const { anchor: _none, ...rest } = holdDowns; ctx.report("4. PFH with no anchor calculation", but({ holdDowns: rest })); }
    ctx.report("4. PFH on a cantilever", but({ support: { on: "foundation", offset: "cantilever" } }));

    // 5. Draw it: one jack and one king each side of the door, and a 16 x 12 in. strip under the wall and the door.
    structural.frameWall(ctx, { wall: front, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x12", jacksPerSide: 1, kingsPerSide: 1 });
    const footing = ctx.id("front-footing");
    const thick = (inches: number) => ({ "struct.footing_thickness_mm": inches * 25.4 });
    ctx.edit({
      type: "create_element", elementId: footing, levelId: level, kind: "component", category: "footing", classId: "struct.footing",
      placement: { kind: "point", position: { x: (X0 + 10) * 304.8, y: Y0 * 304.8 } }, size: { widthMm: 22 * 304.8, depthMm: 16 * 25.4 }, values: { ...thick(10), "struct.fnd_top_reinf": "(1) #4 CONT.", "struct.fnd_bottom_reinf": "(1) #4 CONT." },
    } as Parameters<typeof ctx.edit>[0]);
    ctx.report("5. PFH with the framing drawn and a 10 in. footing", show(brace("PFH")));
    ctx.edit({ type: "set_element_values", elementIds: [footing], values: thick(12) });
    ctx.report("5. PFH with the footing drawn 12 in. thick", show(brace("PFH")));

    ctx.edit({ type: "set_opening_size", elementIds: [door], widthMm: 17 * 304.8 });
    ctx.report("6. PFH with a 17 ft door", show(brace("PFH")));
    // The model is left as it passed: a 16 ft door and the PFH frames read for it.
    ctx.edit({ type: "set_opening_size", elementIds: [door], widthMm: 16 * 304.8 });
    brace("PFH");
    ctx.label("Portal frames by IRC 2021 R602.10.6. SAMPLE lengths and forces, not for construction.");
  },
});
