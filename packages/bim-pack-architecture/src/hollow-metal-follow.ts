// SPDX-License-Identifier: Apache-2.0
import { MAX_EDIT_BATCH_STEPS, canonicalJson, elementPlacementOf, elementsOfKind, fineLengthText, joinLinesNear, noteContentFingerprint, organizationOf, partToWorld, phasesCoexist, sharedPhases, unitSystemOf, wallSpan, type Command, type ModelState, type PartInstance, type PartTypeDefinition, type PartTypeElement, type UnitSystem, type Vec2, type Wall } from "@permitzip/bim-kernel";
import { MATERIAL_LAYER_SET_KEY } from "@permitzip/bim-kernel/elements";

import { hollowMetalDetail, type HollowMetalDetail } from "./hollow-metal";
import { hollowMetalApartType, hollowMetalOpeningType, readHollowMetal } from "./hollow-metal-part";
import { hollowMetalPieceTypes, hollowMetalTypeIs } from "./hollow-metal-pieces";
import { HOLLOW_METAL_SHEET_DEEPEST, hollowMetalSheetCommands, hollowMetalSheetId, hollowMetalViewIds, type HollowMetalSheetPlace } from "./hollow-metal-sheet";

/**
 * A new thickness for a wall with hollow metal frames in it, as one edit: the wall, each frame and its steel worked
 * again and still centered, and the shop drawing. The drawing is made at the old size and at the new one, and only what
 * differs is changed, so what a person added or moved stays.
 */

type Batch = Extract<Command, { type: "batch_edits" }>;
type Step = Batch["commands"][number];
type Elements = ModelState["elements"];

export interface HollowMetalFrameChange {
  readonly partId: string;
  readonly mark: string;
  readonly before: HollowMetalDetail;
  readonly after: HollowMetalDetail;
}
export type HollowMetalWallChange =
  /** `frames` is empty for a wall with none in it: then only the wall changes. */
  | { readonly ok: true; readonly command: Batch; readonly frames: readonly HollowMetalFrameChange[] }
  /** Why not, in words. Nothing was changed. */
  | { readonly ok: false; readonly problems: readonly string[] };

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
/** Where the drawing puts it now, or as far from there as a person had moved it. */
const shifted = (now: number, was: number, next: number) => (was === next ? now : Math.abs(now - was) < 0.01 ? next : now + next - was);
const shiftedPoint = (now: Vec2, was: Vec2, next: Vec2): Vec2 => ({ x: shifted(now.x, was.x, next.x), y: shifted(now.y, was.y, next.y) });

/** Why this wall can't be given a thickness of its own, or null. */
function wallProblem(wall: Wall): string | null {
  const { placement } = wall;
  if (wall.typeId !== undefined) return "This wall's thickness comes from its type. Change the type, or take the wall off it first.";
  if (wall.values?.[MATERIAL_LAYER_SET_KEY] !== undefined) return "This wall is made of layers, and they set its thickness. Change the layers instead.";
  if (placement && placement.kind !== "line") return "This wall isn't straight, so a frame in it can't follow.";
  if (placement && placement.lateral !== "center") return "This wall is placed by its face, so it would grow to one side. Place it by its center line first.";
  return null;
}

/** Whether a frame, read at the middle of its throat, stands in this wall and square to it. */
export function standsInWall(elements: Elements, wall: Wall, part: PartInstance, wallY: number, frameHeight?: number): boolean {
  if (part.planned || part.mount) return false;
  const line = elementPlacementOf(elements, wall);
  if (!line?.levelKnown || line.placement.kind !== "line" || part.levelId !== line.placement.levelId) return false;
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y, length = Math.hypot(dx, dy);
  if (!length) return false;
  const off = ({ x, y }: Vec2) => ((x - wall.start.x) * -dy + (y - wall.start.y) * dx) / length;
  const middle = partToWorld(part, { x: 0, y: wallY }), along = ((middle.x - wall.start.x) * dx + (middle.y - wall.start.y) * dy) / length;
  if (!(along >= 0 && along <= length && Math.abs(off(middle)) <= wall.thickness / 2 && Math.abs(off(partToWorld(part, { x: 1000, y: wallY })) - off(middle)) < 1)) return false;
  if (!phasesCoexist(organizationOf({ elements, connections: [] }), wall, part)) return false;
  // Both offsets are relative to the same level. A matching plan does not
  // make a parapet above the frame or a low wall below it its host.
  const { base, top } = wallSpan(wall, middle);
  return part.offsetMm < top && (frameHeight === undefined || part.offsetMm + frameHeight > base);
}

/** A person's own changes to a type stay: only its sizes and its shape are worked again. */
const reworked = (now: PartTypeDefinition, next: PartTypeDefinition): PartTypeDefinition => ({ ...now, typeValues: { ...now.typeValues, ...next.typeValues }, ...(next.model ? { model: next.model } : {}) });

/** `now` with each line that changes swapped for its new one, and a person's own lines kept. Null when a person rewrote one that has to change. */
function followLines(now: readonly string[], was: readonly string[], next: readonly string[]): readonly string[] | null {
  if (same(now, was)) return next;
  if (was.length !== next.length) return null;
  const out = [...now];
  for (const [i, line] of was.entries()) {
    const to = next[i];
    if (to === undefined || to === line) continue;
    const at = now.indexOf(line);
    if (at < 0 || now.lastIndexOf(line) !== at) return null;
    out[at] = to;
  }
  return out;
}

const saidOf = ({ runs }: { readonly runs: readonly { readonly text: string }[] }) => runs.map(({ text }) => text).join("");

/** What brings one thing on the drawing from `was` to `next`. Text: why it can't follow. What a person deleted stays deleted. */
function followItem(elements: Elements, was: Command, next: Command): readonly Step[] | string {
  if (same(was, next)) return [];
  const byHand = (what: string) => `${what} was changed by hand, where this has to write a new size. Put it back or delete it, then try again.`;
  if (was.type === "place_part" && next.type === "place_part") {
    const part = elements[next.partId];
    if (part?.kind !== "part" || part.planned) return [];
    const to = shiftedPoint(part.position, was.position, next.position), delta = { x: to.x - part.position.x, y: to.y - part.position.y };
    return Math.hypot(delta.x, delta.y) < 0.0005 ? [] : [{ type: "move_elements", ids: [part.id], delta }];
  }
  if (was.type === "create_view" && next.type === "create_view") {
    const view = elements[next.viewId];
    if (view?.kind !== "view" || view.deleted || !was.crop || !next.crop) return [];
    const { scale } = next.props ?? {}, cut = view.props?.section, [cutWas, cutNext] = [was.props?.section, next.props?.section];
    return [{
      type: "set_view_properties", viewId: view.id, keepViewportCenter: true,
      crop: { min: shiftedPoint(view.cropMin, was.crop.min, next.crop.min), max: shiftedPoint(view.cropMax, was.crop.max, next.crop.max) },
      props: {
        ...(scale !== was.props?.scale ? { scale } : {}),
        ...(cut && cutWas && cutNext ? { section: { ...cut, start: shiftedPoint(cut.start, cutWas.start, cutNext.start), end: shiftedPoint(cut.end, cutWas.end, cutNext.end) } } : {}),
      },
    }];
  }
  if (was.type === "place_viewport" && next.type === "place_viewport") {
    // Its scale and size came with its view.
    const viewport = elements[next.viewportId];
    return viewport?.kind !== "viewport" || viewport.deleted || same(was.center, next.center) ? [] : [{ type: "move_viewport", viewportId: viewport.id, center: shiftedPoint(viewport.center, was.center, next.center) }];
  }
  if (was.type === "add_drawing_item" && next.type === "add_drawing_item") {
    const item = elements[next.itemId];
    if (item?.kind !== "drawing_item" || item.deleted) return [];
    if (item.shape !== next.shape || item.points.length !== next.points.length || item.dim?.textOverride !== undefined) return byHand(`A ${next.shape} on the shop drawing`);
    if (next.text !== was.text && item.text !== was.text) return byHand(`"${item.text ?? was.text ?? ""}" on the shop drawing`);
    const points = item.points.map((point, i) => shiftedPoint(point, was.points[i] ?? point, next.points[i] ?? point));
    const line = item.dim && was.dim && next.dim && was.dim.offsetMm !== next.dim.offsetMm ? { dim: { ...item.dim, offsetMm: shifted(item.dim.offsetMm, was.dim.offsetMm, next.dim.offsetMm) } } : {};
    return [{ type: "update_drawing_item", itemId: item.id, points, ...line, ...(next.text !== was.text ? { text: next.text } : {}) }];
  }
  if (was.type === "add_field_block" && next.type === "add_field_block") {
    const item = elements[next.itemId];
    if (item?.kind !== "drawing_item" || item.deleted || !item.block) return [];
    const lines = followLines(item.block.template.split("\n"), was.block.template.split("\n"), next.block.template.split("\n"));
    return lines ? [{ type: "edit_field_block", itemId: item.id, template: lines.join("\n") }] : byHand(`The table "${item.block.title ?? ""}"`);
  }
  if (was.type === "create_text_note" && next.type === "create_text_note") {
    const item = elements[next.itemId];
    if (item?.kind !== "drawing_item" || item.deleted || !item.note) return [];
    const now = item.note.paragraphs.map(saidOf), lines = followLines(now, was.paragraphs.map(saidOf), next.paragraphs.map(saidOf));
    // A line that changes is plain text all in one style.
    return lines ? [{
      type: "edit_text_note", itemId: item.id, expectedContent: noteContentFingerprint(item),
      paragraphs: item.note.paragraphs.map((paragraph, i) => ({ ...paragraph, runs: lines[i] === now[i] ? [...paragraph.runs] : [{ ...paragraph.runs[0], text: lines[i] ?? "" }] })),
    }] : byHand("The note on the shop drawing");
  }
  return "The shop drawing would need other items at this size, so it can't follow.";
}

/** The shop drawing made for this frame, by what its cut list counts. Null when it has none. */
function drawingOf(elements: Elements, type: PartTypeElement, detail: HollowMetalDetail): Pick<HollowMetalSheetPlace, "key" | "stem"> | null {
  const stem = /^(.+)-opening-type$/.exec(type.id)?.[1];
  const marks = new Set(detail.pieces.map(({ mark }) => mark));
  for (const view of elementsOfKind(elements, "view")) {
    const key = /^view-(.+)-cut-list$/.exec(view.id)?.[1];
    if (!stem || !key || elements[hollowMetalViewIds(key).flat]?.kind !== "view") continue;
    if (view.props?.scheduleV2?.filters.some(({ path, op, value }) => {
      if (path !== "type_mark") return false;
      // Older saved shop drawings used the frame's prefix. New drawings list each piece exactly.
      if (op === "contains") return value === `${detail.opening.mark}-`;
      return op === "in" && Array.isArray(value) && new Set(value).size === marks.size &&
        value.every((piece: unknown) => typeof piece === "string" && marks.has(piece));
    })) return { key, stem };
  }
  return null;
}

/** Everything a frame's own drawing and steel need for its new size, once its opening is worked again. */
function followFrame(elements: Elements, type: PartTypeElement, parts: readonly PartInstance[], before: HollowMetalDetail, after: HollowMetalDetail, say: (mm: number) => string): { readonly steps: readonly Step[]; readonly problems: readonly string[] } {
  const { mark } = before.opening, types = elementsOfKind(elements, "part_type");
  if (types.some((other) => {
    if (other.id === type.id || hollowMetalTypeIs(other.definition) !== "opening") return false;
    const read = readHollowMetal(other.definition);
    // Cut-list string filters ignore case, and display type names may be renamed.
    return read.ok ? read.detail.opening.mark.toLowerCase() === mark.toLowerCase()
      : other.definition.typeName.toLowerCase() === type.definition.typeName.toLowerCase();
  })) return { steps: [], problems: [`Two frames are marked ${mark}, so their steel can't be told apart. Give one another mark.`] };
  const pieces = hollowMetalPieceTypes(after), previousPieces = hollowMetalPieceTypes(before);
  const drawing = drawingOf(elements, type, before);
  const stem = /^(.+)-opening-type$/.exec(type.id)?.[1];
  // The Showcase and script kit derive different stable ids. Only the actual placed
  // opening with its drawing attests to the Showcase naming scheme.
  const seeded = drawing !== null && stem !== undefined && parts.some(({ id }) => id === `${stem}-opening`);
  if (drawing && !seeded) return { steps: [], problems: [`The opening for ${mark}'s drawing could not be identified. Check which frame owns the drawing before changing the wall.`] };
  const related = new Map<string, PartTypeDefinition>([[type.id, hollowMetalOpeningType(after)]]);
  const problems: string[] = [];
  const own = (kind: "apart" | "piece", kitId: string, seededId: string | undefined, previous: PartTypeDefinition, next: PartTypeDefinition) => {
    const expected = seeded ? seededId : kitId, alternate = seeded ? kitId : seededId;
    const found = expected === undefined ? undefined : elements[expected];
    if (alternate !== undefined && alternate !== expected && elements[alternate] !== undefined) {
      problems.push(`The identity of ${previous.typeName} is ambiguous. Give the frame's related types distinct ids first.`);
      return;
    }
    if (!found) {
      // A matching display label alone does not prove a companion belongs to this opening.
      if (types.some(({ definition }) => hollowMetalTypeIs(definition) === kind && (kind === "apart" ? definition.typeName === previous.typeName : definition.typeMark === previous.typeMark))) {
        problems.push(`The identity of ${previous.typeName} isn't known. Give the frame its own related type first.`);
      }
      return;
    }
    if (found.kind !== "part_type" || hollowMetalTypeIs(found.definition) !== kind || !same(found.definition.model, previous.model)) {
      problems.push(`The related type for ${previous.typeName} no longer matches its worked geometry. Check it before changing the wall.`);
      return;
    }
    // The generated cut list and drawing labels name the original piece mark.
    if (kind === "piece" && found.definition.typeMark !== previous.typeMark) {
      problems.push(`${found.definition.typeMark ?? found.definition.typeName} no longer matches the frame's piece mark ${previous.typeMark}. Put the mark back before changing the wall.`);
      return;
    }
    related.set(found.id, next);
  };
  own("apart", `${type.id}-apart`, stem === undefined ? undefined : `${stem}-apart-type`, hollowMetalApartType(before), hollowMetalApartType(after));
  for (const piece of pieces) {
    const previous = previousPieces.find((one) => one.mark === piece.mark);
    if (!previous) {
      problems.push(`The wall change would add ${piece.mark}. Work the frame again first.`);
      continue;
    }
    own("piece", `${type.id}-${piece.mark.slice(mark.length + 1).toLowerCase()}`, stem === undefined ? undefined : `${stem}-piece-type-${piece.mark.toLowerCase()}`, previous.definition, piece.definition);
  }
  if (problems.length) return { steps: [], problems };
  const saved = types.flatMap((one) => {
    const next = related.get(one.id), definition = next && reworked(one.definition, next);
    return definition && !same(definition, one.definition) ? [{ typeId: one.id, definition }] : [];
  });
  const steps: Step[] = saved.length ? [{ type: "save_part_types", label: `Hollow metal frame ${mark}`, types: saved }] : [];
  // The middle of its throat stays where it is.
  const back = before.size.wallY - after.size.wallY;
  if (back !== 0) for (const part of parts) {
    const to = partToWorld(part, { x: 0, y: back });
    steps.push({ type: "move_elements", ids: [part.id], delta: { x: to.x - part.position.x, y: to.y - part.position.y } });
  }

  const drawn = seeded && drawing ? parts.find(({ id }) => id === `${drawing.stem}-opening`) : undefined;
  if (!drawing || !drawn) return { steps, problems: [] };
  const sheet = elements[hollowMetalSheetId(drawing.key)], name = sheet?.kind === "sheet" ? `sheet ${sheet.number}` : "the shop drawing";
  if (Math.abs(drawn.rotationDeg % 360) > 1e-6) return { steps, problems: [`${mark} was turned after ${name} was drawn, so the drawing can't follow it.`] };
  if (after.size.depth > HOLLOW_METAL_SHEET_DEEPEST) return { steps, problems: [`The frame would be ${say(after.size.depth)} deep, and ${name} has room for one up to ${say(HOLLOW_METAL_SHEET_DEEPEST)}. Make the wall thinner.`] };
  const place: HollowMetalSheetPlace = { ...drawing, wall: partToWorld(drawn, { x: 0, y: before.size.wallY }), levelId: drawn.levelId, level: "", groupId: drawn.groupId ?? "" };
  const items = (detail: HollowMetalDetail) => {
    const { parts: placed, views, sheet: onSheet } = hollowMetalSheetCommands(detail, place);
    // The opening itself has already moved with the rest.
    return [...placed.slice(1), ...views, ...onSheet];
  };
  const old = items(before), drawingProblems = new Set<string>();
  for (const [i, next] of items(after).entries()) {
    const was = old[i], made = was ? followItem(elements, was, next) : [];
    if (typeof made === "string") drawingProblems.add(made);
    else steps.push(...made);
  }
  return { steps, problems: [...drawingProblems] };
}

/**
 * The one edit that gives a wall a new thickness, with every hollow metal frame in it. It changes nothing itself: send
 * `command`, and one undo puts it all back. `units` is what a refusal says sizes in.
 */
export function hollowMetalWallChange(model: Pick<ModelState, "elements" | "settings">, wallId: string, thicknessMm: number, units: UnitSystem = unitSystemOf(model.settings)): HollowMetalWallChange {
  const { elements } = model, wall = elements[wallId], say = (mm: number) => fineLengthText(mm, units);
  const refuse = (...problems: readonly string[]): HollowMetalWallChange => ({ ok: false, problems });
  if (wall?.kind !== "wall") return refuse("That isn't a wall.");
  // The model keeps a wall's thickness to a tenth of a millimeter.
  const thickness = Math.round(thicknessMm * 10) / 10;
  if (!(thickness > 0 && thickness <= 10_000)) return refuse("Give the wall a thickness more than zero and no more than 10 m.");
  const problem = wallProblem(wall);
  if (problem) return refuse(problem);

  const steps: Step[] = wall.thickness === thickness ? [] : [{ type: "set_element_thickness", elementIds: [wall.id], thicknessMm: thickness }];
  const frames: HollowMetalFrameChange[] = [], problems: string[] = [], placed = elementsOfKind(elements, "part");
  for (const type of elementsOfKind(elements, "part_type")) {
    if (hollowMetalTypeIs(type.definition) !== "opening") continue;
    const all = placed.filter(({ typeId }) => typeId === type.id);
    if (all.length === 0) continue;
    const read = readHollowMetal(type.definition), name = type.definition.typeName;
    if (!read.ok) {
      // Its own numbers can't say where its throat is, so look for it where it stands.
      if (all.some((part) => standsInWall(elements, wall, part, 0))) problems.push(...read.problems);
      continue;
    }
    const before = read.detail, inside = all.filter((part) => standsInWall(elements, wall, part, before.size.wallY, before.size.frameHeight));
    if (inside.length === 0) continue;
    if (inside.length < all.length) {
      problems.push(`${name} is also placed outside this wall, and it would change there too. Give this one a type of its own first.`);
      continue;
    }
    if (elementsOfKind(elements, "wall").some((other) => other.id !== wall.id &&
      inside.some((part) => standsInWall(elements, other, part, before.size.wallY, before.size.frameHeight)))) {
      problems.push(`${name} stands in more than one wall. Check which wall owns the frame before resizing it.`);
      continue;
    }
    const opening = { ...before.opening, wall: { ...before.opening.wall, thicknessMm: thickness } }, worked = hollowMetalDetail(opening);
    if (!worked.ok) {
      const inUnits = hollowMetalDetail(opening, units);
      problems.push(...(inUnits.ok ? worked : inUnits).problems.map((why) => `${name}: ${why}`));
      continue;
    }
    const followed = followFrame(elements, type, inside, before, worked.detail, say);
    problems.push(...followed.problems);
    steps.push(...followed.steps);
    frames.push(...inside.map((part) => ({ partId: part.id, mark: part.mark || name, before, after: worked.detail })));
  }
  if (problems.length) return refuse(...problems);
  if (steps.length > MAX_EDIT_BATCH_STEPS) return refuse(`The wall and its frames need ${steps.length} edits. The limit for one batch is ${MAX_EDIT_BATCH_STEPS}.`);
  if (steps.length === 0) return refuse(`The wall is already ${say(thickness)} thick.`);
  return { ok: true, command: { type: "batch_edits", label: `Wall to ${say(thickness)}${frames.length ? `, with ${frames.map(({ mark }) => mark).join(", ")}` : ""}`.slice(0, 160), commands: steps }, frames };
}

/** Find physical frame hosts and follow equal-width endpoint joins from a unique host. */
export function frameWallChain(model: Pick<ModelState, "elements" | "connections">, partId: string): { readonly hostIds: readonly string[]; readonly joinedIds: readonly string[] } {
  const { elements } = model, part = elements[partId];
  const none = { hostIds: [], joinedIds: [] };
  if (part?.kind !== "part") return none;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type" || hollowMetalTypeIs(type.definition) !== "opening") return none;
  const read = readHollowMetal(type.definition);
  if (!read.ok) return none;
  const { wallY, frameHeight } = read.detail.size;
  const hosts = elementsOfKind(elements, "wall").filter((wall) => standsInWall(elements, wall, part, wallY, frameHeight));
  const hostIds = hosts.map(({ id }) => id).sort(), [host] = hosts;
  if (!host || hosts.length !== 1) return { hostIds, joinedIds: [] };
  const joined = [host], organization = organizationOf(model);
  const level = (wall: Wall) => {
    const line = elementPlacementOf(elements, wall);
    return line?.levelKnown && line.placement.kind === "line" ? line.placement.levelId : undefined;
  };
  const meets = (a: Wall, b: Wall, p: Vec2, q: Vec2) => {
    if (Math.hypot(p.x - q.x, p.y - q.y) >= 1) return false;
    const one = wallSpan(a, p), two = wallSpan(b, q);
    return Math.max(one.base, two.base) < Math.min(one.top, two.top);
  };
  // Reuse the kernel join index for candidates. The fabrication rule is stricter
  // than a drawn corner, so still check both endpoints and the vertical spans.
  const levelId = level(host), seen = new Set<string>(hostIds);
  let common = host;
  if (levelId) for (const wall of joined) for (const p of [wall.start, wall.end]) {
    for (const id of joinLinesNear(elements, levelId, p)) {
      if (seen.has(id)) continue;
      const other = elements[id];
      if (other?.kind !== "wall" || other.thickness !== host.thickness || level(other) !== levelId || !phasesCoexist(organization, wall, other)) continue;
      if (!meets(wall, other, p, other.start) && !meets(wall, other, p, other.end)) continue;
      if (!phasesCoexist(organization, host, other) || !phasesCoexist(organization, part, other)) continue;
      // A retained wall can link separate generations. Require one phase shared by the entire chain.
      const overlap = sharedPhases(organization, common, other);
      if (!overlap) throw new Error("The joined walls span different construction phases. Check which walls should change together.");
      common = { ...other, phaseCreated: overlap.phaseCreated, ...(overlap.phaseDemolished === null ? {} : { phaseDemolished: overlap.phaseDemolished }) };
      seen.add(id);
      joined.push(other);
    }
  }
  return { hostIds, joinedIds: [...seen].sort() };
}
