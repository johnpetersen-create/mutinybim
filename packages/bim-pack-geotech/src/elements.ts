import { recordsOfKinds, isLiveElement, type BimElement, type StoredAddOnElement, type Vec2 } from "@permitzip/bim-kernel";
import type { ElementKindItem, PackClass, PlanGraphic, SectionGraphicsFrame } from "@permitzip/bim-pack/runtime";
import { GEOTECH_CLASS, GEOTECH_KIND, GEOTECH_PACK_ID } from "./ids";
import { boringLogProblems, type BoringLog } from "./log";
import { placeCollar, proposedGradeAt } from "./overlay";
import { readLog, type CollarPlace, type LogReadout } from "./readout";
import { storedLogSchema } from "./schema";
import { boringSection, holesOnSection } from "./section";

export type BoringRecord = StoredAddOnElement<{
  readonly kind: typeof GEOTECH_KIND.boring;
  readonly levelId: string;
  /** The collar in plan, model mm. */
  readonly position: Vec2;
  readonly boring: BoringLog;
}>;

declare module "@permitzip/bim-kernel/types" {
  interface AddOnElementTypes { "geotech.boring": BoringRecord }
}

/** A stored record as a boring, or why it isn't one. */
export function decodeBoring(record: object | undefined): { readonly ok: true; readonly boring: BoringRecord } | { readonly ok: false; readonly reason: string } {
  const r = record as Partial<BoringRecord> | undefined;
  if (r?.kind !== GEOTECH_KIND.boring) return { ok: false, reason: "It isn't a boring." };
  if (typeof r.levelId !== "string" || !Number.isFinite(r.position?.x) || !Number.isFinite(r.position?.y)) return { ok: false, reason: "The boring has no level or no position." };
  const parsed = storedLogSchema.safeParse(r.boring);
  if (!parsed.success) return { ok: false, reason: `The boring's log can't be read: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}.` };
  const problems = boringLogProblems(parsed.data);
  return problems.length > 0 ? { ok: false, reason: problems.join(" ") } : { ok: true, boring: r as BoringRecord };
}

export type BoringReadout = LogReadout & { readonly id: string; readonly position: Vec2 };

/** One boring read against the site as it stands now; null when `id` isn't a boring that can be read. */
export function boringReadout(elements: Readonly<Record<string, BimElement>>, id: string): BoringReadout | null {
  const el = elements[id];
  const read = isLiveElement(el) ? decodeBoring(el) : null;
  if (!read?.ok) return null;
  const { boring: log, position } = read.boring;
  return { id, position, ...readLog(log, placeCollar(elements, log.collar), proposedGradeAt(elements, position)) };
}

export function boringRecords(elements: Readonly<Record<string, BimElement>>): readonly BimElement[] {
  return recordsOfKinds(elements, [GEOTECH_KIND.boring]).filter(isLiveElement);
}

export const GEOTECH_CLASSES: readonly PackClass[] = [
  {
    id: GEOTECH_CLASS.boring,
    label: "Soil boring",
    discipline: "civil",
    recognize: { elementKinds: [GEOTECH_KIND.boring] },
    description: "One soil boring as it was logged: layers, samples and water readings by depth, with its collar elevation and datum",
  },
];

const SYMBOL_RADIUS_PAPER_MM = 2;

/** A circle with a cross through it, and the hole's name. */
function planSymbol(at: Vec2, name: string, scale: number): readonly PlanGraphic[] {
  const r = SYMBOL_RADIUS_PAPER_MM * scale;
  return [
    { form: "arc", center: at, radiusMm: r, startDeg: 0, sweepDeg: 360, pen: "medium" },
    { form: "line", a: { x: at.x - r, y: at.y }, b: { x: at.x + r, y: at.y }, pen: "thin" },
    { form: "line", a: { x: at.x, y: at.y - r }, b: { x: at.x, y: at.y + r }, pen: "thin" },
    { form: "text", at: { x: at.x + r * 1.4, y: at.y + r * 0.6 }, text: name, heightMm: 2.5, rotationDeg: 0, bold: true },
  ];
}

/** Index the visible logs once. Placement is needed to decide which nearby
 * hole stands in front; query grade only for the logs that will be drawn. */
function sectionBorings(frame: SectionGraphicsFrame) {
  const records = new Map<string, { record: BoringRecord; place: CollarPlace }>();
  const holes = boringRecords(frame.elements).flatMap((other) => {
    if (frame.shows && !frame.shows(other)) return [];
    const read = decodeBoring(other);
    if (!read.ok) return [];
    const record = read.boring;
    const place = placeCollar(frame.elements, record.boring.collar);
    records.set(record.id, { record, place });
    return [{ id: record.id, name: record.boring.name, position: record.position, placed: place.status === "placed" }];
  });
  return { records, seen: holesOnSection(holes, frame) };
}

export const GEOTECH_ELEMENT_KINDS: readonly ElementKindItem[] = [
  {
    kind: GEOTECH_KIND.boring,
    classId: GEOTECH_CLASS.boring,
    label: "Soil boring",
    // What was found at a place, not a body: it clashes with nothing and is left out of IFC, which says so.
    nature: "record",
    upgrade: { newForOlderPeers: true },
    shape: {
      fields: [
        { name: "levelId", form: "id" },
        { name: "position", form: "point", authored: true },
        { name: "boring", form: "geotech.boring_log", authored: true },
      ],
      accepts: (record) => decodeBoring(record).ok,
      points: (el) => { const read = decodeBoring(el); return read.ok ? [read.boring.position] : []; },
    },
    anchor: (el) => { const read = decodeBoring(el); return read.ok ? read.boring.position : null; },
    read: (record) => { const read = decodeBoring(record); return read.ok ? { ok: true } : read; },
    validateValues: (_, incoming) => {
      const key = Object.keys(incoming).find((k) => k.startsWith(`${GEOTECH_PACK_ID}.`));
      return key ? `${key} can't be set on a boring. Its measurements are in its log: revise the boring instead.` : null;
    },
    tagText: (el) => { const read = decodeBoring(el); return read.ok ? read.boring.boring.name : null; },
    pickShape: (el) => { const read = decodeBoring(el); return read.ok ? { form: "point", at: read.boring.position, radiusMm: 500 } : null; },
    planGraphics: (el, ctx) => { const read = decodeBoring(el); return read.ok && !ctx.lookingUp ? planSymbol(read.boring.position, read.boring.boring.name, ctx.scale) : []; },
    sectionGraphics: (el, ctx) => {
      const index = ctx.oncePerFrame ? ctx.oncePerFrame(sectionBorings) : sectionBorings(ctx);
      const seen = index.seen.get(el.id);
      const item = index.records.get(el.id);
      if (!seen || !item) return [];
      const grade = proposedGradeAt(ctx.elements, item.record.position);
      const readout = readLog(item.record.boring, item.place, grade);
      return boringSection(readout, seen, ctx.scale, grade.status === "read" ? grade.modelZMm : ctx.floorMm);
    },
  },
];
