// SPDX-License-Identifier: Apache-2.0
/**
 * The host-side reader of linked IFC files for `ScriptToolHost.linkedSurfaces`: each linked version's
 * Fragments, indexed in a separate process at the link's placement. The hosted app and the local dev
 * server both serve a script's linked reads through it. Node only: it starts a process per file.
 */
export { fragmentReader, hostedSurfaces, linkedRegistrationManifestDigest, matchesRegistration, registeredRevisions, sourceRevision, type FragmentFiles, type LinkedRegistrationManifestEntry, type Read, type UnreadLink } from "./surfaces";
export { OccurrenceFaces } from "./faces";
export { Elevations, type Column, type Probe } from "./elevations";
export { STATED_DETAIL_LIMIT, readSlabs, readStated, statesSiThermalUnit, type ReadItems, type SlabFacts, type StatedFacts } from "./stated";
