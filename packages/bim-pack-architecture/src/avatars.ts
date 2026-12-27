// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type BuiltinPartTypeRow, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { RECORDED_AVATARS } from "./avatars.recorded";
import { playBack } from "./recorded-part";

/**
 * Avatars anyone can wear in Walk without adding anything to the model: a site
 * worker, a robot and a dragon. They are the `avatars` script example, recorded
 * so there is one source: change the example, then record it again (see
 * packages/bim-script/__tests__/avatars-example.test.ts).
 *
 * A stored id is never renamed: a changed type gets a new `@n`.
 */
export const AVATAR_PART_TYPE_ID = {
  worker: "builtin:avatar-site-worker@1",
  robot: "builtin:avatar-robot@1",
  dragon: "builtin:avatar-dragon@1",
} as const satisfies Record<string, `builtin:${string}`>;

function definitionOf(key: keyof typeof AVATAR_PART_TYPE_ID): PartTypeDefinition {
  const recorded = RECORDED_AVATARS[key];
  const { familyName, typeName, instanceParams, behaviors } = recorded;
  return partDefinition(familyName, {
    typeName, category: "generic", description: "Wear it while walking, or place it.", hosting: "floor", instanceParams, behaviors,
    typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "avatars-1" },
    model: { schema: 3, id: `avatar_${key}`, types: [], ...playBack(recorded) },
  });
}

function row(key: keyof typeof AVATAR_PART_TYPE_ID): BuiltinPartTypeRow {
  let definition: PartTypeDefinition | undefined;
  // Played back when first read: most sessions never look at one.
  return { entry: { id: AVATAR_PART_TYPE_ID[key], get definition() { return (definition ??= definitionOf(key)); } } };
}

export const AVATAR_PART_TYPE_ROWS: readonly BuiltinPartTypeRow[] = [row("worker"), row("robot"), row("dragon")];
