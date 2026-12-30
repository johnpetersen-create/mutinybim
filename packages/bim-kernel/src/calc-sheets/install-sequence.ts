import { drawingCaps } from "../annotation/drawing-caps";
import { elementBodyBox } from "../annotation/view3d-anchors";
import { canonicalJson } from "../canonical";
import { lengthText, unitSystemOf, type UnitSystem } from "../display-units";
import type { PackRefusal } from "../packs/points";
import { measuredRunPiece } from "../routing/fittings/geometry";
import { segmentAxisLengthMm } from "../routing/geometry";
import { sizeLabel } from "../routing/rules";
import type { RunFitting, RunSegment } from "../routing/types";
import type { BimElement, ElementId, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec, CalcSheetTableSection } from "./types";

/**
 * Install sequence for one assembly (#2288): the steps a crew follows, each
 * naming the elements it installs and a short instruction, as a live
 * calculation block on a sheet.
 *
 * The block stores only what a person (or an assistant) wrote: the
 * assembly's name, its members and the steps. Each time the sheet draws or
 * prints, every step's parts list is read again from the model: parts by
 * type with a count, runs by size with their length, fittings by
 * name. So a resized run or a retyped unit changes the print, and its undo
 * restores it. The block also says what doesn't add up, in its own rows:
 *
 * - `unknown`: a step names an element that isn't a member of the assembly;
 * - `unassigned`: a member no step names;
 * - `repeated`: an element named by more than one step;
 * - `missing`: a member or step element that isn't in the model any more;
 * - `unreadable`: an element whose quantity can't be read (a part whose type
 *   is gone, a run with no length). It stays on the list, never dropped.
 *
 * The order is the person's: nothing here proposes or changes it. The
 * kernel's own template (every trade's), placed by a script with its options
 * (`documents.installSheet`), so it isn't in Insert › Calculation.
 */

export const INSTALL_SEQUENCE_SHEET_ID = "kernel.install_sequence";

/** The most steps one sheet holds. */
export const INSTALL_SEQUENCE_MAX_STEPS = 8;
/** Block options are flat strings of at most this many characters (blocks/schema.ts). */
export const INSTALL_SEQUENCE_OPTION_CHARS = 400;
const NAME_CHARS = 80;

/** One step as a person writes it. */
export interface InstallStepInput {
  /** What the step is called ("Set unit on curb"). */
  readonly title: string;
  /** The elements installed in this step. */
  readonly elements: readonly string[];
  /** The instruction in plain words. Absent or empty: none. */
  readonly note?: string;
}

/** What an install sequence block stores. */
export interface InstallSequenceInput {
  /** The assembly's name as printed ("RTU-1"). */
  readonly assembly: string;
  /** Every element the assembly is made of. A step naming anything else is reported. */
  readonly members: readonly string[];
  readonly steps: readonly InstallStepInput[];
}

const idsOf = (ids: readonly string[]): string[] => [...new Set(ids.map((id) => id.trim()).filter((id) => id !== ""))];

// Script input can include sparse arrays. Iteration visits every slot.
function strings(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  for (const id of value as readonly unknown[]) if (typeof id !== "string") return false;
  return true;
}

/** What is wrong with an input in itself, in words; null when it can be stored. */
export function installSequenceProblem(input: InstallSequenceInput): string | null {
  if (input === null || typeof input !== "object") return "give the sequence as an object ({ assembly, members, steps })";
  if (typeof input.assembly !== "string" || input.assembly.trim() === "") return "name the assembly (assembly)";
  if (input.assembly.trim().length > NAME_CHARS) return `the assembly's name is at most ${NAME_CHARS} characters`;
  if (!strings(input.members)) return "list the assembly's members as element ids (members)";
  const members = idsOf(input.members);
  if (members.length === 0) return "an assembly has at least one member (members is empty)";
  if (members.some((id) => id.includes(","))) return "a member id cannot contain a comma (the separator between members)";
  if (members.join(",").length > INSTALL_SEQUENCE_OPTION_CHARS) return `the members list is ${members.join(",").length} characters; a block stores at most ${INSTALL_SEQUENCE_OPTION_CHARS} (split the assembly)`;
  const steps: readonly InstallStepInput[] = input.steps;
  if (!Array.isArray(input.steps) || input.steps.length === 0) return "an install sequence has at least one step (steps is empty)";
  if (input.steps.length > INSTALL_SEQUENCE_MAX_STEPS) return `one sheet holds at most ${INSTALL_SEQUENCE_MAX_STEPS} steps; this sequence has ${input.steps.length}`;
  for (const [i, step] of steps.entries()) {
    const n = i + 1;
    if (step === null || typeof step !== "object") return `step ${n} must be an object ({ title, elements, note })`;
    const unknown = Object.keys(step).filter((k) => !["title", "elements", "note"].includes(k));
    if (unknown.length > 0) return `step ${n}: ${unknown.join(", ")} isn't a step field; use title, elements and note`;
    if (typeof step.title !== "string" || step.title.trim() === "") return `step ${n} has no title`;
    if (step.title.trim().length > NAME_CHARS) return `step ${n}'s title is at most ${NAME_CHARS} characters`;
    if (!strings(step.elements)) return `step ${n}: list its elements as element ids`;
    const elements = idsOf(step.elements);
    if (elements.length === 0) return `step ${n} (${step.title.trim()}) names no elements`;
    if (elements.some((id) => id.includes(","))) return `step ${n}: an element id cannot contain a comma (the separator between elements)`;
    if (elements.join(",").length > INSTALL_SEQUENCE_OPTION_CHARS) return `step ${n}'s elements are ${elements.join(",").length} characters; a block stores at most ${INSTALL_SEQUENCE_OPTION_CHARS} (split the step)`;
    if (step.note !== undefined && typeof step.note !== "string") return `step ${n}'s note must be words`;
    if ((step.note ?? "").trim().length > INSTALL_SEQUENCE_OPTION_CHARS) return `step ${n}'s note is at most ${INSTALL_SEQUENCE_OPTION_CHARS} characters`;
  }
  return null;
}

/** The input with ids trimmed and de-duplicated within each list, and empty notes left out. */
function normalized(input: InstallSequenceInput): InstallSequenceInput {
  return {
    assembly: input.assembly.trim(),
    members: idsOf(input.members),
    steps: input.steps.map((s) => {
      const note = (s.note ?? "").trim();
      return { title: s.title.trim(), elements: idsOf(s.elements), ...(note !== "" ? { note } : {}) };
    }),
  };
}

/** A block's flat options for `input` (refuses what can't be stored). */
export function installSequenceSheetOptions(input: InstallSequenceInput): Readonly<Record<string, string | number>> | PackRefusal {
  const problem = installSequenceProblem(input);
  if (problem) return { refused: `Install sequence: ${problem}.` };
  const n = normalized(input);
  const out: Record<string, string | number> = { assembly: n.assembly, members: n.members.join(","), steps: n.steps.length };
  n.steps.forEach((s, i) => {
    out[`step${i + 1}.title`] = s.title;
    out[`step${i + 1}.elements`] = s.elements.join(",");
    if (s.note) out[`step${i + 1}.note`] = s.note;
  });
  return out;
}

/** The input back from a block's options, or the reason in words. Unknown keys are refused, never ignored. */
export function installSequenceInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): InstallSequenceInput | PackRefusal {
  const o = options ?? {};
  const count = o["steps"];
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > INSTALL_SEQUENCE_MAX_STEPS) {
    return { refused: `An install sequence block stores its step count (option steps, 1 to ${INSTALL_SEQUENCE_MAX_STEPS}).` };
  }
  const allowed = new Set(["assembly", "members", "steps"]);
  for (let i = 1; i <= count; i++) for (const f of ["title", "elements", "note"]) allowed.add(`step${i}.${f}`);
  const unknown = Object.keys(o).filter((k) => !allowed.has(k));
  if (unknown.length > 0) return { refused: `An install sequence block doesn't know the option${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")}.` };
  const text = (key: string) => (typeof o[key] === "string" ? (o[key] as string) : "");
  const list = (key: string) => text(key).split(",");
  const input: InstallSequenceInput = {
    assembly: text("assembly"),
    members: list("members"),
    steps: Array.from({ length: count }, (_, i) => ({ title: text(`step${i + 1}.title`), elements: list(`step${i + 1}.elements`), note: text(`step${i + 1}.note`) })),
  };
  const problem = installSequenceProblem(input);
  return problem ? { refused: `Install sequence block: ${problem}.` } : normalized(input);
}

/** One line of a step's parts list. */
export interface InstallPartLine {
  /** What it is ("Rooftop unit, packaged DX — Precedent YHK072", "Run", "Mitred elbow"). */
  readonly item: string;
  /** Its size where it has one ("18\"x12\""); "" otherwise. */
  readonly size: string;
  /** How many pieces. */
  readonly count: number;
  /** Total length of the pieces, mm, for runs; absent for counted items. */
  readonly lengthMm?: number;
  /** The quantity as printed ("1 ea", "12'-6\""). */
  readonly quantity: string;
  /** The elements behind the line, in the order named. */
  readonly elementIds: readonly string[];
  /** Their marks where they have one, else their ids. */
  readonly marks: readonly string[];
}

export interface InstallStep {
  /** 1-based. */
  readonly number: number;
  readonly title: string;
  readonly note: string;
  /** The step's elements that are in the model, in the order named. */
  readonly elementIds: readonly string[];
  readonly parts: readonly InstallPartLine[];
}

/** Why an element's quantity can't be read. */
export interface InstallUnreadable {
  readonly id: string;
  readonly step: number;
  readonly reason: string;
}

/** The sequence read against the model as it stands. */
export interface InstallSequence {
  readonly assembly: string;
  readonly steps: readonly InstallStep[];
  /** Step elements that aren't members of the assembly, with the step naming them. */
  readonly unknown: readonly { readonly id: string; readonly step: number }[];
  /** Members (in the model) no step names. */
  readonly unassigned: readonly string[];
  /** Elements named by more than one step, with those steps. */
  readonly repeated: readonly { readonly id: string; readonly steps: readonly number[] }[];
  /** Members or step elements not in the model any more; `steps` empty for a member no step names. */
  readonly missing: readonly { readonly id: string; readonly steps: readonly number[] }[];
  readonly unreadable: readonly InstallUnreadable[];
  /** True when every member is in the model and in exactly one step, and every step element is a member and readable. */
  readonly complete: boolean;
}

type Elements = Readonly<Record<string, BimElement>>;

const present = (elements: Elements, id: string): BimElement | undefined => {
  const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
  return el && !(el as { deleted?: boolean }).deleted ? el : undefined;
};

function markOf(el: BimElement): string {
  const mark = (el as { mark?: unknown }).mark;
  return typeof mark === "string" && mark.trim() !== "" ? mark : el.id;
}

const kindWords = (kind: string) => {
  const w = kind.replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

type Read = { readonly key: string; readonly item: string; readonly size: string; readonly lengthMm?: number } | { readonly unreadable: string };

/** What an element is for a parts list, or why that can't be read. */
function readElement(elements: Elements, el: BimElement, units: UnitSystem): Read {
  if (el.kind === "part") {
    const type = Object.hasOwn(elements, el.typeId) ? elements[el.typeId] : undefined;
    if (type?.kind !== "part_type") return { unreadable: `its type ${el.typeId} isn't in the model` };
    const d = type.definition as { familyName?: string; typeName?: string };
    const family = (d.familyName ?? "").trim();
    const name = (d.typeName ?? "").trim();
    return { key: `part:${type.id}`, item: [family, name].filter((s) => s !== "").join(" — ") || type.id, size: "" };
  }
  if (el.kind === "run_segment") {
    const seg = el as RunSegment;
    const length = segmentAxisLengthMm({ ...seg, ...measuredRunPiece(elements, seg) });
    if (!Number.isFinite(length) || length <= 0) return { unreadable: "its length can't be read" };
    // Printed sizes round. Group by the model data, including the specification.
    const size = sizeLabel(seg.size, units);
    return { key: canonicalJson(["seg", seg.domain, seg.size, seg.insulation, !!seg.flex]), item: kindWords(seg.domain), size, lengthMm: length };
  }
  if (el.kind === "run_fitting") {
    const f = el as RunFitting;
    const ports = f.ports.map((port) => port.size);
    const size = [...new Set(ports.map((end) => sizeLabel(end, units)))].join(" × ");
    const item = f.label.trim() !== "" ? f.label.trim() : kindWords(f.fittingType);
    return { key: canonicalJson(["fit", f.domain, f.fittingType, item, ports, f.angleDeg, f.family, f.params, f.insulation]), item, size };
  }
  return { key: `kind:${el.kind}`, item: kindWords(el.kind), size: "" };
}

/** The sequence as the model stands: each step's parts list, and what doesn't add up. */
export function installSequenceOf(model: Pick<ModelState, "elements" | "settings">, raw: InstallSequenceInput): InstallSequence {
  const problem = installSequenceProblem(raw);
  if (problem) throw new Error(`Install sequence: ${problem}.`);
  const input = normalized(raw);
  const elements = model.elements;
  const units = unitSystemOf(model);
  const members = new Set(input.members);
  const stepsOf = new Map<string, number[]>();
  input.steps.forEach((s, i) => s.elements.forEach((id) => stepsOf.set(id, [...(stepsOf.get(id) ?? []), i + 1])));

  const unknown: { id: string; step: number }[] = [];
  const unreadable: InstallUnreadable[] = [];
  const steps: InstallStep[] = input.steps.map((s, i) => {
    const number = i + 1;
    const lines = new Map<string, { item: string; size: string; count: number; lengthMm?: number; ids: string[]; marks: string[] }>();
    const here: string[] = [];
    for (const id of s.elements) {
      if (!members.has(id)) unknown.push({ id, step: number });
      const el = present(elements, id);
      if (!el) continue;
      here.push(id);
      const read = readElement(elements, el, units);
      if ("unreadable" in read) {
        unreadable.push({ id, step: number, reason: read.unreadable });
        continue;
      }
      const line = lines.get(read.key) ?? { item: read.item, size: read.size, count: 0, ...(read.lengthMm !== undefined ? { lengthMm: 0 } : {}), ids: [], marks: [] };
      line.count += 1;
      if (read.lengthMm !== undefined) line.lengthMm = (line.lengthMm ?? 0) + read.lengthMm;
      line.ids.push(id);
      line.marks.push(markOf(el));
      lines.set(read.key, line);
    }
    const parts: InstallPartLine[] = [...lines.values()].map((l) => ({
      item: l.item,
      size: l.size,
      count: l.count,
      ...(l.lengthMm !== undefined ? { lengthMm: l.lengthMm } : {}),
      quantity: l.lengthMm !== undefined ? `${lengthText(l.lengthMm, units)} (${l.count} pc)` : `${l.count} ea`,
      elementIds: l.ids,
      marks: l.marks,
    }));
    return { number, title: s.title, note: s.note ?? "", elementIds: here, parts };
  });

  const named = [...new Set([...input.members, ...stepsOf.keys()])];
  const missing = named.filter((id) => !present(elements, id)).map((id) => ({ id, steps: stepsOf.get(id) ?? [] }));
  const unassigned = input.members.filter((id) => !stepsOf.has(id) && present(elements, id));
  const repeated = [...stepsOf.entries()].filter(([, at]) => at.length > 1).map(([id, at]) => ({ id, steps: at }));
  return {
    assembly: input.assembly,
    steps,
    unknown,
    unassigned,
    repeated,
    missing,
    unreadable,
    complete: unknown.length === 0 && unassigned.length === 0 && repeated.length === 0 && missing.length === 0 && unreadable.length === 0,
  };
}

/** The records the block reads: every named element (here or not, so an undo redraws) and each part's type. */
function installSequenceReads(elements: Elements, input: InstallSequenceInput): readonly ElementId[] {
  const reads = new Set<string>([...input.members, ...input.steps.flatMap((s) => s.elements)]);
  for (const id of [...reads]) {
    const el = present(elements, id);
    if (el?.kind === "part") reads.add(el.typeId);
    // A measured end can change the material quantity even when the fitting is not an assembly member.
    if (el?.kind === "run_segment") {
      for (const link of [el.links.start, el.links.end]) {
        if (!link) continue;
        reads.add(link.elementId);
        const fitting = present(elements, link.elementId);
        if (fitting?.kind === "run_fitting" && fitting.host) reads.add(fitting.host.segmentId);
      }
    }
    if (el && (el.kind === "run_segment" || el.kind === "run_fitting")) reads.add(el.systemId);
  }
  return [...reads] as ElementId[];
}

const stepWord = (steps: readonly number[]) => (steps.length === 1 ? `step ${steps[0]}` : `steps ${steps.join(", ")}`);

/**
 * The rows the block prints under CHECK: one per thing that doesn't add up, or one saying it all does. `labelOf` names
 * an element as printed (its mark and id); absent, the id alone.
 */
export function installSequenceCheckRows(seq: InstallSequence, labelOf: (id: string) => string = (id) => id): string[][] {
  const rows: string[][] = [];
  for (const u of seq.unknown) rows.push(["Not in the assembly", labelOf(u.id), `named in step ${u.step}`]);
  for (const id of seq.unassigned) rows.push(["In no step", labelOf(id), "member of the assembly"]);
  for (const r of seq.repeated) rows.push(["In more than one step", labelOf(r.id), stepWord(r.steps)]);
  for (const m of seq.missing) rows.push(["Not in the model", m.id, m.steps.length ? `named in ${stepWord(m.steps)}` : "member of the assembly"]);
  for (const u of seq.unreadable) rows.push(["Quantity not read", labelOf(u.id), `step ${u.step}: ${u.reason}`]);
  return rows.length > 0 ? rows : [["Complete", "—", "every member is in the model and in exactly one step"]];
}

/** The sheet the block draws for `input` on `model` (exported for tests and the Showcase). */
export function installSequenceSheetSpec(model: Pick<ModelState, "elements" | "settings">, input: InstallSequenceInput): CalcSheetSpec {
  const seq = installSequenceOf(model, input);
  const sections: CalcSheetTableSection[] = seq.steps.map((s) => ({
    // The note is a row of its own, so a long instruction wraps in the table rather than running past it.
    title: `STEP ${s.number}: ${drawingCaps(s.title)}`,
    headers: ["Part", "Size", "Qty", "Marks"],
    rows: [
      ...(s.note ? [[`Do: ${s.note}`, "", "", ""]] : []),
      ...(s.parts.length > 0 ? s.parts.map((p) => [p.item, p.size || "—", p.quantity, p.marks.join(", ")]) : [["Nothing to install: no element of this step is in the model", "—", "—", "—"]]),
    ],
  }));
  const labelOf = (id: string) => {
    const el = present(model.elements, id);
    const mark = el ? markOf(el) : id;
    return mark === id ? id : `${mark} (${id})`;
  };
  sections.push({ title: "CHECK", headers: ["Finding", "Element", "Where"], rows: installSequenceCheckRows(seq, labelOf) });
  const findings = seq.unknown.length + seq.unassigned.length + seq.repeated.length + seq.missing.length + seq.unreadable.length;
  const n = normalized(input);
  return {
    template: INSTALL_SEQUENCE_SHEET_ID,
    title: `Install sequence for ${seq.assembly}`,
    inputs: [
      { key: "steps", label: "Steps", unit: "1", bind: { from: "typed", value: seq.steps.length }, basis: `${n.members.length} member${n.members.length === 1 ? "" : "s"}; the order is the person's, read from the block` },
      { key: "findings", label: "Findings", unit: "1", bind: { from: "typed", value: findings }, basis: findings === 0 ? "every member is in exactly one step" : "listed under CHECK" },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections,
    result: { key: "findings", label: "Findings" },
    reads: installSequenceReads(model.elements, n),
  };
}

export const INSTALL_SEQUENCE_SHEET: CalcSheetTemplateRow = {
  id: INSTALL_SEQUENCE_SHEET_ID,
  label: "Install sequence for an assembly",
  discipline: "general",
  // No additionalReads: the block watches the project, so a unit-system change or a retyped part redraws it too. Reading
  // it costs one pass over the named ids.
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = installSequenceInputFromOptions(request.options);
    if ("refused" in input) return input;
    return installSequenceSheetSpec(model, input);
  },
};

/** A 3D crop box (as `create_3d_view` takes it), model mm. */
export interface InstallCropBox {
  readonly center: { readonly x: number; readonly y: number; readonly z: number };
  readonly halfSize: { readonly x: number; readonly y: number; readonly z: number };
  readonly rotationDeg: number;
}

/** One picture per step: the crop and scale they share, and what each hides. */
export interface InstallStepPictures {
  /** Round every member's body with 2 ft of room. */
  readonly cropBox: InstallCropBox;
  /** Model units per paper unit: the largest of the usual scales at which the isometric fits `cell`. */
  readonly scale: number;
  /**
   * Per step, in order: what isn't in yet once the step is done (later steps' elements, members no step names), hidden;
   * what earlier steps put in, greyed (drawn halftone); and the step's own elements, hatched, so they stand out in ink
   * and still read on a black and white print.
   */
  readonly steps: readonly { readonly number: number; readonly name: string; readonly center: { x: number; y: number }; readonly hidden: readonly string[]; readonly greyed: readonly string[]; readonly hatched: readonly string[] }[];
}

/** Paper size of one picture's cell, mm. */
const CELLS = { x: 330, y: 45, width: 150, height: 170, columns: 3 };

/** Keep the live table on the left. Fit fewer columns or scale pictures down on narrower sheets. */
export function installPictureGrid(steps: number, drawingMax: { readonly x: number; readonly y: number }): typeof CELLS | null {
  const available = drawingMax.x - CELLS.x;
  const columns = Math.min(CELLS.columns, steps, Math.floor(available / 90));
  if (columns < 1) return null;
  const width = Math.min(CELLS.width, available / columns);
  const height = Math.min(CELLS.height, (drawingMax.y - CELLS.y) / Math.ceil(steps / columns));
  return height >= 90 ? { ...CELLS, columns, width, height } : null;
}
const PICTURE_SCALES = [12, 16, 24, 32, 48, 64, 96, 128, 192] as const;
const FT_MM = 304.8;

/**
 * The per-step pictures for `input`, or null when no member has a body to crop round. Step N hides every member and
 * step element that isn't in once step N is done, so its picture shows what the crew has put in so far, greys what
 * earlier steps put in, and hatches the step's own elements, so they are the ones in ink and read on paper without
 * colour. An element named again in step N is step N's.
 * Only ids in the model are hidden, greyed or hatched (a view's lists name elements). Views are named by `sheetNumber` and step, so a second sheet
 * for the same assembly does not collide with the first (view names are unique; sheet numbers are refused when taken).
 */
export function installStepPictures(model: ModelState, raw: InstallSequenceInput, sheetNumber: string, grid = CELLS): InstallStepPictures | null {
  const problem = installSequenceProblem(raw);
  if (problem) throw new Error(`Install sequence: ${problem}.`);
  const input = normalized(raw);
  const everything = [...new Set([...input.members, ...input.steps.flatMap((s) => s.elements)])].filter((id) => present(model.elements, id));
  const corners = everything.flatMap((id) => {
    const b = elementBodyBox(model, id);
    if (!b) return [];
    return [0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z) => ({
      x: b.origin.x + b.ax.x * x + b.ay.x * y + b.az.x * z,
      y: b.origin.y + b.ax.y * x + b.ay.y * y + b.az.y * z,
      z: b.origin.z + b.ax.z * x + b.ay.z * y + b.az.z * z,
    }))));
  });
  if (corners.length === 0) return null;
  const lo = (k: "x" | "y" | "z") => Math.min(...corners.map((c) => c[k]));
  const hi = (k: "x" | "y" | "z") => Math.max(...corners.map((c) => c[k]));
  const pad = 2 * FT_MM;
  const cropBox: InstallCropBox = {
    center: { x: Math.round((lo("x") + hi("x")) / 2), y: Math.round((lo("y") + hi("y")) / 2), z: Math.round((lo("z") + hi("z")) / 2) },
    halfSize: { x: Math.round((hi("x") - lo("x")) / 2 + pad), y: Math.round((hi("y") - lo("y")) / 2 + pad), z: Math.round((hi("z") - lo("z")) / 2 + pad / 2) },
    rotationDeg: 0,
  };
  // An isometric of the box: (x + y) across at cos 30°, (x + y) sin 30° plus z high.
  const across = 2 * (cropBox.halfSize.x + cropBox.halfSize.y);
  const width = across * Math.cos(Math.PI / 6);
  const height = across * Math.sin(Math.PI / 6) + 2 * cropBox.halfSize.z;
  const scale = PICTURE_SCALES.find((s) => width / s <= grid.width * 0.85 && height / s <= grid.height * 0.75) ?? 192;
  const installed = new Set<string>();
  const steps = input.steps.map((s, i) => {
    const own = new Set(s.elements);
    const earlier = new Set(installed);
    for (const id of s.elements) {
      installed.add(id);
      earlier.delete(id);
    }
    const center = { x: grid.x + grid.width * ((i % grid.columns) + 0.5), y: grid.y + grid.height * (Math.floor(i / grid.columns) + 0.5) };
    return {
      number: i + 1, center, name: `${sheetNumber.trim()} step ${i + 1}: ${s.title}`.slice(0, 120),
      hidden: everything.filter((id) => !installed.has(id)),
      greyed: everything.filter((id) => earlier.has(id)),
      hatched: everything.filter((id) => own.has(id)),
    };
  });
  return { cropBox, scale, steps };
}
