/**
 * An answer that names a shared type carries that type's fields, so an agent
 * with only the reference can fill them in.
 */
import { discoveryTopic, hitTypes, KIT_ENTRIES, kitDeclarations, kitTopic, kitTypes, SEARCH_TYPES_LIMIT, searchHits, TOPIC_TYPES_LIMIT } from "../src/index";

const declarations = kitDeclarations();
/** Room for the line that says how to ask for the rest. */
const ASKING = 400;

it("takes every type from the declarations scripts are checked against, word for word", () => {
  const declared = [...declarations.matchAll(/^(?:export |declare )?(?:interface|type) (\w+)/gm)].map((m) => m[1]);
  // The two the kit's own entries make, and the commands, have topics and searches of their own.
  const made = ["ScriptContext", "PartBuilder", "EditCommand"];
  expect(new Set(kitTypes().names)).toEqual(new Set(declared.filter((name) => name !== undefined && !made.includes(name))));
  expect(kitTypes().names.filter((name) => { const type = kitTypes().topic(name, Infinity); return !type || !declarations.includes(type.declaration); })).toEqual([]);
});

it("carries each type a function's signature names once, or says how to ask for it", () => {
  const names = kitTypes().names;
  const wrong = KIT_ENTRIES.flatMap(({ name, signature }) => {
    const { types = {}, more_types = "" } = kitTypes().carried([signature], TOPIC_TYPES_LIMIT);
    const missing = names.filter((type) => new RegExp(`\\b${type}\\b`).test(signature.replace(/"[^"]*"/g, "")) && !(type in types) && !new RegExp(`\\b${type}\\b`).test(more_types));
    const unanswered = [...more_types.matchAll(/topic: "(\w+)"/g)].filter(([, type]) => discoveryTopic(type ?? "") === null);
    const long = JSON.stringify({ types, more_types }).length > TOPIC_TYPES_LIMIT + ASKING;
    return missing.length > 0 || unanswered.length > 0 || long ? [{ name, missing, unanswered, long }] : [];
  });
  expect(wrong).toEqual([]);
});

it("shows every field of an avatar to someone who searches for it", () => {
  const spec = kitTypes().topic("partavatarspec", Infinity);
  const fields = [...new Set([...(spec?.declaration.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(\w+)\??:/g) ?? [])].map((m) => m[1] ?? ""))];
  expect(fields).toEqual(expect.arrayContaining(["eyeHeight", "motions", "when", "poses", "values", "stride"]));
  const unseen = fields.filter((field) => {
    const { types = {} } = hitTypes(searchHits(`avatar ${field}`, false));
    return !new RegExp(`\\b${field}\\??:`).test(types.PartAvatarSpec ?? "");
  });
  expect(unseen).toEqual([]);
});

it("goes one level deep, and deeper only when a type is asked for", () => {
  const avatar = discoveryTopic("PartBuilder.avatar");
  expect(avatar).toMatchObject({ kind: "function", types: { PartAvatarSpec: expect.stringContaining("/** The wearer's eyes above the part's base.") }, more_types: expect.stringContaining('topic: "Length"') });
  expect(Object.keys((avatar && "types" in avatar && avatar.types) || {})).toEqual(["PartAvatarSpec"]);
  const spec = discoveryTopic("PartAvatarSpec");
  expect(spec).toMatchObject({ kind: "type", name: "PartAvatarSpec", types: { Length: expect.stringContaining("Measure") } });
  // Itself once, not again among what it names.
  expect(spec && "types" in spec && spec.types).not.toHaveProperty("PartAvatarSpec");
});

it("resolves canonical type links without taking over lowercase topic tags", () => {
  for (const name of ["Length", "Measure", "Painting", "CameraPath"]) {
    expect(discoveryTopic(name)).toMatchObject({ kind: "type", name });
  }
  const tag = kitTopic("length");
  expect(tag).not.toBeNull();
  expect(discoveryTopic("length")).toMatchObject({ kind: tag?.kind, name: tag?.name });
  expect(discoveryTopic("partavatarspec")).toMatchObject({ kind: "type", name: "PartAvatarSpec" });
});

it("brings what a type extends with it, since those fields are its own", () => {
  const sweep = discoveryTopic("PartBuilder.sweep");
  expect(sweep).toMatchObject({ types: { BodyOptions: expect.stringContaining("material") } });
  const [name, base] = [...declarations.matchAll(/^export interface (\w+) extends (\w+) \{/gm)].map((m) => [m[1] ?? "", m[2] ?? ""] as const)[0] ?? ["", ""];
  expect(base).not.toBe("");
  expect(Object.keys(kitTypes().carried([`x(spec: ${name}): void`], Infinity).types ?? {})).toEqual(expect.arrayContaining([name, base]));
});

it("keeps to its size, drops comments before fields, and names what it left out", () => {
  const signature = "x(spec: PartAvatarSpec): PartTypeDefinition";
  const whole = kitTypes().carried([signature], Infinity).types ?? {};
  const short = kitTypes().carried([signature], JSON.stringify({ PartAvatarSpec: whole.PartAvatarSpec }).length - 1);
  expect(short.types?.PartAvatarSpec).toContain("readonly eyeHeight?: Length;");
  expect(short.types?.PartAvatarSpec).not.toContain("/**");
  expect(kitTypes().carried([signature], 10)).toEqual({ more_types: 'No room here for PartAvatarSpec, PartTypeDefinition. Ask for any type by name: bim_script_reference({ topic: "PartAvatarSpec" })' });
  for (const query of ["avatar", "loads", "section view"]) expect(JSON.stringify(hitTypes(searchHits(query, false))).length).toBeLessThan(SEARCH_TYPES_LIMIT + ASKING);
});

it("answers a function or a command before a type, and nothing for a word it doesn't know", () => {
  expect(kitTypes().carried(["mm(value: number): string"], 1000)).toEqual({});
  expect(discoveryTopic("units.mm")).toMatchObject({ kind: "function", name: "units.mm" });
  expect(discoveryTopic("no such type")).toBeNull();
});
