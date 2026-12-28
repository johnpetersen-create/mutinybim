import { meshFileId, readSkinFile, skinPictureDigests, type PartTypeDefinition, type SkinFile, type SkinFileInfo } from "@permitzip/bim-kernel";
import { PEOPLE, type FigureHands, type FigureList, type OfferedFigure } from "@permitzip/bim-library";
import { PartBuilder } from "./kit-parts";
import { skinFileRead } from "./skin-file-read";
import { globMatch } from "./slice";

/**
 * Figures a host offers by name (`FigureList` in bim-library): people and
 * other characters a script places by id, without a file in the model first.
 * The host hands a script's run their part types, and its model server puts
 * the file beside the model when one is saved. A file is read only then.
 */

/** Where a host keeps the files. Null: it doesn't have that one. */
export interface FigureFiles {
  get(digest: string): Promise<Uint8Array | null>;
  /** Whether it has the file, without reading it. Left out: a list of who there is reads each file once. */
  has?(digest: string): Promise<boolean>;
}

/** An offered file a model needs. It is read when it is stored. */
export interface OfferedFile {
  readonly digest: string;
  readonly size: number;
  read(): Promise<Uint8Array>;
}

/** What a script's `reads.partTypes` asked for, or why it can't be had, in words for a person. */
export type OfferedPartTypes = { readonly partTypes: Readonly<Record<string, PartTypeDefinition>> } | { readonly refused: string };

/** How many files are asked about at once. */
const ASKED_TOGETHER = 8;

const sha384Of = async (bytes: Uint8Array) => `sha384:${Array.from(new Uint8Array(await crypto.subtle.digest("SHA-384", Uint8Array.from(bytes))), (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** A file of the list, checked against it: its size, its digest and all that is in it. The words say what is wrong with it. */
export async function readOfferedFile({ digest, bytes: size }: Pick<OfferedFigure, "digest" | "bytes">, bytes: Uint8Array): Promise<SkinFile | string> {
  if (bytes.length !== size) return `it is ${bytes.length} bytes, and the list says ${size}`;
  if (await sha384Of(bytes) !== digest) return "it isn't the file the list names";
  return readSkinFile(digest, bytes, await skinPictureDigests(bytes));
}

/** Who a host offers to people who walk: their names to choose from, and those for whoever chose nobody. */
export interface WalkFigures {
  readonly everyday: readonly string[];
  /** `hands`: what whoever walks as them sees of themselves, known before the figure is read. */
  readonly figures: readonly { readonly id: string; readonly name: string; readonly hands?: FigureHands }[];
}

export class OfferedFigures {
  /** Those anyone in a walk may wear. */
  private readonly walks = new Set<string>();
  private everyday: readonly string[] = [];
  private asked: Promise<WalkFigures> | null = null;
  /** The files found so far. */
  private readonly here = new Set<string>();
  private readonly byId = new Map<string, OfferedFigure>();
  private readonly byDigest = new Map<string, OfferedFigure>();
  /** Part types made so far. They hold no file. */
  private readonly made = new Map<string, PartTypeDefinition>();

  /** An id in two lists is the later one's, so an organization can put its own person in the place of one here. */
  constructor(lists: readonly FigureList[], private readonly files: FigureFiles) {
    for (const { figures, everyday } of lists) {
      for (const figure of figures) {
        this.byId.set(figure.id, figure);
        // Another list's figure in its place is that list's to offer.
        if (everyday) this.walks.add(figure.id);
        else this.walks.delete(figure.id);
      }
      this.everyday = everyday ?? this.everyday;
    }
    for (const figure of this.byId.values()) this.byDigest.set(figure.digest, figure);
  }

  get list(): readonly OfferedFigure[] {
    return [...this.byId.values()];
  }

  /**
   * The part types of the figures these patterns name, by id. `has`: those the
   * model has, which are left alone. One asked for by its own id whose file
   * isn't here is refused; one a pattern happens to match is left out.
   */
  async partTypes(patterns: readonly string[], has: (id: string) => boolean = () => false): Promise<OfferedPartTypes> {
    const partTypes: Record<string, PartTypeDefinition> = {};
    for (const figure of this.byId.values()) {
      if (has(figure.id) || !patterns.some((p) => globMatch(p, figure.id))) continue;
      const definition = this.made.get(figure.id) ?? await this.make(figure);
      if (typeof definition !== "string") partTypes[figure.id] = definition;
      else if (patterns.includes(figure.id)) return { refused: definition };
    }
    return { partTypes };
  }

  /** Whom people may walk as. One whose file isn't here is left out, so nobody chooses somebody who can't come. */
  forWalks(): Promise<WalkFigures> {
    // The first walk asks about each file once, however many people begin one together.
    return (this.asked ??= this.whoWalks().finally(() => { this.asked = null; }));
  }

  private async whoWalks(): Promise<WalkFigures> {
    const asked = [...new Set([...this.walks].flatMap((id) => this.byId.get(id)?.digest ?? []))].filter((digest) => !this.here.has(digest));
    // That it is there is enough for a list. Whoever is seen has theirs checked in full, on the server and in the browser.
    const there = async (digest: string) => (this.files.has ? this.files.has(digest) : await this.files.get(digest) !== null);
    for (let i = 0; i < asked.length; i += ASKED_TOGETHER) {
      await Promise.all(asked.slice(i, i + ASKED_TOGETHER).map(async (digest) => { if (await there(digest)) this.here.add(digest); }));
    }
    const figures = [...this.byId.values()].flatMap(({ id, name, digest, hands }) => (this.walks.has(id) && this.here.has(digest) ? [{ id, name, ...(hands ? { hands } : {}) }] : []));
    return { everyday: this.everyday.filter((id) => figures.some((figure) => figure.id === id)), figures };
  }

  /** The part type of one figure to walk as. `named`: the walk itself names it. Null for one that isn't offered to everyone who walks, or whose file isn't here. */
  async lookFor(id: string, named = false): Promise<PartTypeDefinition | null> {
    const figure = named || this.walks.has(id) ? this.byId.get(id) : undefined;
    const definition = figure && (this.made.get(id) ?? await this.make(figure));
    return definition && typeof definition !== "string" ? definition : null;
  }

  /** That figure's file, under the same rule. */
  async lookFile(id: string, named = false): Promise<{ readonly digest: string; readonly bytes: Uint8Array } | null> {
    const figure = named || this.walks.has(id) ? this.byId.get(id) : undefined;
    const file = figure && await this.file(figure.digest);
    return file ? { digest: figure.digest, bytes: file.bytes } : null;
  }

  /** The file under this digest and what it says of itself. Null for one that isn't offered, or isn't here. */
  async file(digest: string): Promise<{ readonly info: SkinFileInfo; readonly bytes: Uint8Array } | null> {
    const figure = this.byDigest.get(digest);
    const read = figure && await this.read(figure);
    return read && typeof read !== "string" ? { info: read.info, bytes: read.bytes } : null;
  }

  /**
   * For the model server that decides an edit (`Sequencer.setFileBringer`):
   * the offered ones among the files it needs, kept beside the model first.
   * One that is offered and can't be read refuses the edit.
   * `keep` gets them together, so it can keep all or none. It answers null
   * once they are kept, and otherwise why they can't be.
   */
  async bring(digests: readonly string[], keep: (files: readonly OfferedFile[]) => Promise<string | null>): Promise<ReadonlyMap<string, SkinFileInfo> | { readonly refused: string }> {
    const kept = new Map<string, SkinFileInfo>();
    const files: OfferedFile[] = [];
    // Only the last one read is held in memory: with one file, the usual case, it isn't read twice.
    let held: { readonly digest: string; readonly bytes: Uint8Array } | null = null;
    for (const digest of new Set(digests)) {
      const figure = this.byDigest.get(digest);
      if (!figure) continue;
      const file = await this.read(figure);
      // Somebody placed by name was found by their file, and it can go bad before the edit is saved.
      if (typeof file === "string") return { refused: file };
      kept.set(digest, file.info);
      held = { digest, bytes: file.bytes };
      files.push({ digest, size: file.bytes.length, read: async () => {
        if (held?.digest === digest) return held.bytes;
        const again = await this.file(digest);
        if (!again) throw new Error(`the offered file ${digest} is gone`);
        return again.bytes;
      } });
    }
    const refused = files.length > 0 ? await keep(files) : null;
    return refused === null ? kept : { refused };
  }

  private async read(figure: OfferedFigure): Promise<SkinFile | string> {
    const { id, name, digest } = figure;
    const bytes = await this.files.get(digest);
    if (!bytes) return `${name} (${id}) is offered here, but this server doesn't have the file yet. Whoever runs the server adds it once (docs/OFFERED-FIGURES.md). Nothing was changed.`;
    const read = await readOfferedFile(figure, bytes);
    if (typeof read !== "string") return read;
    console.error("[offered-figures] a stored file isn't the one the list names", { id, digest, why: read });
    return `${name} (${id}) can't be used: ${read}. Whoever runs the server can add the file again. Nothing was changed.`;
  }

  private async make(figure: OfferedFigure): Promise<PartTypeDefinition | string> {
    const read = await this.read(figure);
    if (typeof read === "string") return read;
    const { id, name, digest, motions, head, hands } = figure;
    try {
      const definition = new PartBuilder(name, { type: name, category: "generic" }).skinFigure(skinFileRead(meshFileId(digest), read.info), { motions, ...(head === undefined ? {} : { head }), ...(hands ? { hands } : {}) }).build();
      this.made.set(id, definition);
      return definition;
    } catch (err) {
      console.error("[offered-figures] a figure on the list can't be made into a part", { id, err });
      return `${name} (${id}) can't be used: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

/** The people here and those of a folder's own list (`figureFolder` in bim-library/node). `files` finds a file of either (`withPeople` there). Default: the folder's files alone, and none without a folder. */
export async function figuresFrom(folder: (FigureFiles & { list(): Promise<FigureList | null> }) | null, files: FigureFiles = folder ?? { get: async () => null }): Promise<OfferedFigures> {
  const own = await folder?.list();
  return new OfferedFigures(own ? [PEOPLE, own] : [PEOPLE], files);
}
