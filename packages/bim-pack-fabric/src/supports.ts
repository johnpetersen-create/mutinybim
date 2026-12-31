import { z } from "zod";
import { type BimElement, type ElementKindItem, type PackClass } from "@permitzip/bim-pack/runtime";
import { asElementId, type ModelElementBase, type ModelState } from "@permitzip/bim-kernel";
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import type { SailToGroundInput } from "./ground";
import type { Vec3 } from "./solver";

const kinds = ["fabric.mast", "fabric.stay"] as const;
const xy = z.object({ x: z.number(), y: z.number() });
const support = z.object({
  kind: z.enum(kinds), levelId: z.string(), label: z.string(),
  start: xy, end: xy, diameterMm: z.number().positive(), heightMm: z.number().positive(),
  deleted: z.literal(false).optional(),
});
const decode = (el: unknown) => support.safeParse(el).data;
const label = (kind: string) => kind === "fabric.mast" ? "Sail mast" : "Sail stay";

export const SUPPORT_CLASSES: readonly PackClass[] = kinds.map((kind) => ({
  id: kind, label: label(kind), discipline: "structure",
  ifc: { entity: "IfcMember" }, recognize: { elementKinds: [kind] },
}));

/** The two ends of the line are the ground and high end respectively. All heights are relative to the host level. */
export const SUPPORT_KINDS: readonly ElementKindItem[] = kinds.map((kind): ElementKindItem => ({
  kind, label: label(kind), nature: "physical", viewCategory: "structure",
  create: {
    placements: ["line"],
    make({ id, levelId, placement, size, label: name }) {
      if (placement.kind !== "line" || !size?.heightMm || !size.widthMm) return { refused: "Draw a support from foot to head with a height and diameter (width)." };
      const record: ModelElementBase & z.infer<typeof support> & { classId: string } = { id: asElementId(id), kind, levelId, version: 0, authoredRev: {}, classId: kind, label: name ?? label(kind),
        diameterMm: size.widthMm, heightMm: size.heightMm, start: placement.start, end: placement.end };
      const stored: ModelElementBase & { readonly kind: string } = record;
      return stored as BimElement;
    },
    relocate(saved, placement) {
      if (placement.kind !== "line" || !decode(saved)) return { refused: "A complete support moves on a line from foot to head." };
      return { ...saved, start: placement.start, end: placement.end } as BimElement;
    },
  },
  anchor: (el) => decode(el)?.start ?? { x: 0, y: 0 },
  tagText: (el) => decode(el)?.label ?? null,
  pickShape(el) {
    const r = decode(el);
    return r ? { form: "segment", a: r.start, b: r.end, halfWidthMm: r.diameterMm / 2 } : null;
  },
  planGraphics(el) {
    const r = decode(el);
    return r ? [{ form: "line", a: r.start, b: r.end, pen: kind === "fabric.mast" ? "wide" : "thin" }] : null;
  },
  solid(el, { elements }) {
    const r = decode(el);
    const level = r && elements[r.levelId];
    if (!r || level?.kind !== "level") return null;
    const z = level.elevationMm;
    return { form: "swept_disk", category: "structure", role: "architecture", radialSegments: 16,
      paths: [{ radiusMm: r.diameterMm / 2, pointsMm: [{ ...r.start, z }, { ...r.end, z: z + r.heightMm }] }] };
  },
}));

const link = z.object({
  levelId: z.string(), origin: xy,
  masts: z.array(z.object({ id: z.string(), corner: z.string(), mast: z.string(), stays: z.array(z.string()).max(32) })).max(64),
});

/** Store native references in place of any coordinates controlled by these supports. */
export function modeledSail(input: SailToGroundInput, prefix: string, levelId: string, origin = { x: -24000, y: -24000 }) {
  const plan = ([x, y]: Vec3) => ({ x: origin.x + x * 1000, y: origin.y + y * 1000 });
  const commands: Record<string, unknown>[] = [];
  const { masts, net, ...caseData } = input;
  const anchors_m = { ...net.anchors_m };
  const refs = masts.map(({ id, corner, base_m, stays_m }) => {
    const top = anchors_m[corner];
    if (!top || top[2] <= 0) throw new Error(`Missing raised corner ${corner}`);
    delete anchors_m[corner];
    const draw = (kind: typeof kinds[number], label: string, foot: Vec3, widthMm: number) => {
      const elementId = `${prefix}-fab002-${label}`;
      if (foot[2] !== 0) throw new Error(`Support ${label} must start on the host level`);
      commands.push({ type: "create_element", kind, elementId, levelId, label, size: { widthMm, heightMm: top[2] * 1000 },
        placement: { kind: "line", start: plan(foot), end: plan(top) } });
      return elementId;
    };
    return { id, corner, mast: draw("fabric.mast", id, base_m, 120),
      stays: stays_m.map((p, i) => draw("fabric.stay", `${id}-stay-${i + 1}`, p, 16)) };
  });
  return { commands, options: optionPieces("sail", JSON.stringify({ ...caseData, net: { ...net, anchors_m }, supports: { origin, levelId, masts: refs } })) };
}

export function materializeSail(model: ModelState, raw: unknown, reads: string[]): { input: unknown } | { refused: string } {
  if (!raw || typeof raw !== "object" || !("supports" in raw)) return { input: raw };
  const parsed = link.safeParse(raw.supports);
  if (!parsed.success || !("net" in raw) || !raw.net || typeof raw.net !== "object" ||
      !("anchors_m" in raw.net) || !raw.net.anchors_m || typeof raw.net.anchors_m !== "object")
    return { refused: "The modeled sail's support references or anchors are incomplete." };
  const { origin, levelId, masts: refs } = parsed.data;
  const ids = refs.flatMap((m) => [m.mast, ...m.stays]);
  reads.push(levelId, ...ids);
  if (new Set(ids).size !== ids.length || model.elements[levelId]?.kind !== "level")
    return { refused: "The sail needs distinct supports on an existing level." };
  const at = ({ x, y }: z.infer<typeof xy>, z = 0): Vec3 => [(x - origin.x) / 1000, (y - origin.y) / 1000, z / 1000];
  const anchors = new Map<string, unknown>(Object.entries(raw.net.anchors_m));
  const masts = [];
  for (const { id, mast, stays, corner } of refs) {
    const post = decode(model.elements[mast]);
    if (post?.kind !== "fabric.mast" || post.levelId !== levelId || anchors.has(corner))
      return { refused: `Check mast ${mast} and its connection at ${corner}.` };
    const stays_m: Vec3[] = [];
    for (const ref of stays) {
      const guy = decode(model.elements[ref]);
      if (guy?.kind !== "fabric.stay" || guy.levelId !== levelId || guy.end.x !== post.end.x || guy.end.y !== post.end.y || guy.heightMm !== post.heightMm)
        return { refused: `Stay ${ref} must meet the head of ${mast}.` };
      stays_m.push(at(guy.start));
    }
    anchors.set(corner, at(post.end, post.heightMm));
    masts.push({ id, corner, base_m: at(post.start), stays_m });
  }
  const { supports: _links, ...rest } = raw;
  return { input: { ...rest, net: { ...raw.net, anchors_m: Object.fromEntries(anchors) }, masts } };
}
