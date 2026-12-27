/**
 * The shared types a kit signature names (`RouteSpec`, `PartAvatarSpec`), as
 * the kit's own declarations write them, so an answer that names one can carry
 * its fields. There is no list to keep: it is read from the text scripts are
 * type-checked against.
 */
interface SharedType {
  readonly name: string;
  /** Its declaration, comments and all. */
  readonly full: string;
  /** The same without its comments, for when space is short. */
  readonly bare: string;
  /** Shared types named outside its braces: what it extends, or what an alias stands for. Their fields are its own. */
  readonly partOf: readonly string[];
}

const withoutComments = (text: string): string => text.replace(/\s*\/\*[\s\S]*?\*\//g, "").trim();

/** `text` without anything inside braces or quotes. */
function outsideBraces(text: string): string {
  let depth = 0;
  let out = "";
  for (const c of text.replace(/"[^"\n]*"/g, "")) {
    if (c === "{") depth += 1;
    if (depth === 0) out += c;
    if (c === "}") depth -= 1;
  }
  return out;
}

/** Every type a run of declarations starts in its first column, by name. */
function typesDeclaredIn(declarations: string): ReadonlyMap<string, SharedType> {
  const found = new Map<string, { full: string; bare: string }>();
  let comment = "";
  for (const block of declarations.split(/\n(?=\/\*\*|(?:export |declare )?(?:interface|type) )/)) {
    const bare = withoutComments(block);
    if (bare === "") { comment += `${block.trim()}\n`; continue; }
    const name = /^(?:export |declare )?(?:interface|type) (\w+)/.exec(bare)?.[1];
    if (name !== undefined) found.set(name, { full: comment + block.trim(), bare });
    comment = "";
  }
  return new Map([...found].map(([name, text]) => [name, { name, ...text, partOf: namesIn(outsideBraces(text.bare), found).filter((n) => n !== name) }]));
}

/** The types `text` names, in the order it names them. */
function namesIn(text: string, known: { has(name: string): boolean }): string[] {
  return [...new Set(withoutComments(text).replace(/"[^"\n]*"/g, "").match(/\b[A-Z]\w*/g) ?? [])].filter((name) => known.has(name));
}

/** The types an answer carries, by name, and how to ask for one it doesn't. */
export interface CarriedTypes {
  readonly types?: Readonly<Record<string, string>>;
  readonly more_types?: string;
}

export interface TypeTopic extends CarriedTypes {
  readonly kind: "type";
  readonly name: string;
  readonly declaration: string;
}

export class KitTypes {
  private readonly byName: ReadonlyMap<string, SharedType>;
  private readonly byLowerName: ReadonlyMap<string, SharedType>;

  constructor(declarations: string) {
    this.byName = typesDeclaredIn(declarations);
    this.byLowerName = new Map([...this.byName].map(([name, type]) => [name.toLowerCase(), type]));
  }

  get names(): readonly string[] {
    return [...this.byName.keys()];
  }

  /**
   * The types these signatures name, each once, in at most `limit` characters
   * of JSON. A type comes with what it extends, since those fields are its own.
   * The types its fields name don't: they are asked for by name.
   */
  carried(signatures: readonly string[], limit: number, shown: ReadonlySet<string> = new Set()): CarriedTypes {
    const names = namesIn(signatures.join("\n"), this.byName).filter((name) => !shown.has(name));
    const types: Record<string, string> = {};
    const left: string[] = [];
    let room = limit;
    // It grows as it goes: what a type extends comes after it.
    for (const name of names) {
      const type = this.byName.get(name);
      if (!type) continue;
      const text = [type.full, type.bare].find((t) => JSON.stringify({ [name]: t }).length <= room);
      if (text === undefined) { left.push(name); continue; }
      types[name] = text;
      room -= JSON.stringify({ [name]: text }).length;
      for (const more of type.partOf) if (!names.includes(more) && !shown.has(more)) names.push(more);
    }
    const deeper = namesIn(Object.values(types).join("\n"), this.byName).filter((name) => !(name in types) && !left.includes(name) && !shown.has(name));
    const [ask] = [...left, ...deeper];
    return {
      ...(Object.keys(types).length > 0 ? { types } : {}),
      ...(ask !== undefined ? { more_types: `${left.length > 0 ? `No room here for ${left.join(", ")}. ` : ""}Ask for any type by name: bim_script_reference({ topic: "${ask}" })` } : {}),
    };
  }

  /** One type by name, any case, with the types its fields name. */
  topic(name: string, limit: number): TypeTopic | null {
    const type = this.byLowerName.get(name.trim().toLowerCase());
    if (!type) return null;
    const declaration = type.full.length <= limit ? type.full : type.bare;
    return { kind: "type", name: type.name, declaration, ...this.carried([type.bare], limit - declaration.length, new Set([type.name])) };
  }
}
