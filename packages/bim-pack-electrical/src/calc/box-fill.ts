// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { necCite, necTables, parseConductorSize, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation, type NecClause, type NecEdition } from "@permitzip/bim-calc";

/**
 * NEC 314.16(B): how much of a box's volume its wires, devices, clamps and
 * grounds need, against the volume it has.
 *
 * Nothing is assumed. A part of the inventory that isn't stated leaves the
 * box "unverified", because leaving clamps out is not the same as having
 * none. What is known can still put it over the limit: anything left out only
 * adds volume.
 */

type BoxFillSize = necTables.BoxFillSize;
const { BOX_FILL_SIZES, BOX_FILL_ALLOWANCE_IN3 } = necTables;

const boxFillSize = (text: string): BoxFillSize | null => BOX_FILL_SIZES.find((s) => s === text) ?? null;

/** Any real conductor size, so one too large for 314.16 can be named in the answer. */
const wire = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .transform((text, check): string => {
    const bare = text.replace(/^#/, "").replace(/\s*awg$/i, "").trim();
    const parsed = bare === "18" || bare === "16" ? bare : parseConductorSize(text);
    if (parsed) return parsed;
    check.addIssue({ code: "custom", message: `"${text}" isn't a conductor size. Box fill uses ${BOX_FILL_SIZES.join(", ")} AWG.` });
    return z.NEVER;
  })
  .describe('Conductor size: "14", "#12", "10 AWG". Box fill covers 18 to 6 AWG.');

const count = z.number().int().min(1).max(500);
const none = "Give 0 or an empty list for none. Left out, the box can't be shown to fit.";

export const boxFillInput = z
  .object({
    box: z.string().trim().min(1).max(120).optional().describe("Which box this is, such as a mark or a location."),
    box_volume_in3: z.number().positive().max(100_000).optional().describe("Volume of this one space in cubic inches, as marked on the box or listed for a standard box, with any marked rings or covers added and any barrier taken off."),
    volume_source: z.string().trim().min(1).max(200).optional().describe("Where that volume comes from, such as the marking on the box."),
    conductors: z
      .array(z.object({ size: wire, count, long_loop: z.boolean().default(false).describe("An unbroken loop or coil at least twice the free length 300.14 asks for: each counts twice.") }).strict())
      .max(100)
      .optional()
      .describe(`Insulated conductors that enter, end in or pass through the box, each counted once. Leave out grounds (list them in equipment_grounds) and pigtails that never leave the box. ${none}`),
    devices: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(120),
            largest_conductor: wire.optional().describe("The largest conductor connected to what this yoke or strap carries, not the largest in the box."),
            gangs: z.number().int().min(1).max(20).describe("Gangs needed to mount it: 1, or 2 for a device wider than a single 2 in device box."),
          })
          .strict(),
      )
      .max(50)
      .optional()
      .describe(`One entry for each yoke or strap. ${none}`),
    internal_clamps: z.number().int().min(0).max(100).optional().describe(`Cable clamps with their clamping part inside the box. One or many take a single allowance. ${none}`),
    luminaire_studs: z.number().int().min(0).max(20).optional().describe(`Luminaire (fixture) studs in the box. ${none}`),
    luminaire_hickeys: z.number().int().min(0).max(20).optional().describe(`Luminaire hickeys in the box. ${none}`),
    equipment_grounds: z
      .array(z.object({ size: wire, count }).strict())
      .max(100)
      .optional()
      .describe(`Equipment grounding conductors that enter the box, isolated grounds included. Under NEC 2020, add bonding jumpers that enter. ${none}`),
    terminal_blocks: z
      .array(z.object({ label: z.string().trim().min(1).max(120), largest_conductor: wire.optional().describe("The largest conductor that ends on this block.") }).strict())
      .max(50)
      .optional()
      .describe(`One entry for each terminal block assembly, not each pole. ${none}`),
  })
  .strict();

export type BoxFillInput = z.output<typeof boxFillInput>;

export type BoxFillPart = "conductors" | "clamps" | "support_fittings" | "devices" | "equipment_grounds" | "terminal_blocks";

export interface BoxFillContribution {
  readonly part: BoxFillPart;
  readonly label: string;
  readonly size: BoxFillSize;
  /** How many allowances of that size, quarters included. */
  readonly allowances: number;
  readonly eachIn3: number;
  readonly volumeIn3: number;
  readonly cite: Citation;
}

export interface BoxFillResult {
  readonly status: "within_limit" | "over_limit" | "unverified";
  readonly contributions: readonly BoxFillContribution[];
  /** Everything that could be counted. It is the full requirement only when nothing is missing or unsupported. */
  readonly countedIn3: number;
  /** Null while anything is missing or unsupported. */
  readonly requiredIn3: number | null;
  readonly availableIn3: number | null;
  /** Required over available, not rounded. Null when either is unknown. */
  readonly utilization: number | null;
  readonly missing: readonly string[];
  readonly unsupported: readonly string[];
  /** Parts holding something that couldn't be given a volume: their total isn't known, even where some of it was counted. */
  readonly unknownParts: readonly BoxFillPart[];
}

const PARTS: readonly { readonly part: BoxFillPart; readonly label: string; readonly clause: NecClause; readonly fields: readonly (keyof BoxFillInput)[] }[] = [
  { part: "conductors", label: "Conductors", clause: "box_fill_conductor", fields: ["conductors"] },
  { part: "clamps", label: "Internal clamps", clause: "box_fill_clamp", fields: ["internal_clamps"] },
  { part: "support_fittings", label: "Luminaire studs and hickeys", clause: "box_fill_support", fields: ["luminaire_studs", "luminaire_hickeys"] },
  { part: "devices", label: "Devices", clause: "box_fill_device", fields: ["devices"] },
  { part: "equipment_grounds", label: "Equipment grounds", clause: "box_fill_ground", fields: ["equipment_grounds"] },
  { part: "terminal_blocks", label: "Terminal blocks", clause: "box_fill_terminal_block", fields: ["terminal_blocks"] },
];

const larger = (a: BoxFillSize | null, b: BoxFillSize | null): BoxFillSize | null => (a === null ? b : b === null || BOX_FILL_ALLOWANCE_IN3[a] >= BOX_FILL_ALLOWANCE_IN3[b] ? a : b);

export function boxFill(nec: NecEdition, input: BoxFillInput): BoxFillResult {
  const allowance = nec.tables.BOX_FILL_ALLOWANCE_IN3;
  const missing: string[] = [];
  const unsupported: string[] = [];
  const contributions: BoxFillContribution[] = [];
  const unknown = new Set<BoxFillPart>();

  const sized = (raw: string, where: string): BoxFillSize | null => {
    const size = boxFillSize(raw);
    if (!size) unsupported.push(`${where} is ${raw}: 314.16 gives volumes for 18 to 6 AWG only. Check a box with larger conductors under ${nec.clauses.box_large_conductors}, which this doesn't do.`);
    return size;
  };
  const add = (part: BoxFillPart, clause: NecClause, label: string, size: BoxFillSize, allowances: number): void => {
    const eachIn3 = allowance[size];
    contributions.push({ part, label, size, allowances, eachIn3, volumeIn3: allowances * eachIn3, cite: necCite(nec, clause, label) });
  };

  if (input.box_volume_in3 === undefined) missing.push("box_volume_in3");
  for (const { fields } of PARTS) for (const field of fields) if (input[field] === undefined) missing.push(field);

  // Sizes first: clamps and support fittings use the largest conductor anywhere in the box.
  const conductors = (input.conductors ?? []).map((c) => ({ ...c, size: sized(c.size, `A conductor`) }));
  const grounds = (input.equipment_grounds ?? []).map((g) => ({ ...g, size: sized(g.size, `An equipment ground`) }));
  const connected = <T extends { readonly label: string; readonly largest_conductor?: string | undefined }>(rows: readonly T[] | undefined, field: string) =>
    (rows ?? []).map((row) => {
      if (row.largest_conductor === undefined) missing.push(`${field} "${row.label}" largest_conductor`);
      return { ...row, size: row.largest_conductor === undefined ? null : sized(row.largest_conductor, `The largest conductor on "${row.label}"`) };
    });
  const devices = connected(input.devices, "devices");
  const blocks = connected(input.terminal_blocks, "terminal_blocks");
  const wires = [...conductors, ...grounds, ...devices, ...blocks];
  const sizesKnown = input.conductors && input.equipment_grounds && input.devices && input.terminal_blocks && wires.every((row) => row.size);
  const largest = wires.reduce<BoxFillSize | null>((max, row) => larger(max, row.size), null);

  for (const c of conductors) {
    if (c.size) add("conductors", "box_fill_conductor", `${c.count} x ${c.size} AWG${c.long_loop ? " long loop, counted twice" : ""}`, c.size, c.count * (c.long_loop ? 2 : 1));
  }
  const byLargest = (part: BoxFillPart, clause: NecClause, label: string): void => {
    if (largest) {
      // The known wires still give a lower bound when another size is missing.
      if (!sizesKnown) unknown.add(part);
      add(part, clause, `${label}, by the largest${sizesKnown ? "" : " known"} conductor in the box (${largest} AWG)`, largest, 1);
    } else {
      missing.push(`a conductor to size the ${label} by`);
      unknown.add(part);
    }
  };
  if (input.internal_clamps) byLargest("clamps", "box_fill_clamp", "internal clamps");
  if (input.luminaire_studs) byLargest("support_fittings", "box_fill_support", "luminaire studs");
  if (input.luminaire_hickeys) byLargest("support_fittings", "box_fill_support", "luminaire hickeys");
  for (const d of devices) {
    if (d.size) add("devices", "box_fill_device", `${d.label}, ${d.gangs} gang${d.gangs === 1 ? "" : "s"}, by its own ${d.size} AWG`, d.size, 2 * d.gangs);
  }
  const groundSize = grounds.reduce<BoxFillSize | null>((max, g) => larger(max, g.size), null);
  if (groundSize) {
    const n = grounds.reduce((sum, g) => sum + g.count, 0);
    const extra = Math.max(0, n - nec.tables.BOX_FILL_GROUNDS_IN_ONE);
    add("equipment_grounds", "box_fill_ground", `${n} ground${n === 1 ? "" : "s"}, by the largest (${groundSize} AWG)`, groundSize, 1 + extra * nec.tables.BOX_FILL_EXTRA_GROUND);
  }
  if (nec.edition === "2020") {
    if (blocks.length) unsupported.push("NEC 2020 has no volume rule for terminal blocks. The 2023 edition added one. Ask the authority having jurisdiction how to count them.");
  } else {
    for (const b of blocks) if (b.size) add("terminal_blocks", "box_fill_terminal_block", `${b.label}, by its largest conductor (${b.size} AWG)`, b.size, 1);
  }
  if (input.conductors?.length === 0 && input.equipment_grounds?.length === 0) missing.push("at least one conductor");
  // A row with no size, or a size 314.16 doesn't cover, leaves its part's volume unknown, not zero.
  if (conductors.some((c) => !c.size)) unknown.add("conductors");
  if (grounds.some((g) => !g.size)) unknown.add("equipment_grounds");
  if (devices.some((d) => !d.size)) unknown.add("devices");
  if (blocks.length && (nec.edition === "2020" || blocks.some((b) => !b.size))) unknown.add("terminal_blocks");

  const countedIn3 = contributions.reduce((sum, c) => sum + c.volumeIn3, 0);
  const availableIn3 = input.box_volume_in3 ?? null;
  const requiredIn3 = missing.some((m) => m !== "box_volume_in3") || unsupported.length ? null : countedIn3;
  // Never on rounded numbers. A billionth covers a volume converted from metric.
  const over = availableIn3 !== null && countedIn3 > availableIn3 * (1 + 1e-9);
  return {
    status: over ? "over_limit" : requiredIn3 === null || availableIn3 === null ? "unverified" : "within_limit",
    contributions,
    countedIn3,
    requiredIn3,
    availableIn3,
    utilization: requiredIn3 === null || availableIn3 === null ? null : requiredIn3 / availableIn3,
    missing,
    unsupported,
    unknownParts: PARTS.map((p) => p.part).filter((p) => unknown.has(p)),
  };
}

const RESULT_WORDS: Readonly<Record<BoxFillResult["status"], string>> = { within_limit: "Within the limit", over_limit: "Over the limit", unverified: "Not verified" };

export function boxFillOutput(nec: NecEdition, input: BoxFillInput): CalcOutput<BoxFillResult> {
  const r = boxFill(nec, input);
  const table = necCite(nec, "box_fill_table");
  const rule = necCite(nec, "box_fill");
  const in3 = (v: number) => `${round(v, 4)} in³`;
  const complete = r.requiredIn3 !== null;
  const values: CalcValue[] = PARTS.map(({ part, label, clause, fields }) => {
    const rows = r.contributions.filter((c) => c.part === part);
    const stated = fields.every((f) => input[f] !== undefined);
    return { key: `${part}_in3`, label, value: !stated || r.unknownParts.includes(part) ? null : round(rows.reduce((sum, c) => sum + c.volumeIn3, 0), 4), unit: "in3" as const, cite: [necCite(nec, clause), table] };
  });
  values.push(
    { key: "required_in3", label: "Volume required", value: r.requiredIn3 === null ? null : round(r.requiredIn3, 4), unit: "in3", cite: [rule, table] },
    { key: "available_in3", label: "Volume available", value: r.availableIn3 === null ? null : round(r.availableIn3, 4), unit: "in3", cite: [necCite(nec, "box_volume", input.volume_source ?? "as given, source not stated")] },
    { key: "utilization_pct", label: "Box used", value: r.utilization === null ? null : round(r.utilization * 100, 2), unit: "pct", cite: [rule] },
    { key: "result", label: "Result", value: RESULT_WORDS[r.status], unit: null, cite: [rule] },
  );
  const steps: CalcStep[] = r.contributions.map((c) => ({ label: PARTS.find((p) => p.part === c.part)?.label ?? c.part, detail: `${c.label}: ${c.allowances} x ${in3(c.eachIn3)} = ${in3(c.volumeIn3)}`, cite: [c.cite, table] }));
  steps.push({
    label: "Box fill",
    detail: `${in3(r.countedIn3)} ${complete ? "required" : "counted so far"}, ${r.availableIn3 === null ? "box volume not given" : `${in3(r.availableIn3)} available`}: ${RESULT_WORDS[r.status].toLowerCase()}`,
    cite: [rule],
  });
  const issues: CalcIssue[] = [];
  if (r.status === "over_limit" && r.availableIn3 !== null) {
    issues.push({ severity: "error", message: `${input.box ?? "This box"} needs ${complete ? "" : "at least "}${in3(r.countedIn3)} and has ${in3(r.availableIn3)}. Use a box with more volume, or put less in it.`, cite: [rule] });
  }
  if (r.missing.length) issues.push({ severity: "error", message: `Not verified. Still to give: ${r.missing.join(", ")}. For a part that isn't there, give 0 or an empty list.`, cite: [rule] });
  for (const message of r.unsupported) issues.push({ severity: "error", message, cite: [rule] });
  return { values, steps, issues, detail: r };
}
