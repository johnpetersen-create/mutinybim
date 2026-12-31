import { parseConductorSize } from "@permitzip/bim-calc";
import { catalogKey, type BimElement, type Command } from "@permitzip/bim-kernel";
import { feederSizeToken, feederTypeOf, feederTypeSchema, racewayText, type FeederRaceway, type FeederTypeEntry } from "../catalog/feeder-types";
import { scheduleConductorText } from "./electrical-resolver";
import { feederTypeByMark } from "./feeder-types";

type Conductors = FeederTypeEntry["conductors"];
const WIRE_HINT = "Enter a phase size alone to keep the neutral, ground and sets, or edit the printed conductor line.";
const RACEWAY_HINT = 'Enter a trade size and raceway (2-1/2 in RMC or 3 in PVC Sch 40). Clear to remove.';

/** Invert the schedule's count, never the breaker. Only a matching neutral folds into the phase count. */
function readConductors(entry: FeederTypeEntry, text: string): Conductors | string {
  const old = entry.conductors;
  // Accept only one complete group. A trailing ground outside the brackets
  // would leave it unclear whether each raceway has its own ground.
  if (text.includes("[") || text.includes("]")) {
    const grouped = /^(?:(\d+\s+sets?\s+of\s+))?\[\s*(\d+\s*#[^\[\]]+)\]$/i.exec(text);
    if (!grouped) return "Enclose the whole set, for example 2 sets of [4#250, #2 G].";
    text = (grouped[1] ?? "") + grouped[2];
  }
  const bare = parseConductorSize(text);
  if (bare) return { ...old, phaseSize: bare };

  const [first, ...extras] = text.split(",").map((part) => part.trim());
  const line = /^(?:(\d+)\s+sets?\s+of\s+)?(\d+)\s*#\s*([^#]+)$/i.exec(first ?? "");
  const sizeText = line?.[3];
  if (!line || sizeText === undefined) return WIRE_HINT;
  const phaseSize = parseConductorSize(sizeText);
  if (!phaseSize) return "Enter a phase size such as 4/0 or 350.";
  const count = Number(line[2]);
  const folded = count === entry.poles + 1;
  if (!folded && count !== entry.poles) return `For ${entry.poles} poles, enter ${entry.poles} phase wires or ${entry.poles + 1} with a matching neutral.`;

  // Omitted accessories survive partial edits. Removing a neutral is a separate
  // decision in Edit feeder type, not a side effect of replacing a size.
  const next = { ...old, phaseSize, sets: line[1] ? Number(line[1]) : old.sets };
  if (folded) next.neutralSize = phaseSize;
  let neutral = false;
  let ground = false;
  for (const extra of extras) {
    const [, extraSize, role] = /^#([^#]+?)\s+(N|G|EGC|SSBJ)$/i.exec(extra) ?? [];
    const size = extraSize === undefined ? null : parseConductorSize(extraSize);
    if (!role || !size) return "Use #4/0 N for a neutral, #4 G or #4 EGC for a ground, or #4 SSBJ for a bonding jumper.";
    if (role.toUpperCase() === "N") {
      if (neutral || folded) return "The conductor count already includes a neutral. Specify it only once.";
      neutral = true;
      next.neutralSize = size;
    } else {
      if (ground) return "Specify the ground only once.";
      ground = true;
      next.groundSize = size;
      if (role.toUpperCase() === "SSBJ") next.groundRole = "ssbj";
      else if (role.toUpperCase() === "EGC") next.groundRole = "egc";
      else if (old.groundRole === "ssbj") return "Specify EGC or SSBJ explicitly when editing a bonding jumper.";
    }
  }
  if (!folded && !neutral && next.neutralSize === phaseSize) {
    return `Include the matching neutral in the count (${entry.poles + 1}#${phaseSize}) or change it in Edit feeder type.`;
  }
  if (folded || neutral) delete next.neutralCount;
  return next;
}

function readRaceway(text: string, old: FeederRaceway | null): FeederRaceway | null | string {
  if (!text) return null;
  if (old && text === racewayText(old)) return old;
  const [, tradeSize, raceway] = /^(\d+(?:[- ]\d+\/[1-9]\d*|\/[1-9]\d*|\.\d+)?)(?:\s*["″]\s*|\s+in\.?\s+|\s+)(.+)$/i.exec(text) ?? [];
  if (!tradeSize || !raceway || !Number.parseFloat(tradeSize) || /^in\.?$/i.test(raceway)) return RACEWAY_HINT;
  const name = raceway.trim();
  // On a missing type or invalid denominator the optional fraction can
  // backtrack, leaving "1/2" as the purported raceway of a "2 1/2" size.
  if (/^\d+\s*\//.test(name)) return RACEWAY_HINT;
  const pvc = /^pvc\s*(?:sch(?:edule)?\.?\s*)?(40|80)$/i.exec(name);
  const type = pvc ? `pvc${pvc[1]}` : /^emt$/i.test(name) ? "emt" : /^rmc$/i.test(name) ? "RMC" : name;
  return { tradeSize, type: old && old.type.toLowerCase() === type.toLowerCase() ? old.type : type };
}

/** Only saved types have cells to patch. Read one keyed record per cell and
 * consult the grouped links only when committing a rename. */
export function feederCellEdit(elements: Readonly<Record<string, BimElement>>, mark: string, field: string): {
  readonly rawValue: string;
  readonly hint?: string;
  readonly command: (draft: string) => Command | string;
} | null {
  const entry = feederTypeOf(elements, mark);
  if (!entry) return null;
  const c = entry.conductors;
  const save = (patch: Partial<FeederTypeEntry>): Command | string => {
    const parsed = feederTypeSchema.safeParse({ ...entry, ...patch });
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      return issue ? `${issue.path.join(".")}: ${issue.message}` : `Feeder type ${entry.mark} can't be saved with that value.`;
    }
    const renaming = catalogKey(parsed.data.mark) !== catalogKey(entry.mark);
    if (renaming && (feederTypeOf(elements, parsed.data.mark) || feederTypeByMark(elements, parsed.data.mark))) {
      return `Feeder mark ${parsed.data.mark} is already in use. Choose another mark.`;
    }
    return { type: "save_catalog_entry", entry: parsed.data, ...(renaming ? { replaces: entry.mark } : {}) };
  };
  switch (field) {
    case "mark":
    case "name":
      return { rawValue: entry.mark, command: (draft) => save({ mark: draft.trim() }) };
    case "description":
    case "remarks":
      return { rawValue: entry.description, command: (draft) => save({ description: draft.trim() }) };
    case "material":
      return { rawValue: c.material.toUpperCase(), command(draft) {
        const name = draft.trim().toLowerCase();
        const material = name === "copper" ? "cu" : name === "aluminum" ? "al" : name;
        if (material !== "cu" && material !== "al") return "Enter Cu for copper or Al for aluminum.";
        return save({ conductors: { ...c, material } });
      } };
    case "sets":
      return { rawValue: String(c.sets), command(draft) {
        const sets = Number(draft);
        if (!/^\d+$/.test(draft.trim()) || sets < 1 || sets > 20) return "Enter a whole number of parallel sets from 1 to 20.";
        return save({ conductors: { ...c, sets } });
      } };
    case "ground":
      return { rawValue: c.groundSize ? `#${feederSizeToken(c.groundSize)}` : "", command(draft) {
        const conductors = { ...c };
        if (draft.trim()) {
          const size = parseConductorSize(draft);
          if (!size) return "Enter a ground size such as #4 or clear to remove.";
          conductors.groundSize = size;
        } else {
          delete conductors.groundSize;
          delete conductors.groundRole;
        }
        return save({ conductors });
      } };
    case "conductors":
    case "conductors_bracketed":
      return { rawValue: scheduleConductorText(c, entry.poles, Boolean(c.neutralSize), field === "conductors_bracketed"), hint: WIRE_HINT, command(draft) {
        const conductors = readConductors(entry, draft.trim());
        return typeof conductors === "string" ? conductors : save({ conductors });
      } };
    case "conduit":
    case "conduit_above_grade":
    case "conduit_below_grade": {
      const key = field === "conduit_below_grade" || (field === "conduit" && !entry.conduit && entry.conduitBelowGrade)
        ? "conduitBelowGrade" : "conduit";
      const old = entry[key];
      return { rawValue: old ? racewayText(old) : "", hint: RACEWAY_HINT, command(draft) {
        const value = readRaceway(draft.trim(), old);
        return typeof value === "string" ? value : save({ [key]: value });
      } };
    }
    default:
      return null;
  }
}
