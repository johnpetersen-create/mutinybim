// SPDX-License-Identifier: Apache-2.0
import { elementCount, partGeometryEpoch, type BimElement, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import type { Aabb } from "./geometry/convex";
import type { Steps } from "./turns";

/**
 * Part boxes a host keeps between checks of one model or branch.
 *
 * Each call on a model reads it afresh, so nothing kept by record identity is found again, and working out every part's
 * box is most of what an index costs. A box is read from the part, its type and its level, so it is used again only when
 * the whole text of all three is what it was, under the same add-ons, solid engine and shape files. The revision is never
 * trusted: a branch can be reset, and two readers of one revision can be given different records.
 *
 * Only digests and boxes are kept, never a record, so no reader's copy of a model stays behind here.
 */

type Elements = ModelState["elements"];

interface KeptBox {
  readonly part: string;
  readonly type: string;
  readonly level: string;
  /** `partShapeSources` of a modeled type, else undefined. */
  readonly source: string | undefined;
  readonly box: Aabb;
}

/** The boxes of one model or branch. */
export class ModelShapes {
  private readonly boxes = new Map<string, KeptBox>();
  private packs: unknown = null;
  private geometry: string | null = null;
  /** Work done so far, for tests and measurements. */
  readonly work = { kept: 0, reused: 0 };

  constructor(
    private readonly digestOf: (record: BimElement) => string,
    private readonly resized: (model: ModelShapes, delta: number) => void,
  ) {}

  get size(): number {
    return this.boxes.size;
  }

  /** Boxes read under other add-ons, or before the solid engine or a shape file arrived, say nothing now. */
  private underNow(): void {
    const packs = activePackSet();
    const geometry = partGeometryEpoch();
    if (packs === this.packs && geometry === this.geometry) return;
    const removed = this.boxes.size;
    this.boxes.clear();
    if (removed) this.resized(this, -removed);
    this.packs = packs;
    this.geometry = geometry;
  }

  /** The box this very part had, or undefined when anything it is read from differs. */
  boxOf(elements: Elements, el: PartInstance, source: string | undefined): Aabb | undefined {
    this.underNow();
    const held = this.boxes.get(el.id);
    const type = elements[el.typeId];
    const level = elements[el.levelId];
    if (!held || !type || !level || held.source !== source || held.part !== this.digestOf(el) ||
        held.type !== this.digestOf(type) || held.level !== this.digestOf(level)) return undefined;
    this.work.reused += 1;
    return held.box;
  }

  keep(elements: Elements, el: PartInstance, source: string | undefined, box: Aabb): void {
    this.underNow();
    const type = elements[el.typeId];
    const level = elements[el.levelId];
    if (!type || !level) return;
    this.work.kept += 1;
    const before = this.boxes.size;
    this.boxes.set(el.id, { part: this.digestOf(el), type: this.digestOf(type), level: this.digestOf(level), source, box });
    if (this.boxes.size !== before) this.resized(this, 1);
  }

  /** Forget parts the model no longer has, once they could outnumber what it does have. */
  trim(elements: Elements): void {
    const before = this.boxes.size;
    if (before <= elementCount(elements)) return;
    for (const id of this.boxes.keys()) if (!elements[id]) this.boxes.delete(id);
    if (this.boxes.size !== before) this.resized(this, this.boxes.size - before);
  }
}

/** Every model's kept boxes in one host process: the models checked last, up to `maxParts` boxes and `maxModels` models in all. */
export class KeptShapes {
  /** Records never change once made, so each is read once however many indexes one call builds. */
  private readonly digests = new WeakMap<BimElement, string>();
  private readonly models = new Map<string, ModelShapes>();
  private parts = 0;

  /** `digest`: a collision-resistant digest of a text. The host gives it, as this package also runs where there is none. */
  constructor(private readonly digest: (text: string) => string, private readonly maxParts = 100_000, private readonly maxModels = 64) {}

  /** The boxes of a model or branch, by its own id. Makes room by letting go of the models checked longest ago. */
  of(modelId: string): ModelShapes {
    const shapes = this.models.get(modelId) ?? new ModelShapes(
      (record) => this.digestOf(record),
      (model, delta) => {
        // A paused check can still hold an evicted model, even after its id is opened again.
        if (this.models.get(modelId) !== model) return;
        this.parts += delta;
        if (this.parts > this.maxParts) this.evict();
      },
    );
    this.models.delete(modelId);
    this.models.set(modelId, shapes);
    this.evict();
    return shapes;
  }

  /** Drop whole models in access order. One model can be larger than the budget on its own. */
  private evict(): void {
    if (this.models.size <= 1 || (this.parts <= this.maxParts && this.models.size <= this.maxModels)) return;
    for (const [id, { size }] of this.models) {
      this.models.delete(id);
      this.parts -= size;
      if (this.models.size === 1 || (this.parts <= this.maxParts && this.models.size <= this.maxModels)) break;
    }
  }

  private digestOf(record: BimElement): string {
    let digest = this.digests.get(record);
    if (digest === undefined) {
      digest = this.digest(JSON.stringify(record));
      this.digests.set(record, digest);
    }
    return digest;
  }
}

let inForce: ModelShapes | null = null;

/** The kept boxes an index may use while it is being read, or null. */
export function keptShapesInForce(): ModelShapes | null {
  return inForce;
}

/** Run `fn` with one model's kept boxes in force. Synchronous, as the add-on scope is. */
function withKeptShapes<R>(shapes: ModelShapes | null, fn: () => R): R {
  const previous = inForce;
  inForce = shapes;
  try {
    return fn();
  } finally {
    inForce = previous;
  }
}

/** The steps, each with one model's kept boxes in force. It pauses exactly where they do, and work in the pauses sees none of them. */
export function* keepingShapes<T>(shapes: ModelShapes | null, steps: Steps<T>): Steps<T> {
  try {
    for (;;) {
      const step = withKeptShapes(shapes, () => steps.next());
      if (step.done) return step.value;
      yield;
    }
  } finally {
    steps.return(undefined as T);
  }
}
