/** What the editor reads of the structural annotation model: pure helpers, no pack registration. */
export { STRUCTURAL_ANNOTATION_HINTS_KEY, structuralAnnotationOf, structuralAnnotationViewSchema, tosOffsetFor, tosReferenceFor, referenceElevationMm, referenceElevationText, relativeOffsetText, type StructuralAnnotationViewProps, type TosReference, type TosReferenceChoice } from "./annotation-model";
export { footingCandidates, footingFor, type FootingChoice } from "./foundation-annotation";
export { beamCamberInches, kipsText, N_PER_KIP } from "./tag-fields";
export { DECK_STATEMENTS, deckOf, deckSpanCommand, deckStatement, enteredText, isBareDeck, isSlabOnDeck, notDeckReason, SLAB_TYPE_KEYS, slabAnnotationStyle, slabIsOnGrade, slabNoteText, slabTypeMark, type DeckStatement, type SlabAnnotationStyle } from "./slab-types";
export { hasKeySide, KEY_SIDE_KEY, type KeySide } from "./key-side";
export { FLOOR_WEIGHT_KEY, isOneWayFloor } from "./one-way-floor";
