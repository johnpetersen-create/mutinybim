import { danglingReferences, readStep, rootedEntities, type StepFile, type StepToken } from "./read";

/**
 * Change a few records of a STEP file and keep every other byte. The file is handled as one character per byte
 * (`textOfBytes`), so a name in any encoding comes back as it was. Records are found by position; nothing is
 * serialized again. A file this can't follow exactly is refused.
 */

/** The file, or the change, is one this can't make exactly. Nothing was changed. */
export class StepPatchError extends Error {}

export function textOfBytes(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 32768) parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return parts.join("");
}

export function bytesOfText(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** Where a string, a binary or a comment starting at `i` ends; `i` when none starts there. */
function afterQuoted(text: string, i: number): number {
  const c = text.charAt(i);
  const close = c === "'" || c === '"' ? c : c === "/" && text.charAt(i + 1) === "*" ? "*/" : null;
  if (!close) return i;
  // A doubled apostrophe ends one string and starts the next, which reads the same here.
  const end = text.indexOf(close, i + (close === "*/" ? 2 : 1));
  if (end < 0) throw new StepPatchError("The IFC file has a text or comment that never ends.");
  return end + close.length;
}

/** What is written, with each comment outside a text as a space, as the reader takes it. */
function withoutComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const next = afterQuoted(text, i);
    out += next > i && text.charAt(i) === "/" ? " " : text.slice(i, Math.max(next, i + 1));
    i = Math.max(next, i + 1);
  }
  return out.trim();
}

/** The items of the list whose opening bracket is at `open`, as [start, end) without surrounding space. */
function listItems(text: string, open: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let from = open + 1;
  const push = (to: number) => {
    const raw = text.slice(from, to);
    const start = from + (raw.length - raw.trimStart().length);
    if (raw.trim() || out.length > 0) out.push([start, start + raw.trim().length]);
    from = to + 1;
  };
  for (let i = open + 1; i < text.length; ) {
    const next = afterQuoted(text, i);
    if (next > i) {
      i = next;
      continue;
    }
    const c = text.charAt(i);
    if (c === "(") depth += 1;
    else if (c === ")" && depth === 0) {
      push(i);
      return out;
    } else if (c === ")") depth -= 1;
    else if (c === "," && depth === 0) push(i);
    i += 1;
  }
  throw new StepPatchError("The IFC file has a record this can't read.");
}

const RECORD = /#(\d+)\s*=\s*[A-Z][A-Z0-9_]*\s*\(/iy;

/** Each record's [start, end) in the DATA section, and where its ENDSEC stands. */
function recordSpans(text: string): { readonly spans: ReadonlyMap<number, readonly [number, number]>; readonly end: number } {
  const spans = new Map<number, readonly [number, number]>();
  const stop = /[;'"]|\/(?=\*)/g;
  let from = 0;
  let inData = false;
  for (let m = stop.exec(text); m; m = stop.exec(text)) {
    if (m[0] !== ";") {
      stop.lastIndex = afterQuoted(text, m.index);
      continue;
    }
    for (;;) {
      while (/\s/.test(text.charAt(from))) from += 1;
      if (!text.startsWith("/*", from)) break;
      from = afterQuoted(text, from);
    }
    const statement = text.slice(from, Math.min(m.index, from + 8)).trim();
    if (inData && statement === "ENDSEC") return { spans, end: from };
    RECORD.lastIndex = from;
    const record = inData ? RECORD.exec(text) : null;
    if (record) spans.set(Number(record[1]), [from, m.index + 1]);
    if (statement === "DATA") inData = true;
    from = m.index + 1;
  }
  throw new StepPatchError("The IFC file has no complete DATA section.");
}

function eachRef(token: StepToken, visit: (id: number) => void): void {
  if (token.kind === "ref") visit(token.id);
  else if (token.kind === "list") for (const t of token.items) eachRef(t, visit);
  else if (token.kind === "typed") eachRef(token.value, visit);
}

/** Who names each record, once per mention. */
function usersOf(file: StepFile): Map<number, number[]> {
  const users = new Map<number, number[]>();
  for (const e of file.entities.values()) {
    for (const a of e.args) {
      eachRef(a, (id) => {
        const list = users.get(id);
        if (list) list.push(e.id);
        else users.set(id, [e.id]);
      });
    }
  }
  return users;
}

/** Strict, but a UTF-8 byte order mark at the start is fine. */
const parse = (text: string): StepFile => readStep(text.startsWith("\u00ef\u00bb\u00bf") ? text.slice(3) : text, true);

const REF = /^#(\d+)$/;

export class StepPatch {
  /** The file as it was. */
  readonly file: StepFile;
  private readonly spans: ReadonlyMap<number, readonly [number, number]>;
  private readonly end: number;
  private readonly users: Map<number, number[]>;
  private readonly now = new Map<number, string>();
  private readonly added: number[] = [];
  private next: number;

  constructor(private readonly text: string) {
    try {
      this.file = parse(text);
    } catch (err) {
      throw new StepPatchError(`The IFC file isn't one MutinyBIM can change in place (${err instanceof Error ? err.message : String(err)}).`);
    }
    ({ spans: this.spans, end: this.end } = recordSpans(text));
    if (this.spans.size !== this.file.entities.size || [...this.file.entities.keys()].some((id) => !this.spans.has(id))) {
      throw new StepPatchError("The IFC file has records this can't find by position.");
    }
    this.users = usersOf(this.file);
    this.next = 1;
    for (const id of this.spans.keys()) this.next = Math.max(this.next, id + 1);
  }

  usersOf(id: number): readonly number[] {
    return this.users.get(id) ?? [];
  }

  get changedCount(): number {
    return this.now.size - this.added.length;
  }

  get addedCount(): number {
    return this.added.length;
  }

  private record(id: number): string {
    const span = this.spans.get(id);
    const text = this.now.get(id) ?? (span ? this.text.slice(...span) : undefined);
    if (text === undefined) throw new StepPatchError(`The IFC file names #${id}, which isn't in it.`);
    return text;
  }

  /** A record's attributes, as written but without comments. */
  args(id: number): readonly string[] {
    const text = this.record(id);
    return listItems(text, text.indexOf("(")).map(([a, b]) => withoutComments(text.slice(a, b)));
  }

  setArg(id: number, index: number, value: string): void {
    const text = this.record(id);
    const span = listItems(text, text.indexOf("("))[index];
    if (!span) throw new StepPatchError(`#${id} has no attribute ${index + 1}.`);
    const before = REF.exec(withoutComments(text.slice(...span)));
    const after = REF.exec(value);
    if (before) {
      const list = this.users.get(Number(before[1]));
      list?.splice(list.indexOf(id), 1);
    }
    if (after) this.users.set(Number(after[1]), [...this.usersOf(Number(after[1])), id]);
    this.now.set(id, text.slice(0, span[0]) + value + text.slice(span[1]));
  }

  /** A new record with this text after its number. */
  add(body: string): number {
    const id = this.next++;
    this.now.set(id, `#${id}=${body}`);
    this.added.push(id);
    return id;
  }

  /**
   * The record `by` names in one attribute, for `by` alone to change: the record itself when nothing else names it,
   * else a copy that `by` now names. So a shared record never changes, and the last to leave one takes it over.
   */
  claim(by: number, index: number): number {
    const ref = REF.exec(this.args(by)[index] ?? "");
    if (!ref) throw new StepPatchError(`#${by} doesn't name a record this can change.`);
    const old = Number(ref[1]);
    if (this.usersOf(old).length === 1) return old;
    const text = this.record(old);
    const copy = this.add(text.slice(text.indexOf("=") + 1).trimStart());
    for (const arg of this.args(copy)) {
      const m = REF.exec(arg);
      if (m) this.users.set(Number(m[1]), [...this.usersOf(Number(m[1])), copy]);
    }
    this.setArg(by, index, `#${copy}`);
    return copy;
  }

  private itemSpans(id: number, index: number): { readonly value: string; readonly spans: Array<[number, number]> } {
    const text = this.record(id);
    const span = listItems(text, text.indexOf("("))[index];
    const value = span ? text.slice(...span) : "";
    // Comments can stand before the list.
    let open = 0;
    while (/[\s/]/.test(value.charAt(open))) open = Math.max(afterQuoted(value, open), open + 1);
    if (value.charAt(open) !== "(") throw new StepPatchError(`#${id} has no list where one is needed.`);
    return { value, spans: listItems(value, open) };
  }

  /** The items of an attribute that is a list, as written but without comments. */
  items(id: number, index: number): readonly string[] {
    const { value, spans } = this.itemSpans(id, index);
    return spans.map(([a, b]) => withoutComments(value.slice(a, b)));
  }

  /** Change one item of a list attribute and keep the rest as written. */
  setItem(id: number, index: number, item: number, text: string): void {
    const { value, spans } = this.itemSpans(id, index);
    const span = spans[item];
    if (!span) throw new StepPatchError(`Record #${id} has no item ${item + 1} to change.`);
    const [a, b] = span;
    this.setArg(id, index, value.slice(0, a) + text + value.slice(b));
  }

  /** The changed file, read back and checked against the original. Throws, with nothing written, when a check fails. */
  finish(): { readonly text: string; readonly file: StepFile } {
    const eol = this.text.includes("\r\n") ? "\r\n" : "\n";
    const added = new Set(this.added);
    const changed = [...this.spans].filter(([id]) => this.now.has(id) && !added.has(id)).sort(([, a], [, b]) => a[0] - b[0]);
    const parts: string[] = [];
    let at = 0;
    for (const [id, [start, end]] of changed) {
      parts.push(this.text.slice(at, start), this.record(id));
      at = end;
    }
    parts.push(this.text.slice(at, this.end), ...this.added.map((id) => this.record(id) + eol), this.text.slice(this.end));
    const text = parts.join("");
    const file = parse(text);
    this.check(text, file, new Set(changed.map(([id]) => id)));
    return { text, file };
  }

  private check(text: string, file: StepFile, changed: ReadonlySet<number>): void {
    const fail = (what: string): never => {
      throw new StepPatchError(`The new IFC file failed its own check: ${what}. Nothing was written.`);
    };
    const { spans } = recordSpans(text);
    if (file.entities.size !== this.spans.size + this.added.length) fail("records were lost");
    for (const [id, [a, b]] of this.spans) {
      const s = spans.get(id);
      if (!s) fail(`#${id} was lost`);
      else if (!changed.has(id) && (s[1] - s[0] !== b - a || text.slice(...s) !== this.text.slice(a, b))) fail(`#${id} changed`);
    }
    const ids = (f: StepFile) => rootedEntities(f).map((e) => `${e.id} ${e.type} ${e.globalId}`).join();
    if (ids(file) !== ids(this.file)) fail("GlobalIds changed");
    if (danglingReferences(file).join() !== danglingReferences(this.file).join()) fail("a reference points at nothing");
    const before = usersOf(this.file);
    const after = usersOf(file);
    for (const id of [...before.keys(), ...this.added]) if (!after.has(id)) fail(`#${id} is no longer used`);
  }
}
