import { partTypeDefinitionSchema, type PartTypeDefinition } from "@permitzip/bim-kernel";

const definitionsOf = new WeakMap<object, readonly PartTypeDefinition[] | null>();

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** Read the part definitions in a command, not arbitrary metadata that happens to use the same names.
 * Null means a declared slot was unreadable; callers can refuse that change without throwing.
 */
export function commandPartDefinitions(command: unknown): readonly PartTypeDefinition[] | null {
  const source = record(command);
  if (!source) return [];
  const cached = definitionsOf.get(source);
  if (cached !== undefined) return cached;

  const out: PartTypeDefinition[] = [];
  const add = (value: unknown): boolean => {
    const parsed = partTypeDefinitionSchema.safeParse(value);
    if (!parsed.success) return false;
    out.push(parsed.data);
    return true;
  };
  const addRows = (value: unknown): boolean =>
    Array.isArray(value) && value.every((row: unknown) => add(record(row)?.definition));

  const step = (value: unknown): boolean => {
    const data = record(value);
    if (!data) return false;
    switch (data.type) {
      case "place_part":
      case "set_part_type":
      case "plan_part":
        return data.partType === undefined || add(data.partType);
      case "resize_stretch": {
        const end = record(data.retypeEnd);
        return end?.partType === undefined || add(end.partType);
      }
      case "save_part_types":
        return addRows(data.types);
      case "place_devices":
        return data.partTypes === undefined || addRows(data.partTypes);
      // The Electrical pack's declared payload, also allowed as a batch step.
      case "place_service_layout":
        return addRows(data.partTypes);
      default:
        return true;
    }
  };

  // batch_edits contains edit steps, not other batches.
  const readable = source.type === "batch_edits"
    ? Array.isArray(source.commands) && source.commands.every(step)
    : step(source);
  const result = readable ? out : null;
  definitionsOf.set(source, result);
  return result;
}
