import { refuse, registerEditHook } from "../command-core";
import { decidingUndo, peerReads } from "../elements/feature";
import type { BimElement, ElementId } from "../types";
import { hasEmissionFields, MATERIALS_EMISSION_FEATURE } from "./material-fields";
import { MATERIALS_PAINT_2_FEATURE, MATERIALS_PAINT_FEATURE } from "./painting";
import { partBodyMaterials, partOwnMaterial } from "./part-materials";
import { PROJECT_LAYER_SET_ENTRY_TYPE, PROJECT_MATERIAL_ENTRY_TYPE } from "./project";
import { layerMaterials } from "./record-refs";
import { allMaterials, materialIn } from "./registry";

/**
 * Writers name only materials that exist (every command's `finish` runs this
 * hook over the records it touched):
 *
 * - a part type's body (a primitive's or a modeled feature's `material`)
 *   names a material in force: an add-on's (by id, name or alias), the
 *   model's own project material (`project.<word>`) or one the part type
 *   brings with it (`part.<word>`);
 * - a project layer set's layers name materials in force;
 * - a project material's id is not an add-on's material id.
 *
 * Only a reference a record did not carry before is checked, so a stored
 * record that names a material from an add-on this host doesn't load still
 * round-trips. Undo restores stored records exactly and is decided with no
 * gates.
 */

type Elements = Readonly<Record<string, BimElement>>;

function paintOf(entry: object): boolean {
  const textures: unknown = "textures" in entry ? entry.textures : undefined;
  return typeof textures === "object" && textures !== null && "paint" in textures && textures.paint !== undefined;
}

/** The stored form of `texturesNeedPaint2`: an entry is checked by its own schema after this. */
function paint2Of(entry: object): boolean {
  const textures: unknown = "textures" in entry ? entry.textures : undefined;
  if (typeof textures !== "object" || textures === null) return false;
  const paint: unknown = "paint" in textures ? textures.paint : undefined;
  return ("fit" in textures && textures.fit === "wrap") || ("cutout" in textures && textures.cutout !== undefined) || (typeof paint === "object" && paint !== null && ("normal" in paint || "shine" in paint));
}

const unknownMaterial = (ref: string) =>
  `"${ref}" is not a material in this model. Name a material by its id (list them with rendering.materials), or save it first as a project material (rendering.defineMaterial)`;

function checkPartBodies(working: Elements, next: Extract<BimElement, { kind: "part_type" }>, prior: BimElement | undefined): void {
  const refs = partBodyMaterials(next.definition);
  if (refs.length === 0) return;
  const before = new Set(prior?.kind === "part_type" ? partBodyMaterials(prior.definition) : []);
  for (const ref of refs) {
    if (before.has(ref) || partOwnMaterial(next.definition, ref) || materialIn(working, ref)) continue;
    const name = `${next.definition.familyName} ${next.definition.typeName}`.trim() || next.id;
    refuse("invalid_value", `${name}: its body material ${unknownMaterial(ref)}`, [next.id]);
  }
}

function checkProjectRecord(working: Elements, next: Extract<BimElement, { kind: "service_catalog" }>, prior: BimElement | undefined): void {
  const entry: object = next.entry;
  const type = "type" in entry ? entry.type : undefined;
  if (type === PROJECT_MATERIAL_ENTRY_TYPE) {
    const id = "id" in entry && typeof entry.id === "string" ? entry.id : "";
    const lower = id.toLowerCase();
    if (lower && allMaterials().some((m) => m.id.toLowerCase() === lower)) {
      refuse("already_exists", `${id} is already an add-on's material: use it as it is, or give the project material another id`, [next.id]);
    }
    if (hasEmissionFields(entry) && !peerReads(MATERIALS_EMISSION_FEATURE)) {
      refuse("invalid_value", `${id} can't glow yet. Update the model server to store light emitted by materials.`, [next.id]);
    }
    if (paintOf(entry) && !peerReads(MATERIALS_PAINT_FEATURE)) {
      refuse("invalid_value", `${id} can't be painted yet: the model server this model is open on is an older version that doesn't store paintings. Try again once the server is updated`, [next.id]);
    }
    if (paint2Of(entry) && !peerReads(MATERIALS_PAINT_2_FEATURE)) {
      refuse("invalid_value", `${id} can't have normal or shine paintings or a cutout yet: the model server this model is open on is an older version that doesn't store them. Try again once the server is updated`, [next.id]);
    }
    return;
  }
  if (type !== PROJECT_LAYER_SET_ENTRY_TYPE) return;
  const before = new Set(layerMaterials(prior));
  const id = "id" in entry && typeof entry.id === "string" ? entry.id : next.id;
  layerMaterials(next).forEach((ref, i) => {
    if (before.has(ref) || materialIn(working, ref)) return;
    refuse("invalid_value", `Layer set ${id}, layer ${i + 1}: ${unknownMaterial(ref)}`, [next.id]);
  });
}

function checkTouched(base: Elements, working: Elements, touchedIds: readonly ElementId[]): void {
  if (decidingUndo()) return;
  for (const id of touchedIds) {
    const next = working[id];
    if (next?.kind === "part_type") checkPartBodies(working, next, base[id]);
    else if (next?.kind === "service_catalog") checkProjectRecord(working, next, base[id]);
  }
}

registerEditHook("materials", (base, working, touchedIds) => {
  checkTouched(base.elements, working, touchedIds);
});
