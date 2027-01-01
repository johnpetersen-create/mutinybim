import type { ModelState } from "@permitzip/bim-kernel";
import { elementKindTable } from "@permitzip/bim-kernel";
import type { PackReadDef, PackReadScope, PackRefusal } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { diggsBoringLog, readDiggs, type DiggsHole, type DiggsRead } from "./diggs";
import { boringReadout, boringRecords, decodeBoring, type BoringReadout } from "./elements";
import { GEOTECH_KIND, GEOTECH_READ } from "./ids";
import type { BoringLog } from "./log";
import { collarSchema } from "./schema";
import { geotechShowcaseCommands } from "./showcase";

const refused = (words: string): PackRefusal => ({ refused: words });

const boringsInput = z.strictObject({ id: z.string().trim().min(1).optional() }).default({});
const showcaseInput = z.strictObject({
  levelId: z.string().trim().min(1),
  idPrefix: z.string().trim().min(1).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

const diggsInput = z.strictObject({
  diggs: z.string(),
  fileName: z.string().trim().min(1).max(200).optional(),
  /** What a person settles about a hole, by the borehole's id in the file. */
  holes: z.record(z.string(), z.strictObject({ collar: collarSchema.optional(), vertical: z.literal(true).optional(), system: z.string().min(1).optional() })).optional(),
});

/** What a cut-down copy of the model leaves out that the answer would need, in words; null when nothing. */
function missing(scope: PackReadScope | undefined): string | null {
  if (scope?.complete) return null;
  const holds = (kind: string) => scope?.holdsAll(kind) === true;
  const table = elementKindTable();
  const kinds = [GEOTECH_KIND.boring, "site", ...table.kinds.filter((kind) => table.row(kind)?.surfaceQuery)].filter((kind) => !holds(kind));
  return kinds.length > 0 ? `This read needs every ${kinds.join(", every ")} in the model, and was given only some. Add them to reads.kinds in the script.` : null;
}

export interface BoringsRead {
  readonly borings: readonly BoringReadout[];
  /** Stored borings that can't be read, and why. */
  readonly unreadable: readonly { readonly id: string; readonly reason: string }[];
}

export function readBorings(model: ModelState): BoringsRead {
  const borings: BoringReadout[] = [];
  const unreadable: { id: string; reason: string }[] = [];
  for (const el of boringRecords(model.elements)) {
    const read = decodeBoring(el);
    const readout = read.ok ? boringReadout(model.elements, el.id) : null;
    if (readout) borings.push(readout);
    else unreadable.push({ id: el.id, reason: read.ok ? "It can't be read." : read.reason });
  }
  return { borings: borings.sort((a, b) => a.name.localeCompare(b.name)), unreadable };
}

export interface DiggsBoring extends Pick<DiggsHole, "id" | "name" | "line" | "position"> {
  /** Null when something stops it, and `problems` says what. */
  readonly log: BoringLog | null;
  readonly problems: readonly string[];
}
export interface DiggsBorings extends Pick<DiggsRead, "notes" | "notRead"> { readonly borings: readonly DiggsBoring[] }

function diggsBorings(input: unknown): DiggsBorings | PackRefusal {
  const parsed = diggsInput.safeParse(input);
  if (!parsed.success) return refused(`${GEOTECH_READ.diggsBorings} takes { diggs, fileName?, holes? }. ${parsed.error.issues.map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}.`);
  const { diggs, fileName, holes = {} } = parsed.data;
  const file = readDiggs(diggs, fileName);
  if (!file.ok) return refused(file.refused);
  const strangers = Object.keys(holes).filter((id) => !file.holes.some((h) => h.id === id));
  if (strangers.length > 0) return refused(`The file has no borehole with the id ${strangers.slice(0, 5).map((id) => (id.length > 80 ? `${id.slice(0, 80)}…` : id)).join(", ")}${strangers.length > 5 ? ` and ${strangers.length - 5} more` : ""}.`);
  const notes = [...file.notes];
  const borings = file.holes.map((hole): DiggsBoring => {
    const { id, name, line, position } = hole;
    const made = diggsBoringLog(hole, Object.hasOwn(holes, id) ? holes[id] : undefined);
    notes.push(...made.notes);
    return { id, name, line, position, ...(made.ok ? { log: made.log, problems: [] } : { log: null, problems: made.problems }) };
  });
  return { borings, notes: notes.sort((a, b) => a.line - b.line), notRead: file.notRead };
}

export const GEOTECH_PACK_READS: readonly PackReadDef[] = [
  {
    id: GEOTECH_READ.borings,
    label: "Soil borings: layers, gaps, contacts and every water reading by depth and elevation, with cover under proposed grade",
    run(model, input, scope) {
      const parsed = boringsInput.safeParse(input ?? {});
      if (!parsed.success) return refused(`${GEOTECH_READ.borings} takes {} or { id }.`);
      const lacks = missing(scope);
      if (lacks) return refused(lacks);
      const all = readBorings(model);
      const { id } = parsed.data;
      if (id === undefined) return all;
      const borings = all.borings.filter((b) => b.id === id);
      const unreadable = all.unreadable.filter((b) => b.id === id);
      return borings.length + unreadable.length > 0 ? { borings, unreadable } : refused(`There is no boring ${id} in this model.`);
    },
  },
  {
    id: GEOTECH_READ.diggsBorings,
    label: "Boreholes in the text of a DIGGS file, each as a log to place or with what stops it, and what the file holds that wasn't read",
    run: (_model, input) => diggsBorings(input),
  },
  {
    id: GEOTECH_READ.showcaseCommands,
    label: "Geotechnical: the commands that add its two synthetic borings and a section through them to a level",
    run(model, input) {
      const parsed = showcaseInput.safeParse(input);
      if (!parsed.success) return refused(`${GEOTECH_READ.showcaseCommands} takes { levelId, idPrefix?, origin? }.`);
      const level = model.elements[parsed.data.levelId];
      if (level?.kind !== "level") return refused(`${parsed.data.levelId} isn't a level in what this read can see.`);
      return { commands: geotechShowcaseCommands(parsed.data) };
    },
  },
];
