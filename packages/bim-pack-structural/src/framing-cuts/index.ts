// SPDX-License-Identifier: Apache-2.0
export { cutsTooClose, judgeCut, SHIELD_EDGE_IN, type CutMember, type CutMemberKind, type CutStatus, type CutVerdict, type MemberCut } from "./cutting-rules";
export { boxSolid, cutBoxesOf, cutOf, framingCutsOf, isWoodFramingSet, memberSolids, serviceBodyOf, type CutBox, type FramingCut, type FramingCutGroup, type FramingCutOptions, type FramingCutsRead, type FramingService, type ServiceBody } from "./framing-cuts";
export { HOLE_RULES, holeRulesSchema, holeRuleValues, iJoistOutline, judgeEngineered, readHoleRules, type EngineeredMember, type HoleRule, type HoleVerdict } from "./hole-rules";
export { holeRowsFromCatalog, type CatalogHoleRows } from "./hole-rules-from-catalog";
export { classOfCut, CONTACT_LABELS, CONTACT_ORDER, isContactHost, NOT_CHECKED, serviceContactsOf, worstClass, type ServiceContact, type ServiceContactClass, type ServiceContactOptions, type ServiceContactsRead } from "./service-contacts";
export { contactHostState, linkedServiceContactsOf, type LinkedServiceContact, type LinkedServiceContactsRead, type LinkedServiceRef } from "./linked-services";
export { isWoodTruss, trussContactsOf, trussPiecesOf, type TrussContact, type TrussContactsRead, type TrussPiece } from "./truss-contacts";
export { FRAMING_CUTS_LIMIT_RULE_ID, FRAMING_CUTS_REVIEW_RULE_ID, savedFramingMember } from "./framing-cuts-lint";
export { FRAMING_CUTS_SHEET_ID, framingCutsSheetSpec } from "./framing-cuts-sheet";
