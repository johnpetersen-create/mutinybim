// SPDX-License-Identifier: Apache-2.0
import { aabbOf, boxAroundAabb, boxCorners, commandSchema, siteOf, viewCropBox3d, type ModelState, partDefinition, PROJECT_MATERIAL_ENTRY_TYPE, type Command, type Painting, type PaintMark, type PartMaterial, type PartTypeDefinition, type ProjectMaterialEntry, type SiteScatterGroup, type SiteScatterInstance, type ViewAtmosphere } from "@permitzip/bim-kernel";
import { CURATED_VISUAL_ASSET_ID } from "../curated-visual-assets";

/**
 * A building site in winter, for any model: low sun, haze, snow with worn
 * patches, a wet slab, a site office and pines all round. It is ordinary data
 * (commands, painted finishes, a view's atmosphere), so it syncs, undoes and
 * is edited like the rest of the model, and nothing in it is a special case.
 *
 * The pines are the site's visual context, not elements: no schedule, takeoff
 * or clash check ever reads them. The slab, the ground and the office are
 * elements, because people stand on them and walk into them.
 */

export interface WinterSiteBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface WinterSiteOptions {
  /** Starts the id of everything this makes. */
  readonly id: string;
  readonly levelId: string;
  /** The slab people work on, model mm, square to the axes. Snow starts at its edge. */
  readonly yard: WinterSiteBounds;
  /** A slab that is already there, exactly as big as `yard`: it is painted wet. Left out, one is made. */
  readonly slabId?: string;
  /** Saved 3D views to light, the ones people walk from. Their crop boxes grow to hold the snow and the pines. */
  readonly viewIds?: readonly string[];
  /** A group everything made here joins, for a site that shows on its own views only. Those views must show it already. Left out, only the snow has a group, which `viewIds` alone show: laid out as wide as it is, it would bury every plan. */
  readonly groupId?: string;
  /** Where the site office stands, model mm. Left out, none does. */
  readonly office?: { readonly x: number; readonly y: number; readonly rotationDeg?: number };
  /** Override the other scatter groups to keep. By default preserve all of them. */
  readonly keepScatter?: readonly SiteScatterGroup[];
  /** Changes to the light: `{ exposureOffset: 0 }`. */
  readonly light?: Partial<ViewAtmosphere>;
  /** Another number, another wood and other worn patches. */
  readonly seed?: number;
}

/** Late on a clear winter afternoon, with haze over the snow. The sun is set, not worked out from the clock, so every site gets the same light wherever it is. */
export const WINTER_LIGHT: ViewAtmosphere = {
  lightingPreset: "afternoon", useSolarTime: false,
  exposureOffset: 0.15, fog: { visibilityMm: 270_000, color: "#d2d6da", sky: true },
};

/** How far the snow runs from the slab, and how close the pines come. */
// Cover the outer stands and their scatter while keeping the Showcase snow part under 300 m across.
const SNOW_MM = 130_000;
const WOOD_FROM_MM = 34_000;
const WOOD_TO_MM = 120_000;
const PINES = 420;
/** The snow lies this far under the top of the slab. */
const SNOW_DOWN_MM = 70;

/** The same numbers every time for the same seed. */
function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Dice = () => number;
const between = (roll: Dice, lo: number, hi: number) => lo + (hi - lo) * roll();

/** A ragged round shape: its reach in each of `reach.length` directions, times `size`. */
function blob(x: number, y: number, reach: readonly number[], size: number, wide: number, turn: number, look: { readonly fill: string; readonly opacity: number }): PaintMark {
  const points = reach.flatMap((r, i) => {
    const a = (i / reach.length) * Math.PI * 2, u = Math.cos(a) * r * size * wide, v = (Math.sin(a) * r * size) / wide;
    return [Math.round(x + u * Math.cos(turn) - v * Math.sin(turn)), Math.round(y + u * Math.sin(turn) + v * Math.cos(turn))];
  });
  return { kind: "path", points, closed: true, smooth: true, ...look };
}
const ragged = (roll: Dice, points: number, rough: number) => Array.from({ length: points }, () => 1 - rough + roll() * rough * 2);

interface Patch {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly wide: number;
  readonly turn: number;
  readonly reach: readonly number[];
}
function patches(roll: Dice, count: number, width: number, height: number, small: number, large: number, rough: number): Patch[] {
  return Array.from({ length: count }, () => {
    const size = small * (large / small) ** (roll() ** 1.7);
    return { x: roll() * width, y: roll() * height, size, wide: between(roll, 1, 1.7), turn: roll() * Math.PI, reach: ragged(roll, size > small * 2 ? 18 : 11, rough) };
  });
}

/** Marks for one patch on a sheet that repeats: again on the far side wherever it hangs over an edge. */
function tiled(p: Patch, side: number, draw: (x: number, y: number) => PaintMark[]): PaintMark[] {
  const over = p.size * 2.2;
  const at = (v: number) => [v, ...(v < over ? [v + side] : []), ...(v > side - over ? [v - side] : [])];
  return at(p.x).flatMap((x) => at(p.y).flatMap((y) => draw(x, y)));
}

/** Snow with the ground showing through where it has blown thin or been walked on. One sheet is 40 m of it. */
function snow(seed: number): PartMaterial {
  const S = 2048, half = S / 2;
  const roll = dice(seed);
  const drifts = patches(roll, 34, S, S, 120, 330, 0.3);
  const bare = patches(roll, 46, S, S, 26, 210, 0.42);
  const color: PaintMark[] = [], relief: PaintMark[] = [], rough: PaintMark[] = [];
  drifts.forEach((p, i) => color.push(...tiled(p, S, (x, y) => [blob(x, y, p.reach, p.size, p.wide, p.turn, { fill: i % 2 ? "#ffffff" : "#b7c6da", opacity: 0.25 })])));
  for (const p of bare) {
    // Thin coats, each with a rim of its own, so the snow gives out bit by bit and shows no edge.
    const coats = Array.from({ length: 7 }, (_, i) => ({ size: p.size * (1.35 - i * 0.14), reach: ragged(roll, p.size > 60 ? 20 : 12, 0.42), fill: i < 3 ? "#a9a9a3" : "#7f7665" }));
    // Tufts and clods standing through the snow about its rim.
    const tufts = Array.from({ length: Math.round(7 + p.size / 11) }, () => {
      const a = roll() * Math.PI * 2, r = p.size * between(roll, 0.55, 1.6), u = Math.cos(a) * r * p.wide, v = (Math.sin(a) * r) / p.wide;
      return { x: u * Math.cos(p.turn) - v * Math.sin(p.turn), y: u * Math.sin(p.turn) + v * Math.cos(p.turn), size: between(roll, 0.03, 0.13) * p.size + 3, wide: between(roll, 1, 1.9), turn: roll() * Math.PI, reach: ragged(roll, 6, 0.45) };
    });
    color.push(...tiled(p, S, (x, y) => [
      ...coats.map((c) => blob(x, y, c.reach, c.size, p.wide, p.turn, { fill: c.fill, opacity: 0.17 })),
      ...tufts.map((t) => blob(x + t.x, y + t.y, t.reach, t.size, t.wide, t.turn, { fill: "#8a8272", opacity: 0.42 })),
    ]));
    rough.push(...tiled(p, S, (x, y) => [blob(x / 2, y / 2, p.reach, p.size / 2, p.wide, p.turn, { fill: "#b0b0b0", opacity: 0.5 })]));
  }
  // Grain: crust on the snow, stones and grass where it is bare.
  color.push({ kind: "speckle", x: 0, y: 0, width: S, height: S, count: 9000, seed, minSize: 1, maxSize: 4, colors: ["#ffffff", "#cdd6e0", "#b9c4d0"], opacity: 0.5 });
  for (const p of bare) if (p.size > 30) color.push({ kind: "speckle", x: p.x - p.size * 0.8, y: p.y - p.size * 0.8, width: p.size * 1.6, height: p.size * 1.6, count: Math.round(p.size * 4), seed: Math.round(p.x), minSize: 1, maxSize: 4, colors: ["#e6ebf0", "#d5dbe0", "#6b614e"], opacity: 0.55 });
  relief.push({ kind: "speckle", x: 0, y: 0, width: half, height: half, count: 9000, seed: seed + 1, minSize: 1, maxSize: 4, colors: ["#a0a0a0", "#666666"], opacity: 0.35 });
  return {
    id: "part.snow", name: "Snow, worn thin in places", color: "#e0ecfa", roughness: 0.92,
    textures: { tileWidthMm: 40_000, tileHeightMm: 40_000, fit: "repeat", paint: { color: { width: S, height: S, marks: color }, relief: { width: half, height: half, marks: relief }, roughness: { width: half, height: half, marks: rough } } },
  };
}

/** The top of a slab after snow and thaw, painted at its own size: darker where it is damp, still water in the low spots, joints, and snow blown in at the edges. */
function wetSlab(yard: WinterSiteBounds, seed: number): Omit<ProjectMaterialEntry, "id" | "type"> {
  // Laid once on a top face, a sheet's right is model +y and its top is model −x.
  const across = yard.maxY - yard.minY, down = yard.maxX - yard.minX, long = Math.max(across, down);
  const px = 2048 / long, W = Math.max(8, Math.round(across * px)), H = Math.max(8, Math.round(down * px)), m = 1000 * px;
  const roll = dice(seed + 7);
  const tones = patches(roll, 60, W, H, 1.2 * m, 5 * m, 0.35);
  const damp = patches(roll, 16, W, H, 1.5 * m, 4.2 * m, 0.4);
  // Each pool lies in a damp patch.
  const pools = damp.slice(0, 7).map((d) => ({ ...d, size: d.size * between(roll, 0.55, 0.85), wide: d.wide * 1.2, reach: ragged(roll, 16, 0.4) }));
  const color: PaintMark[] = [], rough: PaintMark[] = [];
  const draw = (list: PaintMark[], p: Patch, size: number, fill: string, opacity: number) => list.push(blob(p.x, p.y, p.reach, p.size * size, p.wide, p.turn, { fill, opacity }));
  tones.forEach((p, i) => [1.2, 1.08, 0.96, 0.84].forEach((size) => draw(color, p, size, i % 3 ? "#6d747c" : "#a3aab1", 0.05)));
  // Many thin coats, so damp fades out and shows no edge.
  for (const p of damp) for (let coat = 0; coat < 9; coat++) {
    draw(color, p, 1.35 - coat * 0.06, "#4f555c", 0.085);
    draw(rough, p, 1.35 - coat * 0.06, "#7a7a7a", 0.12);
  }
  color.push({ kind: "speckle", x: 0, y: 0, width: W, height: H, count: 14_000, seed, minSize: 1, maxSize: 3, colors: ["#676d74", "#9ba2a9", "#b2b8be"], opacity: 0.35 });
  // Sawn joints, square panels about 5 m a side.
  const joints: PaintMark[] = [];
  const joint = (points: number[]) => joints.push({ kind: "path", points, stroke: "#4c4b49", strokeWidth: 1.6, opacity: 0.8 });
  const columns = Math.max(1, Math.round(across / 5000)), rows = Math.max(1, Math.round(down / 5000));
  for (let i = 1; i < columns; i++) joint([Math.round((W * i) / columns), 0, Math.round((W * i) / columns), H]);
  for (let i = 1; i < rows; i++) joint([0, Math.round((H * i) / rows), W, Math.round((H * i) / rows)]);
  color.push(...joints);
  for (const p of pools) {
    // Wet all round, then a skin of water, then deep enough to lie still.
    for (let coat = 0; coat < 8; coat++) {
      draw(color, p, 1.3 - coat * 0.04, "#3f4246", 0.16);
      draw(rough, p, 1.2 - coat * 0.025, "#101010", 0.3);
    }
    draw(color, p, 0.98, "#2f3134", 0.55);
    draw(rough, p, 0.98, "#080808", 1);
  }
  // Snow blown in over the edges.
  for (let i = 0; i < 90; i++) {
    const side = i % 4, along = roll(), deep = between(roll, 0.25, 0.9) * m;
    const x = side === 0 ? 0 : side === 1 ? W : along * W, y = side === 2 ? 0 : side === 3 ? H : along * H;
    const reach = ragged(roll, 13, 0.45), wide = between(roll, 1.3, 2.2), turn = side < 2 ? Math.PI / 2 : 0;
    color.push(blob(x, y, reach, deep * 1.15, wide, turn, { fill: "#cfd5db", opacity: 0.4 }), blob(x, y, reach, deep, wide, turn, { fill: "#e6ebf1", opacity: 0.9 }));
    rough.push(blob(x, y, reach, deep, wide, turn, { fill: "#ebebeb", opacity: 1 }));
  }
  const painting = (marks: PaintMark[]): Painting => ({ width: W, height: H, marks });
  return { name: "Concrete, wet after a thaw", color: "#919ba6", roughness: 0.78, textures: { fit: "once", faces: ["top"], paint: { color: painting(color), roughness: painting(rough) } } };
}

type Block = readonly [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, material: string];
function part(typeName: string, materials: readonly PartMaterial[], shape: Pick<PartTypeDefinition, "geometry" | "symbol">): PartTypeDefinition {
  return partDefinition("Winter site", { typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "winter-site-1" }, materials: [...materials], ...shape });
}
/** A part made of square blocks. Each is an outline pushed up, because a painting that repeats keeps its real size on one. */
export function winterBlocks(typeName: string, list: readonly Block[], materials: readonly PartMaterial[]): PartTypeDefinition {
  return part(typeName, materials, {
    geometry: list.map(([x0, y0, z0, x1, y1, z1, material]) => ({ kind: "extrusion", profile: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z: z0, height: z1 - z0, material })),
    symbol: list.map(([x0, y0, , x1, y1]) => ({ kind: "rect", center: [(x0 + x1) / 2, (y0 + y1) / 2], size: [x1 - x0, y1 - y0] })),
  });
}

/** Snow all round the slab, up to its edge, measured from the middle of it. One outline, so the pattern has no seams: round the outside, in through a 1 mm gap, and back round the slab. */
function snowGround(yard: WinterSiteBounds, seed: number): PartTypeDefinition {
  const x = (yard.maxX - yard.minX) / 2, y = (yard.maxY - yard.minY) / 2, X = x + SNOW_MM, Y = y + SNOW_MM;
  return part("Snow on the ground", [snow(seed)], {
    geometry: [{ kind: "extrusion", profile: [[-X, 0], [-X, -Y], [X, -Y], [X, Y], [-X, Y], [-X, 1], [-x, 1], [-x, y], [x, y], [x, -y], [-x, -y], [-x, 0]], z: -SNOW_DOWN_MM - 400, height: 400, material: "part.snow" }],
    symbol: [{ kind: "rect", center: [0, 0], size: [X * 2, Y * 2] }],
  });
}

/** Primer red steel, brushed on unevenly: give it to a part's `materials` and name `part.red_oxide` on its bodies. */
export const RED_OXIDE_STEEL: PartMaterial = (() => {
  const roll = dice(41), S = 512;
  const marks = (dark: string, light: string, opacity: number) => patches(roll, 26, S, S, 30, 120, 0.4).flatMap((p, i) => tiled(p, S, (x, y) => [blob(x, y, p.reach, p.size, p.wide, p.turn, { fill: i % 2 ? dark : light, opacity })]));
  return {
    id: "part.red_oxide", name: "Red oxide primer", color: "#7a3024", roughness: 0.55, metalness: 0.1,
    textures: { tileWidthMm: 2400, tileHeightMm: 2400, fit: "repeat", paint: { color: { width: S, height: S, marks: marks("#5f241b", "#8f4030", 0.22) }, roughness: { width: S, height: S, marks: marks("#6a6a6a", "#b4b4b4", 0.3) } } },
  };
})();

const plain = (word: string, name: string, color: string, roughness: number, metalness = 0): PartMaterial => ({ id: `part.${word}`, name, color, roughness, metalness });

/** A white site office with blue trim and snow on its roof. Its door is on the −y side. */
export function winterSiteOffice(): PartTypeDefinition {
  const siding: PartMaterial = {
    id: "part.siding", name: "White metal siding", color: "#e9ebec", roughness: 0.5,
    textures: { tileWidthMm: 900, tileHeightMm: 900, fit: "repeat", paint: {
      color: { width: 256, height: 256, marks: [{ kind: "repeat", dx: 64, dy: 0, columns: 4, rows: 1, marks: [{ kind: "rect", x: 0, y: 0, width: 5, height: 256, fill: "#b8bfc5" }] }, { kind: "rect", x: 0, y: 200, width: 256, height: 56, fill: "#cfd0cc", opacity: 0.25 }] },
    } },
  };
  return winterBlocks("Site office", [
    [-3030, -1220, 150, 3030, 1220, 2740, "part.siding"], [-3060, -1250, 2740, 3060, 1250, 2830, "part.trim"], [-3000, -1190, 2830, 3000, 1190, 2920, "part.snow_cap"], [-3042, -1232, 150, 3042, 1232, 430, "part.trim"],
    [-2900, -1100, 0, -2600, 1100, 150, "part.dark"], [2600, -1100, 0, 2900, 1100, 150, "part.dark"],
    [-1560, -1250, 1190, 160, -1220, 2210, "part.frame"], [-1500, -1256, 1250, 100, -1250, 2150, "part.window"], [1430, -1250, 430, 2470, -1220, 2520, "part.frame"], [1500, -1262, 430, 2400, -1250, 2450, "part.trim"],
    [1400, -2150, 0, 2500, -1250, 200, "part.steps"], [1400, -1700, 200, 2500, -1250, 400, "part.steps"],
  ], [siding, plain("trim", "Blue trim", "#2d5f93", 0.45), plain("frame", "White frame", "#f1f3f4", 0.5), plain("window", "Window", "#1d252c", 0.08, 0.3), plain("steps", "Galvanized steps", "#9aa2aa", 0.45, 0.6), plain("dark", "Skids", "#2f343a", 0.7), plain("snow_cap", "Snow", "#eef2f6", 0.9)]);
}

/** Pines in loose stands all round, thinning toward the slab. They are scenery, so they go in the site's visual context. */
export function winterPines(id: string, yard: WinterSiteBounds, levelZ = 0, seed = 1): SiteScatterGroup {
  const roll = dice(seed + 3), cx = (yard.minX + yard.maxX) / 2, cy = (yard.minY + yard.maxY) / 2, hx = (yard.maxX - yard.minX) / 2, hy = (yard.maxY - yard.minY) / 2;
  const instances: SiteScatterInstance[] = [];
  while (instances.length < PINES) {
    // A stand of a few trees, off the slab by a set distance along the ray it is on.
    const a = roll() * Math.PI * 2, out = between(roll, WOOD_FROM_MM, WOOD_TO_MM), c = Math.cos(a), s = Math.sin(a);
    const edge = Math.min(hx / Math.max(1e-6, Math.abs(c)), hy / Math.max(1e-6, Math.abs(s)));
    for (let n = 1 + Math.floor(roll() * 5); n > 0 && instances.length < PINES; n--) {
      const r = edge + out + between(roll, -6000, 6000), t = a + between(roll, -7000, 7000) / r;
      instances.push({ x: Math.round(cx + Math.cos(t) * r), y: Math.round(cy + Math.sin(t) * r), z: Math.round(levelZ - SNOW_DOWN_MM - 60), rotationDeg: Math.round(roll() * 360), scale: Number(between(roll, 0.62, 1.35).toFixed(2)) });
    }
  }
  return { id: `${id}-pines`, assetId: CURATED_VISUAL_ASSET_ID.snowyPine, label: "Pines", instances };
}

/** The commands that dress a site for winter. Run them in order, after the views they light and the group they join exist. */
export function winterSite(model: ModelState, options: WinterSiteOptions): Command[] {
  const { id, levelId, yard, office, groupId, seed = 1 } = options;
  const slabId = options.slabId ?? `${id}-slab`, materialId = `project.${id.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_wet_slab`;
  const middle = { x: (yard.minX + yard.maxX) / 2, y: (yard.minY + yard.maxY) / 2 };
  const level = model.elements[levelId];
  if (level?.kind !== "level") throw new Error(`Winter site needs an existing level: ${levelId}`);
  const levelZ = level.elevationMm;
  const scatter = options.keepScatter ?? siteOf(model).visualContext?.scatterGroups ?? [];
  const snowGroup = groupId ?? `${id}-ground`;
  const made = [...(options.slabId ? [] : [slabId]), ...(office ? [`${id}-office`] : [])];
  return [
    commandSchema.parse({ type: "save_catalog_entry", entry: { type: PROJECT_MATERIAL_ENTRY_TYPE, id: materialId, ...wetSlab(yard, seed) } }),
    ...(options.slabId ? [] : [{ type: "create_element", elementId: slabId, levelId, kind: "slab", placement: { kind: "area", outline: [{ x: yard.minX, y: yard.minY }, { x: yard.maxX, y: yard.minY }, { x: yard.maxX, y: yard.maxY }, { x: yard.minX, y: yard.maxY }] }, size: { thicknessMm: 200 } } satisfies Command]),
    { type: "set_element_values", elementIds: [slabId], values: { "material.id": materialId, "material.planar_reflection": true, "material.planar_reflection_opacity": 0.95 } },
    { type: "place_part", partId: `${id}-snow`, typeId: `${id}-snow-type`, levelId, position: middle, mark: "SNOW", partType: snowGround(yard, seed) },
    ...(office ? [{ type: "place_part", partId: `${id}-office`, typeId: `${id}-office-type`, levelId, position: { x: office.x, y: office.y }, rotationDeg: office.rotationDeg ?? 0, mark: "OFFICE", partType: winterSiteOffice() } satisfies Command] : []),
    ...(groupId ? [] : [{ type: "create_group", groupId: snowGroup, name: `Snow on the ground (${id})`, defaultVisibility: "hide" } satisfies Command]),
    { type: "assign_elements_to_group", groupId: snowGroup, ids: [`${id}-snow`, ...(groupId ? made : [])] },
    { type: "set_site_visual_context", scatterGroups: [...scatter, winterPines(id, yard, levelZ, seed)].map((g) => ({ ...g, instances: g.instances.map((i) => ({ ...i })) })) },
    ...(options.viewIds ?? []).flatMap((viewId): Command[] => {
      const view = model.elements[viewId];
      const box = view?.kind === "view" && !view.deleted ? viewCropBox3d(model, view) : null;
      if (!box || view?.kind !== "view") throw new Error(`Winter site needs an existing 3D view: ${viewId}`);
      // Keep the old corners and orientation even when the building reaches past the site.
      const margin = SNOW_MM + 1000;
      const bounds = aabbOf([
        ...boxCorners(box),
        { x: yard.minX - margin, y: yard.minY - margin, z: levelZ - 5000 },
        { x: yard.maxX + margin, y: yard.maxY + margin, z: levelZ + 85_000 },
      ]);
      return [
        { type: "set_view_properties", viewId, props: { visualStyle: "realistic", detailLevel: "fine", ...(groupId ? {} : { groupDisplay: { ...view.props?.groupDisplay, [snowGroup]: "show" } }), atmosphere: { ...WINTER_LIGHT, ...options.light } } },
        { type: "set_3d_crop_box", viewId, box: boxAroundAabb(bounds, box.rotationDeg) },
      ];
    }),
  ];
}
