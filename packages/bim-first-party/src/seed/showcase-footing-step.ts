// SPDX-License-Identifier: Apache-2.0
import { captureDetailAssembly, DEFAULT_NOTE_SIZE_MM, detailContentBounds, executeCommand, type Command, type DetailAssemblyDef, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { FOOTING_STEPS_KEY, outlineText, planFootingStep, stepsText, type FootingStep } from "@permitzip/bim-pack-structural";
import { DetailBuilder } from "./showcase-details";

/**
 * S-541: the typical footing step.
 *
 * The detail is drawn from `planFootingStep`, the same numbers `building.footingStep` builds with and the
 * `struct.footing_step` rule checks: a 16 in. rise, a 12 in. footing, the high footing's bottom dropping in two
 * 8 in. stages, the last 8 in. back from the riser and the two stages 16 in. apart (twice the drop). It is saved
 * as a reusable detail (`captureDetailAssembly`). Beside it, the model has the same step: footing FS1 with a stepped
 * bottom butted to FS2 at the riser, which the plan shows and the rule finds nothing wrong with.
 *
 * The limits are the drafting standard the detail states, not a code requirement. The bar, its 3 in. cover and
 * the lap are drawn and written on the detail only: the model holds no reinforcement and checks no bearing,
 * frost depth or lap length. Synthetic, not for construction.
 */

const IN = 25.4;
const FT = 304.8;
const X0 = 400_000;
const Y0 = 640_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const fromInches = (n: number) => Math.round(n * IN * 1000) / 1000;
const pt = (xIn: number, yIn: number): Vec2 => ({ x: fromInches(xIn), y: fromInches(yIn) });

export const FOOTING_STEP_SHEET = "sheet-s541";
export const FOOTING_STEP_DETAIL_VIEW = "view-detail-typ-footing-step";
export const FOOTING_STEP_PLAN_VIEW = "view-s541-plan";
export const FOOTING_STEP_GROUP = "group-s541-footing-step";
export const FOOTING_STEP_PREFIX = "dtl-s541";
export const FOOTING_STEP_DETAIL_ID = "project:detail_assembly:typical-footing-step";
export const FOOTING_STEP_IDS = { high: "s541-fs1", mid: "s541-fs2", low: "s541-fs3" } as const;

const RISE_IN = 16;
const THICKNESS_IN = 12;
const WIDTH_IN = 24;
const TOP_IN = -12;

function planned() {
  const r = planFootingStep({ riseMm: RISE_IN * IN });
  if (!r.ok) throw new Error(`showcase-footing-step: ${r.reason}`);
  return r.plan;
}

/**
 * The detail, drawn to the owner's TYP FOOTING STEP: a footing of thickness T = 12 in. stepping down 16 in. in two 8 in.
 * stages. The outline comes from the planner (bottoms drop 24 in. and 8 in. back from the first riser, the second riser
 * 16 in. after it); the bars, marks and notes follow the drawing. x runs right from the high footing's end and y up from
 * its top, in inches. The bars are schematic: the model holds no reinforcement.
 */
function detail(): DetailBuilder {
  const plan = planned();
  const inches = (mm: number) => Math.round((mm / IN) * 100) / 100;
  const D = inches(plan.dropsMm[0] ?? 0);
  const [s1, s2] = plan.stationsMm.map(inches) as [number, number];
  const run = inches(plan.topRunsMm[0] ?? 0);
  const T = THICKNESS_IN;
  const R1 = 48; // the first riser of the top, from the high footing's end
  const xb1 = R1 - s1;
  const xb2 = R1 - s2;
  const xt2 = R1 + run;
  const END = xt2 + 18;
  const b = new DetailBuilder(FOOTING_STEP_DETAIL_VIEW, 16, FOOTING_STEP_PREFIX);
  b.commands.push({ type: "create_view", viewId: b.viewId, name: "TYP FOOTING STEP", viewType: "detail", props: { scale: b.scale, discipline: "structure" } });
  // Heavy outline of the footing: top and bottom, each stepping down twice. Left and right are open, as in the drawing.
  b.chain([pt(0, 0), pt(R1, 0), pt(R1, -D), pt(xt2, -D), pt(xt2, -2 * D), pt(END, -2 * D)], "wide");
  b.chain([pt(0, -T), pt(xb1, -T), pt(xb1, -T - D), pt(xb2, -T - D), pt(xb2, -T - 2 * D), pt(END, -T - 2 * D)], "wide");
  // The drawing was made at 9 px to the inch. P turns a point read off it into the detail's inches.
  const P = (px: number, py: number): Vec2 => pt((px - 270) / 9, -(py - 205) / 9);
  // Bars as drawn (medium lines, the outline above them is heavier): the top bar bent down at the first riser, the straight bar
  // under it, the diagonal bar with its two straight ends, the bars of the lower layers and the two at the bottom.
  const bars: readonly (readonly Vec2[])[] = [
    [P(270, 216), P(690, 216), P(690, 305)],
    [P(270, 283), P(656, 283)],
    [P(296, 274), P(476, 274), P(764, 417), P(944, 417)],
    [P(532, 289), P(834, 289), P(834, 372)],
    [P(500, 305), P(500, 369), P(785, 369)],
    [P(645, 359), P(1010, 359)],
    [P(645, 359), P(645, 417)],
    [P(1010, 427), P(659, 427)],
    [P(654, 372), P(654, 439), P(1010, 439)],
  ];
  for (const bar of bars) b.chain(bar, "medium");
  const tick = (c: Vec2) => b.line({ x: c.x - 0.9 * IN, y: c.y - 0.9 * IN }, { x: c.x + 0.9 * IN, y: c.y + 0.9 * IN }, "medium");
  const thin = (from: Vec2, to: Vec2) => b.line(from, to, "thin");
  const textSize = DEFAULT_NOTE_SIZE_MM;
  const paperMm = (chars: number) => Math.round(chars * textSize * 0.85 + 8);
  /** One line of text at a px position: centred on it, or starting at it. Its baseline is near py. */
  function label(px: number, py: number, text: string, align: "center" | "left" = "center") {
    const w = paperMm(text.length);
    const c = P(px, py);
    const left = align === "center" ? c.x - (w * b.scale) / 2 : c.x;
    b.commands.push({ type: "create_text_note", itemId: `${FOOTING_STEP_PREFIX}-lbl-${b.commands.length}`, ownerId: b.viewId, at: { x: left, y: c.y + textSize * b.scale }, width: w, textSize, paragraphs: [{ align, runs: [{ text }] }], mask: true } as Command);
  }
  /** How wide a line of text is, in px of the original drawing. */
  const pxWide = (text: string): number => (paperMm(text.length) * b.scale) / ((25.4 / 9));
  /** A horizontal dimension line at py between two px x positions; the extension lines run to it from `fromPy`; text above and below it. */
  const hdim = (x1: number, x2: number, py: number, fromPy: number, above: string, below: string) => {
    const past = py + (py > fromPy ? 6 : -6);
    thin(P(x1, fromPy), P(x1, past));
    thin(P(x2, fromPy), P(x2, past));
    thin(P(x1 - 4, py), P(x2 + 4, py));
    tick(P(x1, py));
    tick(P(x2, py));
    label((x1 + x2) / 2, py - 14, above);
    label((x1 + x2) / 2, py + 25, below);
  };
  // Lap lengths over the top bars, in one row, and the step runs and the bottom lap in one row below.
  hdim(296, 476, 143, 268, "LAP LENGTH", "REF SCHED");
  hdim(476, 656, 143, 268, "LAP LENGTH", "REF SCHED");
  hdim(487, 631, 510, 384, "2X STEP", "MIN");
  hdim(631, 705, 510, 456, '8"', "MIN");
  hdim(764, 944, 510, 419, "LAP LENGTH", "REF SCHED");
  thin(P(705, 276), P(705, 516));
  // T and the drop on the left, T on the right: one dimension line each, text to its side.
  const vdim = (px: number, y1: number, y2: number, fromPx: number, toward: -1 | 1) => {
    thin(P(fromPx, y1), P(px + 6 * toward, y1));
    thin(P(fromPx, y2), P(px + 6 * toward, y2));
    thin(P(px, y1 - 4), P(px, y2 + 4));
    tick(P(px, y1));
    tick(P(px, y2));
  };
  vdim(212, 202, 310, 262, -1);
  vdim(212, 310, 382, 262, -1);
  thin(P(262, 382), P(484, 382));
  vdim(1062, 346, 454, 1012, 1);
  label(196, 262, "T", "center");
  label(158, 340, "2'-0\" MAX", "center");
  label(158, 372, "STEP", "center");
  label(1080, 405, "T", "center");
  // The thickness square to the diagonal bar, and the 3 in. of cover from each layer of bars to the concrete.
  thin(P(542, 325), P(615, 215));
  tick(P(542, 325));
  tick(P(615, 215));
  thin(P(615, 215), P(700, 260));
  thin(P(542, 325), P(628, 370));
  label(566, 262, "T", "center");
  thin(P(334, 283), P(334, 311));
  tick(P(334, 283));
  tick(P(334, 311));
  label(334, 346, '3" CLR', "center");
  thin(P(1004, 427), P(1004, 455));
  tick(P(1004, 427));
  tick(P(1004, 455));
  label(1004, 490, '3" CLR', "center");
  // Top of footing marks: a circle with the top right and bottom left quadrants filled, the level line to the footing, and where its elevation is read.
  const mark = (cx: number, cy: number, side: "right" | "left") => {
    const c = P(cx, cy);
    const r = 2.4;
    b.circle(c, r, "medium");
    b.line({ x: c.x - r * IN, y: c.y }, { x: c.x + r * IN, y: c.y }, "thin");
    b.line({ x: c.x, y: c.y - r * IN }, { x: c.x, y: c.y + r * IN }, "thin");
    const sector = (a0: number, a1: number) => {
      const arc = Array.from({ length: 9 }, (_, i) => {
        const a = ((a0 + ((a1 - a0) * i) / 8) * Math.PI) / 180;
        return { x: c.x + r * IN * Math.cos(a), y: c.y + r * IN * Math.sin(a) };
      });
      b.regionPoints([c, ...arc], { hatch: "solid", tone: "ink" });
    };
    sector(0, 90);
    sector(180, 270);
    if (side === "right") {
      thin(P(cx + 21, cy), P(270, cy));
      label(cx + 24, cy - 9, "TOF EL", "left");
      label(cx + 24, cy + 25, "REF PLAN", "left");
    } else {
      thin(P(cx - 21, cy), P(1012, cy));
      label(cx - 24 - pxWide("REF PLAN"), cy - 9, "TOF EL", "left");
      label(cx - 24 - pxWide("REF PLAN"), cy + 25, "REF PLAN", "left");
    }
  };
  mark(83, 202, "right");
  mark(1197, 346, "left");
  // The two notes with leaders.
  const note = (at: Vec2, widthMm: number, paragraphs: string[], leaders: Vec2[]) =>
    b.commands.push({ type: "create_text_note", itemId: `${FOOTING_STEP_PREFIX}-ldr-${b.commands.length}`, ownerId: b.viewId, at, width: widthMm, textSize, paragraphs: paragraphs.map((t) => ({ runs: [{ text: t }] })), mask: true, leaders: leaders.map((to) => ({ to, arrow: "filled_arrow" })) } as Command);
  note(P(812, 138), paperMm(18), ["STEPS SHALL ALIGN", "WITH CMU COURSING"], [P(706, 245)]);
  note(P(812, 222), paperMm(14), ["TYP FTG REINF"], [P(725, 425), P(815, 415)]);
  return b;
}

/** The step the model holds: FS1 (the higher footing, its bottom stepped) and FS2, meeting at x = 20 ft. Everything is a demonstration value. */
function modelCommands(): Command[] {
  const plan = planned();
  const hw = (WIDTH_IN * IN) / 2;
  const highLen = (plan.stationsMm[0] ?? 0) + 24 * IN;
  const half = highLen / 2;
  const rect = (from: number, to: number) => [{ x: from, y: -hw }, { x: to, y: -hw }, { x: to, y: hw }, { x: from, y: hw }];
  const steps: FootingStep[] = [{ thicknessMm: THICKNESS_IN * IN, outlines: [rect(-half, half)] }];
  let depth = THICKNESS_IN * IN;
  plan.stationsMm.forEach((station, i) => {
    depth += plan.dropsMm[i] ?? 0;
    steps.push({ thicknessMm: depth, outlines: [rect(half - station, half)] });
  });
  const outline = outlineText(rect(-half, half));
  const lowLen = 4 * FT;
  const run = plan.topRunsMm[0] ?? 0;
  const drop = plan.dropsMm[0] ?? 0;
  const common = { levelId: "L1", kind: "component", category: "footing", classId: "struct.footing" } as const;
  const strip = (id: string, mark: string, fromMm: number, lengthMm: number, topIn: number, thicknessMm: number, extra: Readonly<Record<string, string | number>> = {}): Command =>
    ({
      type: "create_element",
      elementId: id,
      ...common,
      placement: { kind: "point", position: at(20 + (fromMm + lengthMm / 2) / FT, 0), rotationDeg: 0 },
      baseOffsetMm: fromInches(topIn),
      size: { widthMm: lengthMm, depthMm: WIDTH_IN * IN },
      values: { mark, "material.id": "architecture.concrete_slab", "struct.footing_thickness_mm": thicknessMm, ...extra },
    }) as Command;
  return [
    strip(FOOTING_STEP_IDS.high, "FS1", -highLen, highLen, TOP_IN, depth, { "struct.footing_outline": outline }),
    {
      type: "set_element_values",
      elementIds: [FOOTING_STEP_IDS.high],
      values: { [FOOTING_STEPS_KEY]: stepsText(steps) },
    } as Command,
    // Between the two risers: its top is one drop lower and its bottom is already at the deepest drop.
    strip(FOOTING_STEP_IDS.mid, "FS2", 0, run, TOP_IN - drop / IN, THICKNESS_IN * IN + drop),
    strip(FOOTING_STEP_IDS.low, "FS3", run, lowLen, TOP_IN - RISE_IN, THICKNESS_IN * IN),
    { type: "create_group", groupId: FOOTING_STEP_GROUP, name: "S-541 Footing step", description: "Synthetic footings shown only on S-541.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [FOOTING_STEP_IDS.high, FOOTING_STEP_IDS.mid, FOOTING_STEP_IDS.low], groupId: FOOTING_STEP_GROUP },
    {
      type: "create_view",
      viewId: FOOTING_STEP_PLAN_VIEW,
      name: "Footing step FS1 to FS3, plan",
      viewType: "floor_plan",
      crop: { min: at(14, -4), max: at(28, 4) },
      props: { level: "Level 1", scale: 24, discipline: "structure", groupDisplay: { [FOOTING_STEP_GROUP]: "show" } },
    } as Command,
  ];
}

function run(model: ModelState, commands: readonly Command[]): ModelState {
  let m = model;
  for (const command of commands) {
    const res = executeCommand(m, command);
    if (!res.ok) throw new Error(`showcase-footing-step command ${command.type} ${JSON.stringify(command).slice(0, 200)} failed: ${res.error.code} — ${res.error.message}`);
    m = { ...res.model, revision: (m.revision + 1) as Revision };
  }
  return m;
}

/** The detail read back as a reusable definition (what "Save as reusable detail" stores). */
export function footingStepDetailDefinition(model: ModelState): DetailAssemblyDef {
  const captured = captureDetailAssembly(model, FOOTING_STEP_DETAIL_VIEW, {
    id: FOOTING_STEP_DETAIL_ID,
    name: "Typical footing step",
    discipline: "structure",
    category: "Footings",
    description: "Typical footing step: the higher footing's bottom drops in stages to the lower footing's, with the stage, run and riser limits noted.",
  });
  if (!captured.ok) throw new Error(`Showcase S-541: ${captured.message}`);
  return captured.definition;
}

/** The detail, the model step and sheet S-541. */
export function appendShowcaseFootingStep(model: ModelState): ModelState {
  const b = detail();
  let m = run(model, [...b.commands, ...modelCommands()]);
  const bounds = detailContentBounds(m, b.viewId);
  if (!bounds) throw new Error("showcase-footing-step: empty bounds");
  const pad = 0.35 * IN * b.scale;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  m = run(m, [
    { type: "set_view_crop", viewId: b.viewId, crop: { min: { x: r(bounds.min.x - pad), y: r(bounds.min.y - pad) }, max: { x: r(bounds.max.x + pad), y: r(bounds.max.y + pad) } } },
    { type: "create_sheet", sheetId: FOOTING_STEP_SHEET, number: "S-541", name: "TYPICAL FOOTING STEP", discipline: "structure", group: "Structural", sortOrder: 541 },
    { type: "place_viewport", viewportId: "vp-s541-detail", sheetId: FOOTING_STEP_SHEET, viewId: b.viewId, center: { x: 250, y: 260 } },
    { type: "place_viewport", viewportId: "vp-s541-plan", sheetId: FOOTING_STEP_SHEET, viewId: FOOTING_STEP_PLAN_VIEW, center: { x: 580, y: 260 } },
    {
      type: "create_text_note",
      itemId: "note-s541-basis",
      ownerId: FOOTING_STEP_SHEET,
      at: { x: 80, y: 440 },
      width: 600,
      textSize: 3,
      paragraphs: [
        { runs: [{ text: "TYPICAL FOOTING STEP", bold: true }] },
        { runs: [{ text: "1. A STEP IS BUILT WITH BUILDING.FOOTINGSTEP: THE TOP OF FOOTING STEPS DOWN IN RISERS AND THE BOTTOM DROPS IN THE SAME NUMBER OF STAGES. EACH DROP IS 2'-0\" MAX, TWO DROPS ARE 2X THE DROP APART MIN, THE LAST DROP IS 8\" MIN BACK FROM THE FIRST RISER, AND EACH RISER IS A WHOLE NUMBER OF 8\" COURSES SO IT ALIGNS WITH THE CMU." }] },
        { runs: [{ text: "2. THE STRUCT.FOOTING_STEP RULE WARNS WHERE TWO FOOTINGS DRAWN BY HAND MEET AT DIFFERENT TOPS AND BREAK THESE LIMITS. THEY ARE THE DRAFTING STANDARD OF THIS DETAIL, NOT A CODE REQUIREMENT, AND CAN BE CHANGED IN THE RULE'S SETTINGS." }] },
        { runs: [{ text: "3. THE BAR, ITS 3\" COVER AND THE LAP ARE DRAWN AND NOTED ON THE DETAIL ONLY. THE MODEL HOLDS NO REINFORCEMENT AND CHECKS NO BEARING, FROST DEPTH OR LAP LENGTH. THE ENGINEER OF RECORD SETS THEM." }] },
        { runs: [{ text: "4. SYNTHETIC DEMONSTRATION SIZES, NOT FOR CONSTRUCTION." }] },
      ],
    } as Command,
  ]);
  return m;
}
