/**
 * `@permitzip/bim-ifc`: IFC 4.3 ADD2 export of a MutinyBIM model (Apache-2.0,
 * pure TypeScript, deterministic). It reads the kernel's registries, so a
 * class, parameter, service or zone purpose a pack defines exports with no
 * change here. Must not import any host app's code.
 */
export { BIM_IFC_VERSION, IFC_SCHEMA, exportIfc, exportIfc4Architecture, exportIfcSelection, ifcSelectionIdentityClash, reportIfc, reportIfc4Architecture, skippedKinds, type IfcSelectionIdentityClash, type IfcExportCounts, type IfcExportOptions, type IfcExportReport, type IfcExportResult, type IfcSkippedKind, type IfcZoneHome } from "./export";
export { IFC4_ARCHITECTURE_SCHEMA, Ifc4ArchitectureRefusal } from "./schema-ifc4-architecture";
export { type IfcFacilityExportSpec, type IfcFacilityKind, type IfcFacilityPartSpec, type IfcFacilityUsageType } from "./facility-tree";
export { IFC_GUID_PATTERN, MUTINYBIM_IFC_NAMESPACE, derivedIfcGuid, ifcGuidToUuid, isIfcGuid, isUuid, projectNamespace, relationshipIfcGuid, sha1, uuidToIfcGuid, uuidV5 } from "./guid";
export { PROXY, primaryClass, resolveIfcClass, type ResolvedIfcClass } from "./mapping";
export { ParameterHomes, UNMAPPED_PARAMETER_SET, baselineParameterHomes, registryParameterHomes, type ParameterHome } from "./properties";
export { MANUFACTURER_OCCURRENCE_PSET, MANUFACTURER_TYPE_PSET, SERVICE_LIFE_PSET, WARRANTY_PSET, formatIsoYearsDuration, parseIsoDurationYears } from "./warranty-pset";
export { danglingReferences, decodeStepString, entityCounts, readStep, rootedEntities, type ReadEntity, type StepFile, type StepToken } from "./read";
export { ifcEntityName, isInstantiableEntity, ownAttributes, predefinedTypes } from "./schema-ifc4x3";
export { serializeStep, stepReal, stepString, StepGraph, type StepEntity, type StepHeader, type StepValue } from "./step";
export { measureOf, type IfcMeasure } from "./units";
export { GeometryReader, IfcReadCancelled, boundsOf, hostFrame, importIfc, lengthScale, readIfcSource, schemaEntity, type Frame, type IfcImportInput, type IfcReadOptions } from "./import";
export { readIfcFile } from "./import-file";
export { IfcBaseRefusal, StepPatchError, exportIfcOntoBase, type BaseObject, type BasePlacement, type IfcBaseExportInput, type IfcBaseExportReport, type IfcBaseExportResult } from "./base-export";
export { IFC_EXPORT_TARGET, IFC_IMPORT_SOURCE, type IfcTargetOutput } from "./formats";
export { IFC_SEQUENCE_TYPE, baselineWindow, completionRatio, type IfcLinkLeftOut, type IfcUndatedTask, type IfcWorkScheduleReport } from "./work-schedule";
export { BCF_EXPORT_TARGET, BCF_EXTENSIONS_FILE, BCF_VERSION_FILE, writeBcf, type BcfTargetOutput, type BcfWriteInput, type BcfWriteResult, type BcfWrittenTopic } from "./bcf";
export { crc32, readStoredZip, storedZip, type StoredZipEntry } from "./stored-zip";
export { scoreIfcExport, type IfcExportScore, type IfcKindCount, type IfcScoreFinding, type IfcScoreFindingKind, type ScoreIfcExportOptions } from "./export-score";
export { IFC_IMPORT_SCORE_FORMAT, IFC_IMPORT_SCORE_LIMITS, compareIfcImportScores, isIfcImportScore, scoreIfcImport, type IfcImportFit, type IfcImportOutcome, type IfcImportScore, type IfcImportScoreChange, type IfcImportScoreComparison, type IfcImportScoreCounts, type IfcImportScoreObject, type IfcImportShapes, type IfcShapeMeasure, type ScoreIfcImportOptions } from "./import-score";
export { IFC_ASPECTS, IFC_ID_KINDS, ifcCensus, type IfcAspect, type IfcCensus, type IfcCensusId, type IfcCensusObject, type IfcIdKind } from "./ifc-census";
export { IFC_ASPECT_WORDS, IFC_ROUND_TRIP_NOT_COMPARED, IFC_ROUND_TRIP_SCORE_FORMAT, compareIfcRoundTripScores, isIfcRoundTripScore, scoreIfcRoundTrip, type IfcAspectTally, type IfcRoundTripCause, type IfcRoundTripClass, type IfcRoundTripComparison, type IfcRoundTripCounts, type IfcRoundTripId, type IfcRoundTripObject, type IfcRoundTripObjectChange, type IfcRoundTripScore, type IfcRoundTripStatus, type RoundTripExport, type RoundTripResult, type ScoreIfcRoundTripOptions } from "./round-trip-score";
