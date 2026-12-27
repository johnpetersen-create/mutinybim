/**
 * Kit helpers that didn't refuse an unread option when `option-coverage.test.ts`
 * was written, by namespace. The test asks with no valid spec, so a helper that
 * checks something else first is here too, even if it checks its options later.
 * Never add a name. Take one off once its options are the first thing it checks.
 */
export const UNCHECKED_OPTIONS: Readonly<Record<string, string>> = {
  anchorage: `
    assembly update`,
  automation: `
    configure drawings review simulate`,
  branches: `
    checkout close create discardChanges mergeInto questions rebase rebaseFromMain setApprovals undo`,
  building: `
    alignWall anchor annotateBeam annotateColumn buttFooting ceilingTileCenter columnHeadContact compareMaterialFlowAlternatives
    compareWallAlternatives createPhase foundationType groupAssignmentReview hollowRectangle joinFootings layoutSpaceRegion
    levelAreaCoverage levelSyncPlan loadTemplate materialFlow moveWall moveWallEnd passageBottleneckEvidence pathOfTravel placeTemplateLoads
    previewSpaceRejoin readCampusDisciplineHandoff readCampusFootprints redrawSpaceRegion reviewHostedFinish roomAssemblyProvenance scaffoldCampus
    setMullions setPhases setSection setSiteCrs setSiteLocation setSprinklered setWallSupport storeyWallFacePartCopy
    surfaceElevation syncLevels unbuttFooting zoneCeilingAssembly`,
  charts: `
    create update`,
  checks: `
    buildingCode clashReport clashes collapseHistoryRows configureRules doorClearance exitWidth floorFinishCoverage groupedClashReport historyGraph
    inspectDecision insulationFit insulationPenetration mergeBranches move openEnds orphanRuns partInventory rebaseCommands routingZones rules
    stairArrival whichChanged`,
  civil: `
    buildGradingSurface detentionRouting earthwork escTakeoff exportLandXml featureLine fireFlow gradingDiagnostics hec22Hgl importLandXml
    importLandXmlPipeNetworks inletCapacity landscapeCompliance placeInletChart pressureHydraulics sanitaryHydraulics setZoningRequirements
    siteCompliance siteConstraints siteDiagnostics siteStatistics siteUtilities siteZone spotElevation stormHydraulics stormNetwork sweptPath
    terrainWallContact timeOfConcentration utilityDemand`,
  controls: `
    addPoints link pointsList setPoint starterPoints`,
  cost: `
    auditIntegrity compareBids price priceDelta proForma takeoff`,
  documents: `
    addCodeReference addQuestion addSubmittal applyDecisionTemplate applyNativeStageDateRebase applyViewTemplate attachEvidence autoDimension autoTag
    callout captureDetailAssembly ceilingView checkUnderlayAlignment codeReferences compareUnderlayLinework componentFootprints detachViewTemplate
    detailAssemblies detailView diagram dimension drawDesignOptionPair editStaticTable editUnderlay elevationView enlargedPlan exportModel
    formSchedule gridHeads hideLinkedElements keynoteList keynoteTag linkCad linkRecords mapConstructionActivities moveTag oneLine packSheet
    placeCalcBlock placeChart placeDetailAssembly placeImage placeLegend placePdf placeSpecSheet placeStandardNotes planPicks planView
    previewPublicationMetadata profileView proofSheet readDrawingSchedule readDrawingTags recordDivergence recordIssuedArtifact recordOpeningReview
    recordReferenceMeasurement reloadCad renderSheet renderView replyQuestion reviewClarificationEvidence reviewNativeStageDateRebase
    reviewReferenceMeasurement reviewUnderlayControls reviewUnderlayOpeningImpacts schedule sectionView setCalloutBoundary setCircuitGraphics setCrop
    setDiagram setDiagramLabel setHomeRun setSheet setTagStyle setTextStyle setViewportNorthArrow setViewportTitle sheet sheetContentLibrary sheets
    showLinkedElements stagePublicationMetadata staticTable structuralAnnotation tag tagStyle takeoffSchedule technicalRoomFit textStyle
    unifiedStorybook updateCalcBlock updateKeynoteList updateLegend updatePlacedDetail updateTag view3d viewTemplate`,
  drafting: `
    arc arcRadius arcTangent batt breakLine calloutStack chain circle component detailTitle dimension editNote fitCrop group line modify note polygon
    rect region repeat spline structuralSymbol view`,
  electrical: `
    applyLibraryDemandProfile comparePowerVariants enablePhotometricOverlay exportRadiance insertDisconnect luminaireSourceEvidence powerScenario
    runDaylightAnalysis runEgressLightingCheck runExteriorPhotometrics runPhotometrics saveDemandProfile setDemandProfile setLuminaireIes`,
  equipment: `
    changeType controlZone hostOnWall reviewSubsystemAssembly`,
  fireAlarm: `
    addCircuit`,
  markups: `
    add arrow attachRevision callout clear cloud comment highlight list markAddressed renderAllMarkedSheets renderSheet resolve setRevisionStatus
    sheetsWithMarkups`,
  mechanical: `
    airBalance connectDiffusers createSchematicView designDayLoads ductAcoustics energyCodeCheck envelopeSchedule fabricDuct fabricDuctOutlets
    indoorAirQuality linkSystems loadCalculationReport mountRegister outdoorAirDelivery placeAccessory placeDamper placeLoadReport psychrometrics
    roomCrosstalk selectUnit setAirDistribution setPressureDrop setSpaceThermalLoads setSystemDesign setTerminalAirflow sizeDucts unitFlows
    ventilationMultiZone`,
  parts: `
    previewParameterDefinitions previewTypeReload refreshBuiltins setPlanSymbol`,
  plumbing: `
    configureCodeRules connectCombustionVent drainFall gasReport manageStack markOpenEnd outfallReport placeAccessory proposeCleanouts
    requiredFixtures reviewIndirectWaste serviceDemand setInsulationSchedule setSystemDesign sizeSystem waterReport`,
  pullRequests: `
    comment finding reply requestReview`,
  rendering: `
    addSurfaceDecal attachLibraryAsset cameraPath importSiteBuildingsGeoJson importSiteDemGrid setMaterialPlanarReflection setSiteContext
    setSiteImageryGeoBounds solarPosition stillSpec visualAssets`,
  routes: `
    branch connectInto continueToSide deleteRun drop ductBank fittingSlots fittingTypes reachableFrom removeBranch reviewSelection setSystemGraphics`,
  schedule: `
    addStage analyzeGantt editStage shiftStage stages`,
  sequence: `
    addStarter addStep recordTest setStep`,
  sightlines: `
    section study table viewpoints visibility`,
  thermal: `
    compareScenarios compileEpJson exportEpJson placeVentilationChart returnPlenum roomGainSchedule runEnergyPlus`,
};
