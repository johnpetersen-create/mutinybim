import * as THREE from "three";
import type { Solid } from "./native-geometry";
import { SeeThrough } from "./see-through";

/** One colour laid over a set of elements. `color`: a `#rrggbb` hex. */
export interface ElementTint {
  readonly color: string;
  readonly ids: Iterable<string>;
}

const HEX = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i;
/** See-through enough that the element's own surface, and what is behind it, still read. */
const FILL_OPACITY = 0.55;
/** Below the redline comparison (20, 21), above the model. */
const FIRST_ORDER = 14;
/** Keep edits local even when one status covers hundreds of thousands of elements. */
const IDS_PER_LAYER = 4096;

interface TintChunk {
  readonly color: THREE.Color;
  readonly ids: readonly string[];
}

interface Layer {
  readonly root: THREE.Group;
  readonly fill: THREE.MeshBasicMaterial;
  readonly line: THREE.LineBasicMaterial;
  readonly drawn: SeeThrough;
  solids: readonly Solid[];
}

/**
 * Colours laid over elements of the live model, one colour per set, as a
 * "colour by" view filter draws them (the installed-status filter, #2291).
 * The model's own materials are never touched: each set is drawn as see-through
 * meshes with outlines, drawn over the elements and never picked, so
 * clearing the filter puts back exactly what was there. Elements the view
 * hides stay hidden.
 */
export class ElementTints {
  private readonly layers: Layer[] = [];
  private tints: readonly TintChunk[] = [];

  constructor(
    private readonly parent: THREE.Object3D,
    /** Something was drawn after `set` or `redraw` returned. */
    private readonly changed: () => void,
  ) {}

  /** Lay colours over the elements. Return false if no elements are requested, including on clear. */
  set(tints: readonly ElementTint[] | null, solidsOf: (id: string) => readonly Solid[]): boolean {
    const next: TintChunk[] = [];
    for (const t of tints ?? []) {
      if (!HEX.test(t.color.trim())) throw new Error(`A tint colour must be #rrggbb, not "${t.color}".`);
      const color = new THREE.Color().setStyle(t.color.trim());
      const ids = [...new Set(t.ids)].sort();
      for (let start = 0; start < ids.length; start += IDS_PER_LAYER) {
        next.push({ color, ids: ids.slice(start, start + IDS_PER_LAYER) });
      }
    }
    this.tints = next;
    this.redraw(solidsOf);
    return this.tints.length > 0;
  }

  /** Draw again over the solids as they are now: after an edit, or when the view hides other elements. */
  redraw(solidsOf: (id: string) => readonly Solid[]): void {
    let changed = this.layers.length !== this.tints.length;
    this.releaseFrom(this.tints.length);
    for (const [i, tint] of this.tints.entries()) {
      const layer = this.layers[i] ?? this.layer(i);
      if (!layer.fill.color.equals(tint.color)) {
        layer.fill.color.copy(tint.color);
        layer.line.color.copy(tint.color);
        changed = true;
      }
      // setAuthored settles unchanged solids back to their previous objects.
      // Compare the ordered stream before allocating a replacement list. In
      // particular, leave an unchanged, still-building SeeThrough job alone.
      const last = layer.solids;
      let at = 0;
      let next: Solid[] | undefined;
      for (const id of tint.ids) {
        for (const solid of solidsOf(id)) {
          if (!next && solid !== last[at]) next = last.slice(0, at);
          next?.push(solid);
          at++;
        }
      }
      if (!next && at === last.length) continue;
      layer.solids = next ?? last.slice(0, at);
      layer.drawn.draw(layer.solids, i > 0 && tint.color === this.tints[i - 1]?.color);
      changed = true;
    }
    if (changed) this.changed();
  }

  /** Element ids now tinted, per colour (`#rrggbb`), once each layer is drawn. For tests and the status line. */
  async drawn(): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const out = new Map<string, Set<string>>();
    for (const [i, tint] of this.tints.entries()) {
      const layer = this.layers[i];
      if (!layer) continue;
      const key = `#${tint.color.getHexString()}`;
      const ids = out.get(key) ?? new Set<string>();
      for (const id of await layer.drawn.ids()) ids.add(id);
      out.set(key, ids);
    }
    return out;
  }

  dispose(): void {
    this.tints = [];
    this.releaseFrom(0);
  }

  private releaseFrom(first: number): void {
    if (first >= this.layers.length) return;
    for (const layer of this.layers.splice(first)) {
      layer.drawn.clear();
      layer.fill.dispose();
      layer.line.dispose();
      this.parent.remove(layer.root);
    }
  }

  private layer(i: number): Layer {
    const root = new THREE.Group();
    root.name = `element-tint-${i}`;
    this.parent.add(root);
    const fill = new THREE.MeshBasicMaterial({ transparent: true, opacity: FILL_OPACITY, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const line = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
    const layer: Layer = { root, fill, line, solids: [], drawn: new SeeThrough(root, line, fill, FIRST_ORDER + i / (i + 1), this.changed) };
    this.layers.push(layer);
    return layer;
  }
}
