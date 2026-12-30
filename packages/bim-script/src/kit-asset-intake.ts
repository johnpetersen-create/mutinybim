// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, isLiveElement, linksOf, resolveConnectors, type ResolvedConnector, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, ScriptBuildError } from "./working";

/**
 * `rendering.reviewAssetIntake` (#233): products and their pictures, looked over before anything goes into the model.
 *
 * A picture is only how a part looks. It never stands for a size, a connection or a rating, so each of those needs a
 * source of its own here, and one without a source is listed instead of believed. The review reads and changes nothing.
 */
export type AssetClaimBasis = "verified" | "illustrative";
export interface AssetIntakeRights {
  /** The licence or permission, in words or as an SPDX id. */
  readonly license: string;
  readonly holder: string;
  /** Where the permission is written down. */
  readonly evidence: string;
}
export interface AssetIntakeRecord {
  readonly maker: string;
  readonly sku: string;
  /** The maker's or supplier's revision of the shape. */
  readonly revision: string;
  /** Where the record came from. */
  readonly source: string;
  /** Left out when nobody has shown them: the picture is then held back. */
  readonly rights?: AssetIntakeRights;
  /** The part type in this model that stands for the product. */
  readonly partType?: string;
  /** The picture that was looked at, by the fingerprint of its file (`sha384:…`). */
  readonly picture?: { readonly digest: string };
  readonly size?: { readonly width: Measure; readonly depth: Measure; readonly height: Measure; readonly basis: AssetClaimBasis; readonly source?: string };
  /** Capacities, ratings and listings someone states for it. Never read from the picture. */
  readonly ratings?: readonly { readonly name: string; readonly value: string; readonly basis: AssetClaimBasis; readonly source?: string }[];
  /** The part type it would take the place of. */
  readonly replaces?: string;
}
export interface AssetIntakeSpec { readonly records: readonly AssetIntakeRecord[] }
export type AssetIntakeProblem =
  | "duplicate_sku" | "rights_missing" | "part_type_missing" | "picture_missing" | "picture_changed" | "picture_not_fingerprinted" | "size_unverified" | "rating_unverified" | "replaces_placed" | "ports_differ";
export interface AssetIntakeNote { readonly problem: AssetIntakeProblem; readonly detail: string }
/** What putting the new type in place of the old one would touch. */
export interface AssetReplacement {
  readonly from: string;
  readonly placed: readonly string[];
  /** Placed parts with something joined to them now. */
  readonly connected: readonly string[];
  /** Ports the old type has that the new one lacks, or has at another size or service. */
  readonly portsLost: readonly string[];
  readonly portsAdded: readonly string[];
}
/**
 * hold: don't use it yet (no rights shown, two records for one product, a type that isn't here, or a picture that isn't
 * the one looked at). review: usable, with things for a person to settle. clear: nothing here stands against it.
 */
export type AssetIntakeStatus = "hold" | "review" | "clear";
export interface AssetIntakeResult {
  readonly maker: string;
  readonly sku: string;
  readonly revision: string;
  readonly source: string;
  readonly status: AssetIntakeStatus;
  readonly notes: readonly AssetIntakeNote[];
  readonly partType: string | null;
  /** Placed parts of that type. */
  readonly placed: readonly string[];
  readonly replacement: AssetReplacement | null;
}
export interface AssetIntakeReview {
  readonly records: readonly AssetIntakeResult[];
  readonly notChecked: readonly string[];
}

const HELPER = "rendering.reviewAssetIntake";
const OPTIONS = knownOptionKeys<AssetIntakeSpec>({ records: true });
const RECORD = knownOptionKeys<AssetIntakeRecord>({ maker: true, sku: true, revision: true, source: true, rights: true, partType: true, picture: true, size: true, ratings: true, replaces: true });
const RIGHTS = knownOptionKeys<AssetIntakeRights>({ license: true, holder: true, evidence: true });
const PICTURE = knownOptionKeys<NonNullable<AssetIntakeRecord["picture"]>>({ digest: true });
const SIZE = knownOptionKeys<NonNullable<AssetIntakeRecord["size"]>>({ width: true, depth: true, height: true, basis: true, source: true });
const RATING = knownOptionKeys<NonNullable<AssetIntakeRecord["ratings"]>[number]>({ name: true, value: true, basis: true, source: true });
const HOLDS: ReadonlySet<AssetIntakeProblem> = new Set(["duplicate_sku", "rights_missing", "part_type_missing", "picture_missing", "picture_changed"]);
const NOT_CHECKED = [
  "Whether the maker still sells the product, and whether its data sheet says what the record says.",
  "Whether the permission covers this use. The review only sees that one is named.",
  "The picture's size against the part's own shape. Clashes, quantities and drawings read the part's shape, never the picture.",
];
const DIGEST = /^(?:sha256:[0-9a-f]{64}|sha384:[0-9a-f]{96}|sha512:[0-9a-f]{128})$/;
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const need = (ok: boolean, message: string): void => { if (!ok) throw new ScriptBuildError(`${HELPER}: ${message}`); };
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
/** Makers print one SKU with and without spaces, punctuation and capitals. */
const keyOf = (r: AssetIntakeRecord): string => `${r.maker.trim().toLowerCase()} ${r.sku.toLowerCase().replace(/[\s\-_./]/g, "")}`;

function checkRecord(r: AssetIntakeRecord): void {
  need(!!r && typeof r === "object", "each record needs its maker, sku, revision and source.");
  assertKnownOptions(r, RECORD, `${HELPER}.records`);
  need(isText(r.maker) && isText(r.sku) && isText(r.revision) && isText(r.source), "each record needs its maker, sku, revision and source.");
  const at = `${r.maker} ${r.sku}`;
  if (r.rights) assertKnownOptions(r.rights, RIGHTS, HELPER + ".records.rights");
  if (r.picture) assertKnownOptions(r.picture, PICTURE, HELPER + ".records.picture");
  need(!r.rights || (isText(r.rights.license) && isText(r.rights.holder) && isText(r.rights.evidence)), `${at}: rights need the license, who holds them and where that is written down. Leave rights out when nobody has shown them.`);
  need(!r.picture || DIGEST.test(r.picture.digest), `${at}: picture.digest is the fingerprint of its file, like sha384: and 96 characters.`);
  if (r.size) {
    assertKnownOptions(r.size, SIZE, HELPER + ".records.size");
    const { width, depth, height, basis, source } = r.size;
    need([width, depth, height].every((m) => m?.kind === "length" && measureIn(m, "mm") > 0), `${at}: size needs a width, depth and height above zero, like units.in(30).`);
    need(basis === "illustrative" || (basis === "verified" && isText(source)), `${at}: a verified size needs its source. Without one it is "illustrative".`);
  }
  need(r.ratings === undefined || Array.isArray(r.ratings), "ratings must be a list.");
  for (const x of r.ratings ?? []) {
    need(!!x && typeof x === "object", "each rating needs a name, a value and a basis.");
    assertKnownOptions(x, RATING, HELPER + ".records.ratings");
    need(isText(x.name) && isText(x.value) && (x.basis === "illustrative" || (x.basis === "verified" && isText(x.source))), `${at}: each rating needs a name, a value and a basis, and a verified one its source.`);
  }
}

const typeOf = (model: ModelState, id: string): PartTypeDefinition | null => { const el = model.elements[id]; return isLiveElement(el) && el.kind === "part_type" ? el.definition : null; };
const placedOf = (model: ModelState, typeId: string) => Object.values(model.elements).flatMap((el) => (isLiveElement(el) && el.kind === "part" && el.typeId === typeId ? [el] : []));
/** Compare the resolved ports, including the size driven by each type's parameters. A renamed label alone changes no connection. */
const portKey = ({ label: _label, ...port }: ResolvedConnector): string => canonicalJson(port);

function replacementOf(model: ModelState, from: string, before: PartTypeDefinition, after: PartTypeDefinition): AssetReplacement {
  const placed = placedOf(model, from), lost = new Set<string>(), added = new Set<string>();
  for (const values of placed.length ? placed.map((part) => part.values) : [{}]) {
    const old = new Map(resolveConnectors(before, values).map((c) => [c.id, portKey(c)]));
    const next = new Map(resolveConnectors(after, values).map((c) => [c.id, portKey(c)]));
    for (const [id, port] of old) if (next.get(id) !== port) lost.add(id);
    for (const [id, port] of next) if (old.get(id) !== port) added.add(id);
  }
  return {
    from, placed: placed.map((p) => p.id), connected: placed.filter((p) => linksOf(p).length > 0).map((p) => p.id),
    portsLost: [...lost], portsAdded: [...added],
  };
}

function reviewRecord(model: ModelState, r: AssetIntakeRecord, same: readonly AssetIntakeRecord[]): AssetIntakeResult {
  const notes: AssetIntakeNote[] = [], say = (problem: AssetIntakeProblem, detail: string) => notes.push({ problem, detail });
  if (same.length > 1) {
    const revisions = [...new Set(same.map((s) => s.revision))];
    say("duplicate_sku", `${plural(same.length, "record")} for this product${revisions.length > 1 ? `, at revisions ${revisions.join(" and ")}` : ""}. Keep one.`);
  }
  if (!r.rights) say("rights_missing", "Nobody has shown the right to use its picture or data.");
  const type = r.partType === undefined ? null : typeOf(model, r.partType);
  if (r.partType !== undefined && !type) say("part_type_missing", `No part type ${r.partType} is in this model.`);
  const looks = type?.visualAsset;
  if (r.picture && type) {
    if (!looks) say("picture_missing", "The part type has no picture attached.");
    else if (!looks.digest) say("picture_not_fingerprinted", "The part type's picture has no fingerprint, so it can't be told from another file.");
    else if (looks.digest !== r.picture.digest) say("picture_changed", "The part type's picture isn't the file this record was made from.");
  } else if (looks) say("picture_not_fingerprinted", "The part type has a picture and the record names none, so nothing says it was looked at.");
  if (r.size?.basis !== "verified") say("size_unverified", r.size ? "Its size is only illustrative." : "No size is stated.");
  const loose = (r.ratings ?? []).filter((x) => x.basis !== "verified");
  if (loose.length) say("rating_unverified", `Not verified: ${loose.map((x) => `${x.name} ${x.value}`).join(", ")}. Don't design with ${loose.length === 1 ? "it" : "them"}.`);
  const old = r.replaces === undefined ? null : typeOf(model, r.replaces);
  if (r.replaces !== undefined && !old) say("part_type_missing", `No part type ${r.replaces} is here to replace.`);
  if (r.replaces !== undefined && r.partType === undefined) say("part_type_missing", "Name the new part type to check the replacement.");
  const replacement = r.replaces !== undefined && old && type ? replacementOf(model, r.replaces, old, type) : null;
  if (replacement?.placed.length) say("replaces_placed", `${plural(replacement.placed.length, "placed part")} would change, ${replacement.connected.length} of them connected. A person has to agree first.`);
  if (replacement?.portsLost.length) say("ports_differ", `Check runs at ${replacement.portsLost.join(", ")}. The replacement changes or removes those ports.`);
  return {
    maker: r.maker, sku: r.sku, revision: r.revision, source: r.source, status: notes.some((n) => HOLDS.has(n.problem)) ? "hold" : notes.length ? "review" : "clear", notes,
    partType: type && r.partType !== undefined ? r.partType : null, placed: type && r.partType !== undefined ? placedOf(model, r.partType).map((p) => p.id) : [], replacement,
  };
}

/** See `rendering.reviewAssetIntake`. */
export function reviewAssetIntake(ctx: ScriptContext, spec: AssetIntakeSpec): AssetIntakeReview {
  need(!!spec && typeof spec === "object", "give 1 to 500 records.");
  assertKnownOptions(spec, OPTIONS, HELPER);
  need(Array.isArray(spec.records) && spec.records.length > 0 && spec.records.length <= 500, "give 1 to 500 records.");
  for (const r of spec.records) checkRecord(r);
  const groups = new Map<string, AssetIntakeRecord[]>();
  for (const r of spec.records) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
  return onCompleteWorking(ctx, HELPER, (model) => ({ records: spec.records.map((r) => reviewRecord(model, r, groups.get(keyOf(r)) ?? [r])), notChecked: NOT_CHECKED }));
}
