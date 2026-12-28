// SPDX-License-Identifier: Apache-2.0
/**
 * IFC GlobalIds. The derivation lives in the kernel (`ifc-ids`), so the BCF
 * import preview matches a GlobalId to a record by the same rules this
 * writer uses to give one. See `@permitzip/bim-kernel`'s `ifc-ids.ts`.
 */
export {
  IFC_GUID_PATTERN,
  MUTINYBIM_IFC_NAMESPACE,
  derivedIfcGuid,
  ifcGuidToUuid,
  ifcProjectGlobalId,
  importedIfcGlobalId,
  isIfcGuid,
  isUuid,
  preferredIfcGlobalId,
  projectNamespace,
  relationshipIfcGuid,
  sha1,
  uuidBytes,
  uuidToIfcGuid,
  uuidV5,
} from "@permitzip/bim-kernel";
