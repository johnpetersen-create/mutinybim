// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * What a panel layout stores: the panel, how it is laid and how it is
 * fastened, on which framing. The panels, their cuts and every fastener are
 * worked out from the framing on every read.
 */
export const WOOD_PANELS_CLASS = "struct.wood_panels";
export const WOOD_PANELS_CATEGORY = "wood_panels";

const id = z.string().trim().min(1).max(200);
const words = (max: number) => z.string().trim().min(1).max(max);
const source = z.string().trim().min(3).max(200);
const inches = (max: number) => z.number().finite().positive().max(max);
const unique = (l: readonly unknown[]) => new Set(l).size === l.length;

export const PANEL_FACES = ["outside", "inside", "left", "right", "both", "top"] as const;
export const PANEL_EDGES = ["on_framing", "blocked", "tongue_and_groove", "clips", "unblocked"] as const;

const nailing = z.strictObject({
  /** What is driven, as the schedule names it: "8d common, 2-1/2 in. x 0.131 in.". */
  fastener: words(80),
  edgeIn: inches(24),
  fieldIn: inches(24),
  /** Round the face's own outline, where the schedule gives another spacing. */
  boundaryIn: inches(24).optional(),
  /** From a panel's edge to its nail line. */
  edgeDistanceIn: inches(3),
  /** A line of nails in every ply that lies side by side. Left out, one line for the group. */
  everyPly: z.boolean().optional(),
  source,
});
export type PanelNailingSetting = z.output<typeof nailing>;
const application = z.strictObject({
  id: words(40),
  sets: z.array(id).min(1).max(60).refine(unique, "names a set twice"),
  /** A wall's sides, left and right looking from its start to its end; a floor or roof has only its top. */
  face: z.enum(PANEL_FACES),
  panel: z.strictObject({ name: words(80), grade: words(60).optional(), thicknessIn: inches(4), lengthIn: inches(480), widthIn: inches(240), treatment: words(60).optional(), source })
    .refine((p) => p.lengthIn >= p.widthIn, "a panel's length is its strength axis and is not less than its width"),
  /** The strength axis over the supports, or along them (a wall panel stood on end). */
  strength: z.enum(["across", "along"]),
  /** How far every other row is moved along the strength axis. */
  staggerIn: z.number().finite().nonnegative().max(480).optional(),
  /** Where the first panel starts: at the face's corner, or where the fewest joints miss the framing. */
  start: z.enum(["corner", "framing"]),
  /** Moves the first panel from the face's own low corner: across the supports, then along them. */
  originIn: z.tuple([z.number().finite().min(-480).max(480), z.number().finite().min(-480).max(480)]).optional(),
  /** Walls: how far the panel runs past the plates, to lap a rim or a floor. */
  lapIn: z.strictObject({ below: z.number().finite().min(0).max(48).optional(), above: z.number().finite().min(0).max(48).optional() }).optional(),
  /** What the design calls for at edges that cross the supports. */
  edges: z.enum(PANEL_EDGES),
  nailing: nailing.optional(),
  kerfIn: z.number().finite().nonnegative().max(1),
  /** The space left between panels. The grid keeps the panel's nominal size, so each panel is cut or made short by it. */
  gapIn: z.number().finite().nonnegative().max(0.5).optional(),
  spare: z.strictObject({ percent: z.number().finite().min(0).max(50), source }).optional(),
  /** Pieces narrower than this are reported. */
  leastIn: inches(48).optional(),
}).refine((a) => a.start === "corner" || (a.originIn?.[0] ?? 0) === 0, "starts on the framing and also moves the first panel across it: state one");
const settings = z.strictObject({ applications: z.array(application).min(1).max(12).refine((l) => unique(l.map((a) => a.id)), "names an application twice") });
export type WoodPanelsInput = z.input<typeof settings>;
export type WoodPanelsSettings = z.output<typeof settings>;
export type PanelApplication = WoodPanelsSettings["applications"][number];

/** Use the same purchasing identity for sheet nesting and price lookup. Escape
 * separators so a treatment containing a slash cannot stand for another grade. */
export function panelStockKey(p: PanelApplication["panel"]): string {
  const encode = (text: string) => text.replaceAll("~", "~0").replaceAll("/", "~1");
  const treatment = p.treatment || p.grade ? "/" + encode(p.treatment ?? "") : "";
  const grade = p.grade ? "/" + encode(p.grade) : "";
  return `panel/${encode(p.name)}/${p.thicknessIn}/${p.lengthIn}x${p.widthIn}${treatment}${grade}`;
}


const FIELD: JsonField<WoodPanelsSettings> = {
  key: "struct.wood_panels", max: 8000, label: "Panel layout", property: "WoodPanels", schema: settings,
  description: "JSON: { applications: [{ id, sets, face (outside | inside | left | right | both | top), panel: { name, grade?, thicknessIn, lengthIn, widthIn, treatment?, source }, strength (across | along the supports), staggerIn?, start (corner | framing), originIn?, lapIn?, edges (on_framing | blocked | tongue_and_groove | clips | unblocked), nailing?: { fastener, edgeIn, fieldIn, boundaryIn?, edgeDistanceIn, everyPly?, source }, kerfIn, gapIn?, spare?: { percent, source }, leastIn? }] }. Every value is typed with its source; none is assumed.",
};
export const woodPanelsParameters = (): PackParameterSet["parameters"] => jsonParameters([FIELD], { classId: WOOD_PANELS_CLASS, group: "Panel layout", pset: "MutinyBIM_WoodPanels" });
export const isWoodPanels = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === WOOD_PANELS_CLASS;
export const woodPanelSets = (elements: Readonly<Record<string, BimElement>>): BimElement[] => elementsOfKind(elements, "component").filter(isWoodPanels).sort((a, b) => (a.id < b.id ? -1 : 1));

const memo = new WeakMap<BimElement, { readonly settings: WoodPanelsSettings | null; readonly problems: readonly string[] }>();
export function readWoodPanelsSettings(el: BimElement): { readonly settings: WoodPanelsSettings | null; readonly problems: readonly string[] } {
  const hit = memo.get(el);
  if (hit) return hit;
  const problems: string[] = [];
  const out = { settings: readJson(el, FIELD, problems) ?? null, problems };
  memo.set(el, out);
  return out;
}
export function woodPanelsValues(value: WoodPanelsInput): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const parsed = settings.safeParse(value);
  const bad = writeJson(FIELD, parsed.success ? parsed.data : (value as WoodPanelsSettings), out);
  return bad ? { refused: bad } : { values: out };
}
