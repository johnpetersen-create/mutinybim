/**
 * Reinforced structural details composed from general drafting primitives: a pad footing with pedestal and dowels, a
 * wall on a strip footing, a slab on grade, and a tied column section.
 *
 * Nothing here is structural-specific except the callout wording. Concrete and earth are `drafting.region` and
 * `drafting.regionBelow`; a bar, a dowel and a tie are `drafting.path` (bends, hooks, width, closed, repeat); bar
 * sections are `drafting.distribute`; grade lines are `drafting.chain`; levels are `drafting.elevationMarker`; break
 * symbols are `drafting.breakLine`; callouts are `drafting.calloutStack`. Appearance comes from stored graphic styles.
 * Every dimension below is an argument of the detail it draws, so the same helpers draw any size, at any scale.
 *
 * Every number in the parameter blocks is an illustrative drawing input, not a design: this example does not size,
 * check or code-check anything, and no primitive assumes a bar size, bend radius, hook, lap, development length or cover.
 * Run with `npm run example -- structural-reinforcement-details`.
 */
import { defineScript, units, documents, drafting, reinforcement } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

/** Illustrative drawing inputs (inches). */
const BAR = { dia: 0.625, bend: 3, cover: 3, tieDia: 0.5, tieBend: 1, tieTail: 3, tieHookDeg: 135, toe: 14, spacing: 12 };
const PAD = { width: 72, thick: 18, pedWidth: 24, pedHeight: 30, scale: 24 };
const WALL = { footWidth: 48, footThick: 12, wallThick: 12, wallHeight: 48, fillHeight: 12, scale: 24 };
const SLAB = { length: 96, thick: 6, earthDepth: 14, barDepth: 2, scale: 12 };
const COLUMN = { width: 18, depth: 24, scale: 12 };
/** Bar sections are drawn at paper size (1/16" on the sheet), not true size, as a drafting symbol. */
const dot = (scale: number) => inch(scale / 16);
const SIZE = inch(0.1875);
const TEXT = inch(0.09375);

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const concrete = drafting.graphicStyle(ctx, { name: "Cast-in-place concrete", fill: "opaque", cutPen: "heavy" });
    const earth = drafting.graphicStyle(ctx, { name: "Earth", fill: "hatch", hatch: "earth", cutPen: "medium", tone: "halftone" });
    const rebar = drafting.graphicStyle(ctx, { name: "Reinforcing bar", projectionPen: "wide" });
    const barDot = drafting.graphicStyle(ctx, { name: "Reinforcing bar section", fill: "solid", grey: 0, cutPen: "thin" });
    const gradeFinished = drafting.graphicStyle(ctx, { name: "Finished grade", projectionPen: "wide" });
    const gradeExisting = drafting.graphicStyle(ctx, { name: "Existing grade", projectionPen: "medium", linePattern: "dashed" });
    const thin = { weight: "thin" } as const;

    /** A concrete rectangle: lower-left corner, width, height. */
    const concreteRect = (view: string, x: number, y: number, w: number, h: number) => drafting.region(ctx, { view, rect: { at: pt(x, y), width: inch(w), height: inch(h) }, style: concrete });
    /** A bar: a path through its centreline points, at the style's pen. */
    const bar = (view: string, points: ReadonlyArray<readonly [number, number]>, extra: Partial<Parameters<typeof drafting.path>[1]> = {}) =>
      drafting.path(ctx, { view, points: points.map(([x, y]) => pt(x, y)), bendRadius: inch(BAR.bend), style: rebar, ...extra });
    /** An L-shaped bar: a leg up from the corner and a toe along the footing, away from the centre. */
    const lBar = (view: string, corner: readonly [number, number], legUp: number, toe: number) => bar(view, [[corner[0], corner[1] + legUp], corner, [corner[0] + toe, corner[1]]]);
    /** Bar sections in a row, `from` to `to`. */
    const dots = (view: string, scale: number, from: readonly [number, number], to: readonly [number, number], arr: { count?: number; spacing?: number; align?: "start" | "center" | "end" }) =>
      drafting.distribute(ctx, { view, path: [pt(...from), pt(...to)], diameter: dot(scale), style: barDot, ...(arr.count !== undefined ? { count: arr.count } : {}), ...(arr.spacing !== undefined ? { spacing: inch(arr.spacing) } : {}), ...(arr.align ? { align: arr.align } : {}) });
    const level = (view: string, at: readonly [number, number], label: string, feet: number, side: "left" | "right", lineLength?: number) =>
      drafting.elevationMarker(ctx, { view, at: pt(...at), glyph: "triangle", label, elevation: units.ft(feet), side, size: SIZE, textHeight: TEXT, ...(lineLength ? { lineLength: inch(lineLength) } : {}), ...thin });
    const grade = (view: string, kind: typeof gradeFinished, points: ReadonlyArray<readonly [number, number]>) => drafting.chain(ctx, { view, points: points.map(([x, y]) => pt(x, y)), style: kind });

    // 1. Pad footing with a pedestal and L-bar dowels.
    const pad = drafting.view(ctx, { name: "REINFORCED PAD FOOTING WITH PEDESTAL", scale: PAD.scale, discipline: "structure" });
    const hw = PAD.width / 2;
    drafting.regionBelow(ctx, { view: pad, path: [pt(-hw - 24, 0), pt(hw + 24, 0)], depth: inch(PAD.thick + 18), boundary: false, style: earth });
    concreteRect(pad, -hw, -PAD.thick, PAD.width, PAD.thick);
    concreteRect(pad, -PAD.pedWidth / 2, 0, PAD.pedWidth, PAD.pedHeight);
    grade(pad, gradeFinished, [[-hw - 24, 0], [-hw, 0]]);
    grade(pad, gradeFinished, [[hw, 0], [hw + 24, 0]]);
    const padBar = -PAD.thick + BAR.cover + BAR.dia / 2;
    bar(pad, [[-hw + BAR.cover, padBar], [hw - BAR.cover, padBar]]);
    dots(pad, PAD.scale, [-hw + BAR.cover, padBar + 3], [hw - BAR.cover, padBar + 3], { spacing: BAR.spacing, align: "center" });
    const dowelX = PAD.pedWidth / 2 - BAR.cover - BAR.dia / 2;
    const dowelBase = padBar + BAR.dia + 0.1;
    const dowelUp = PAD.pedHeight - BAR.cover - dowelBase;
    lBar(pad, [-dowelX, dowelBase], dowelUp, -BAR.toe);
    lBar(pad, [dowelX, dowelBase], dowelUp, BAR.toe);
    level(pad, [PAD.pedWidth / 2, PAD.pedHeight], "T.O. CONC.", 100, "right", 24);
    level(pad, [hw, -PAD.thick], "T.O. FTG", 97.5, "right", 20);
    drafting.calloutStack(ctx, {
      view: pad,
      side: "left",
      x: inch(-hw - 30),
      topY: inch(PAD.pedHeight + 4),
      width: inch(2.2),
      notes: [
        { text: [reinforcement.label(ctx, { count: 2, bar: "L-BAR DOWELS" }), "\nW/ ", inch(BAR.toe), " TOE"], to: pt(-dowelX, dowelBase + dowelUp / 2) },
        { text: "CAST-IN-PLACE CONCRETE\nPEDESTAL", to: pt(-PAD.pedWidth / 2, PAD.pedHeight * 0.7) },
        { text: ["BOTTOM BARS @ ", inch(BAR.spacing), " O.C. E.W."], to: pt(-hw + 6, padBar) },
      ],
    });

    // 2. Wall on a strip footing, retained fill on the left, natural ground on the right.
    const wall = drafting.view(ctx, { name: "REINFORCED WALL ON STRIP FOOTING", scale: WALL.scale, discipline: "structure" });
    const fh = WALL.footWidth / 2;
    const wt = WALL.wallThick / 2;
    drafting.regionBelow(ctx, { view: wall, path: [pt(-fh - 24, WALL.fillHeight), pt(-wt, WALL.fillHeight), pt(-wt, 0), pt(wt, 0), pt(fh + 24, 0)], depth: inch(WALL.footThick + 12), boundary: false, style: earth });
    concreteRect(wall, -fh, -WALL.footThick, WALL.footWidth, WALL.footThick);
    concreteRect(wall, -wt, 0, WALL.wallThick, WALL.wallHeight);
    grade(wall, gradeExisting, [[-fh - 24, -6], [-fh, -6]]);
    grade(wall, gradeFinished, [[-fh - 24, WALL.fillHeight], [-wt, WALL.fillHeight]]);
    grade(wall, gradeFinished, [[wt, 0], [fh + 24, 0]]);
    const footBar = -WALL.footThick + BAR.cover + BAR.dia / 2;
    dots(wall, WALL.scale, [-fh + BAR.cover, footBar], [fh - BAR.cover, footBar], { count: 4 });
    for (const side of [-1, 1]) lBar(wall, [side * 2.5, footBar + 1.2], WALL.wallHeight - 4, side * 10);
    drafting.breakLine(ctx, { view: wall, from: pt(-wt - 6, WALL.wallHeight), to: pt(wt + 6, WALL.wallHeight), maskSide: "right", maskDepth: inch(0.1) });
    level(wall, [wt, WALL.wallHeight], "T.O. CONC.", 104, "right", 16);
    level(wall, [fh, 0], "FIN. GRADE", 100, "right");
    drafting.calloutStack(ctx, {
      view: wall,
      side: "left",
      x: inch(-fh - 30),
      topY: inch(WALL.wallHeight - 2),
      width: inch(2.2),
      notes: [
        { text: reinforcement.label(ctx, { bar: "VERT. DOWELS" }), to: pt(-2.5, WALL.wallHeight / 2) },
        { text: reinforcement.label(ctx, { count: 4, bar: "LONG. BARS", note: "CONT." }), to: pt(-fh + BAR.cover, footBar) },
        { text: "EXISTING GRADE", to: pt(-fh - 12, -6) },
        { text: "RETAINED FILL", to: pt(-fh - 6, WALL.fillHeight) },
      ],
    });

    // 3. Slab on grade over earth: a bar in section, a row of bar sections, break lines at both ends.
    const slab = drafting.view(ctx, { name: "REINFORCED SLAB ON GRADE", scale: SLAB.scale, discipline: "structure" });
    const sl = SLAB.length / 2;
    drafting.regionBelow(ctx, { view: slab, path: [pt(-sl, 0), pt(sl, 0)], depth: inch(SLAB.earthDepth), boundary: false, style: earth });
    concreteRect(slab, -sl, 0, SLAB.length, SLAB.thick);
    const slabBar = SLAB.thick - SLAB.barDepth - BAR.dia / 2;
    bar(slab, [[-sl + 2, slabBar], [sl - 2, slabBar]]);
    dots(slab, SLAB.scale, [-sl + 6, slabBar - 1.2], [sl - 6, slabBar - 1.2], { spacing: BAR.spacing, align: "center" });
    for (const x of [-sl, sl]) drafting.breakLine(ctx, { view: slab, from: pt(x, -2), to: pt(x, SLAB.thick + 2), maskSide: x < 0 ? "left" : "right", maskDepth: inch(0.1) });
    level(slab, [-sl, SLAB.thick], "T.O. CONC.", 100, "left", 14);
    drafting.calloutStack(ctx, {
      view: slab,
      side: "right",
      x: inch(sl + 12),
      topY: inch(SLAB.thick + 8),
      width: inch(2.2),
      notes: [
        { text: ["MESH BARS @ ", inch(BAR.spacing), " O.C. E.W."], to: pt(sl * 0.6, slabBar) },
        { text: [inch(SLAB.thick), " CONCRETE SLAB ON GRADE"], to: pt(sl * 0.2, SLAB.thick / 2) },
      ],
    });

    // 4. Column section: perimeter bar sections and a closed tie with a hook, cover stated.
    const column = drafting.view(ctx, { name: "TIED COLUMN SECTION", scale: COLUMN.scale, discipline: "structure" });
    const { width: cw, depth: cd } = COLUMN;
    concreteRect(column, 0, 0, cw, cd);
    const tieInset = BAR.cover + BAR.tieDia / 2;
    const tl = [tieInset, tieInset] as const;
    const tu = [cw - tieInset, cd - tieInset] as const;
    // counter-clockwise from the lower left, so `cornerTails` tail into the core
    drafting.path(ctx, { view: column, points: [pt(tl[0], tl[1]), pt(tu[0], tl[1]), pt(tu[0], tu[1]), pt(tl[0], tu[1])], closed: true, bendRadius: inch(BAR.tieBend), cornerTails: { vertex: 3, angleDeg: BAR.tieHookDeg, extension: inch(BAR.tieTail), separation: inch(BAR.tieDia) }, style: rebar });
    const inset = BAR.cover + BAR.tieDia + BAR.dia / 2;
    for (const y of [inset, cd - inset]) dots(column, COLUMN.scale, [inset, y], [cw - inset, y], { count: 3 });
    for (const x of [inset, cw - inset]) dots(column, COLUMN.scale, [x, inset + 6.5], [x, cd - inset - 6.5], { count: 2 });
    drafting.calloutStack(ctx, {
      view: column,
      side: "right",
      x: inch(cw + 6),
      topY: inch(cd - 2),
      width: inch(2.2),
      notes: [
        { text: reinforcement.label(ctx, { count: 10, bar: "LONG. BARS" }), to: pt(cw - inset, cd - inset) },
        { text: `CLOSED TIE W/ ${BAR.tieHookDeg}° HOOK`, to: pt(cw - BAR.cover, cd / 2) },
        { text: [inch(BAR.cover), " CLR. COVER"], to: pt(cw, cd / 4) },
      ],
    });

    for (const view of [pad, wall, slab, column]) drafting.fitCrop(ctx, view, { margin: inch(0.35) });

    const sheet = documents.sheet(ctx, { number: "S-502", name: "REINFORCED STRUCTURAL DETAILS", discipline: "structure" });
    documents.place(ctx, sheet, pad, { x: inch(8), y: inch(15) });
    documents.place(ctx, sheet, wall, { x: inch(26), y: inch(15) });
    documents.place(ctx, sheet, slab, { x: inch(8), y: inch(5) });
    documents.place(ctx, sheet, column, { x: inch(26), y: inch(5) });
    ctx.label("Reinforced structural details S-502");
  },
});
