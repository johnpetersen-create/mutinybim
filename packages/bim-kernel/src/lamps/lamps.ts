import { ReadIndex, withElementReads } from "../elements/reads";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { answersHere, SENT_LAMPS } from "../play/answer-record";
import type { PhotometricDistribution } from "../rendering-photometrics";
import { changesBetween, recordsOfKinds } from "../store";
import { asElementId, type BimElement, type ModelState } from "../types";

/**
 * The lamps in a model (contract 1.38.0, `kernel.lamp_source` v1): where light
 * comes from in a 3D view, and how it shines.
 *
 * The kernel holds what a lamp is and nothing about the product it is part of.
 * An add-on reads its own records and says which lamps they are. A view, a walk
 * and a guest's walk all light the building from the same list.
 */

type Elements = ModelState["elements"];

/** One light source. Lengths are millimetres in kernel coordinates, and angles are degrees. */
export interface Lamp {
  /** Unique in the model: the element's id, or `<element id>:<which>` when it has several. */
  readonly id: string;
  /** The element it belongs to, so switching that element switches it. */
  readonly elementId?: string;
  /** Where the light leaves it, `[x, y, z]`. */
  readonly positionMm: readonly [number, number, number];
  /** Unit direction it aims in (`[0, 0, -1]` is straight down). */
  readonly direction: readonly [number, number, number];
  /** Peak intensity along the main beam, in candela. `0` for a sign, which glows and lights nothing. */
  readonly intensityCandela: number;
  /** Light it gives in all, in lumens. The brightest are drawn as spotlights first. */
  readonly lumens: number;
  /** Its tint as 24-bit RGB (`0xfff1dc` is a warm white). */
  readonly colorHex: number;
  /** The whole angle of its beam. */
  readonly beamAngleDeg: number;
  /** How soft the edge of the beam is, 0 to 1. */
  readonly penumbra: number;
  /** How far it reaches. */
  readonly rangeMm: number;
  /** The floor it lights, which places the light that bounces back up. */
  readonly floorElevationMm?: number;
  /** The glowing face, `[x, y]` along its element's own axes. */
  readonly apertureMm: readonly [number, number];
  readonly apertureShape?: "rect" | "round";
  /** Which way the glowing face lies: flat (default), or upright with a face on both sides, `apertureMm[1]` high. */
  readonly plane?: "horizontal" | "vertical_double_face";
  /** How deep an upright one is, so that its faces sit on the front and the back. */
  readonly signDepthMm?: number;
  /** Its element's rotation in plan. */
  readonly rotationDeg?: number;
  readonly mountKind?: "ceiling" | "wall" | "pendant" | "pole" | "bollard";
  /** `standard`: on in normal use. `emergency_only`: on only when the power is out. `sign`: always glows, and lights nothing. */
  readonly emitterRole?: "standard" | "emergency_only" | "sign";
  /** On in normal use. Default: unless it is `emergency_only`. */
  readonly activeInNormal?: boolean;
  /** Still on when the power is out. */
  readonly activeInBlackout?: boolean;
  /** How bright it then is, 0 to 1 of its usual light: at first, and after 90 minutes. */
  readonly blackoutScale?: number;
  readonly blackout90MinScale?: number;
  /** Relative intensity from straight down to level. */
  readonly candelaCurve?: readonly number[];
  /** The whole shape of its light, for one that doesn't shine the same all round. */
  readonly photometricDistribution?: PhotometricDistribution;
  /** That shape was read from a file kept in the project. Someone with a guest link gets a plain beam instead. */
  readonly shapeFromFile?: true;
}

/**
 * Reads the lamps a record is, one record at a time. What an answer looks up in
 * `elements` is noted, and it is asked for again only after one of those
 * records changes. Look up what a record names, and never go through the model.
 */
export interface LampSourceRow {
  /** `<pack>.<name>`; a first-party row keeps its bare id. */
  readonly id: string;
  readonly label: string;
  /** The kinds of record it asks about. */
  readonly kinds: readonly string[];
  /** The lamps this record is. None, or null: it gives no light. */
  read(record: BimElement, elements: Elements): readonly Lamp[] | null;
}

export const LAMP_SOURCE_POINT = defineExtensionPoint<LampSourceRow>({
  id: "kernel.lamp_source",
  version: 1,
  label: "Lamps",
  idOf: (row) => row.id,
});

/** Problems with lamp source rows (pack conformance), in words. */
export function lampSourceRowProblems(rows: readonly LampSourceRow[]): string[] {
  return rows.flatMap((row) => [
    ...(row.label.trim() ? [] : [`lamp source ${row.id} has no label`]),
    ...(row.kinds.length > 0 ? [] : [`lamp source ${row.id} names no kinds of record it reads`]),
    ...(typeof row.read === "function" ? [] : [`lamp source ${row.id}: read must be a function`]),
  ]);
}

/** Somebody else's copy of a building holds the answers its server worked out, so nothing here asks for them again. */
const sources = (elements: Elements): readonly LampSourceRow[] => (answersHere(elements) ? [SENT_LAMPS] : activePackSet().items(LAMP_SOURCE_POINT));

/** An answer that differs from the one before it. */
export interface LampAnswer {
  /** Which row's, about which record. */
  readonly answer: string;
  readonly lamps: readonly Lamp[];
}

/**
 * Every lamp in a model, kept across edits: a record is asked about again only
 * after something its answer read has changed.
 */
export class LampIndex {
  /** How many records were asked about since the last `change`. */
  asked = 0;
  private elements: Elements = {};
  private rows: ReadonlyMap<string, LampSourceRow> = new Map();
  private readonly reads = new ReadIndex();
  private readonly held = new Map<string, readonly Lamp[]>();
  private readonly waiting = new Map<string, readonly [row: LampSourceRow, id: string]>();
  private all: readonly Lamp[] | null = [];

  /** @param failed Told of a row that threw. That record then gives no light, and the rest do. */
  constructor(private readonly failed: (row: LampSourceRow, id: string, error: unknown) => void = () => undefined) {}

  /** The model as it is now. Call it with its add-ons in force. `next` does the work. */
  change(elements: Elements): void {
    const rows = sources(elements);
    const changes = changesBetween(this.elements, elements);
    const sameRows = rows.length === this.rows.size && rows.every((row) => this.rows.get(row.id) === row);
    this.elements = elements;
    this.asked = 0;
    if (!sameRows) {
      this.rows = new Map(rows.map((row) => [row.id, row]));
      for (const answer of this.held.keys()) this.again(answer);
      for (const row of rows) for (const { id } of recordsOfKinds(elements, row.kinds)) this.waiting.set(`${row.id}|${id}`, [row, id]);
      return;
    }
    if (changes.length === 0) return;
    for (const answer of this.reads.touchedBy(changes)) this.again(answer);
    for (const { id, was, is } of changes) {
      for (const row of rows) if ([was, is].some((record) => record && row.kinds.includes(record.kind))) this.waiting.set(`${row.id}|${id}`, [row, id]);
    }
  }

  /** How many records there are to ask about. */
  get left(): number {
    return this.waiting.size;
  }

  private again(answer: string): void {
    const cut = answer.indexOf("|");
    const row = this.rows.get(answer.slice(0, cut));
    if (row) this.waiting.set(answer, [row, answer.slice(cut + 1)]);
    else this.keep(answer, null);
  }

  /** Ask about one more record. Its answer if that is another one now, null if it isn't, and undefined when nothing is left to ask. */
  next(): LampAnswer | null | undefined {
    for (const [answer, [row, id]] of this.waiting) {
      this.waiting.delete(answer);
      this.asked++;
      const record = this.elements[asElementId(id)];
      const found = record && row.kinds.includes(record.kind) ? withElementReads(this.elements, (view) => this.ask(row, record, view)) : null;
      this.reads.put(answer, found?.reads ?? null);
      return this.keep(answer, found?.result ?? null) ? { answer, lamps: this.held.get(answer) ?? [] } : null;
    }
    return undefined;
  }

  private ask(row: LampSourceRow, record: BimElement, view: Elements): readonly Lamp[] | null {
    try {
      return row.read(record, view);
    } catch (error) {
      this.failed(row, record.id, error);
      return null;
    }
  }

  private keep(answer: string, lamps: readonly Lamp[] | null): boolean {
    const held = this.held.get(answer);
    if (!lamps?.length) {
      if (!this.held.delete(answer)) return false;
    } else if (held && JSON.stringify(held) === JSON.stringify(lamps)) return false;
    else this.held.set(answer, lamps);
    this.all = null;
    return true;
  }

  /** Every lamp in the model, in the order of their ids. The very same list for as long as none of them changes. */
  read(elements: Elements): readonly Lamp[] {
    this.change(elements);
    while (this.next() !== undefined);
    return (this.all ??= [...this.held.values()].flat().sort((a, b) => (a.id < b.id ? -1 : 1)));
  }
}

/** The lamps one row reads in a model, all at once: for an add-on's own tests, and for reading them without a view. */
export function lampReads(row: LampSourceRow, elements: Elements): readonly Lamp[] {
  return recordsOfKinds(elements, row.kinds).flatMap((record) => row.read(record, elements) ?? []);
}
