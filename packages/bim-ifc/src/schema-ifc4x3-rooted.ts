// SPDX-License-Identifier: Apache-2.0
/**
 * Every IFC4X3_ADD2 entity that derives from IfcRoot, so its first attribute is a GlobalId. Other entities, such as
 * IfcMaterial or IfcPerson, can start with a string that happens to look like a GlobalId, and that string is not one.
 * Generated once from the IFC4X3 class tree shipped in web-ifc 0.0.81 (ifc-schema.d.ts); data only, no runtime
 * dependency. Regenerate by hand when the schema version changes.
 */
const ROOTED = new Set((
  "IfcActionRequest IfcActor IfcActuator IfcActuatorType IfcAirTerminal IfcAirTerminalBox IfcAirTerminalBoxType " +
  "IfcAirTerminalType IfcAirToAirHeatRecovery IfcAirToAirHeatRecoveryType IfcAlarm IfcAlarmType IfcAlignment " +
  "IfcAlignmentCant IfcAlignmentHorizontal IfcAlignmentSegment IfcAlignmentVertical IfcAnnotation IfcAsset " +
  "IfcAudioVisualAppliance IfcAudioVisualApplianceType IfcBeam IfcBeamType IfcBearing IfcBearingType IfcBoiler " +
  "IfcBoilerType IfcBorehole IfcBridge IfcBridgePart IfcBuilding IfcBuildingElementPart " +
  "IfcBuildingElementPartType IfcBuildingElementProxy IfcBuildingElementProxyType IfcBuildingStorey " +
  "IfcBuildingSystem IfcBuiltElement IfcBuiltElementType IfcBuiltSystem IfcBurner IfcBurnerType " +
  "IfcCableCarrierFitting IfcCableCarrierFittingType IfcCableCarrierSegment IfcCableCarrierSegmentType " +
  "IfcCableFitting IfcCableFittingType IfcCableSegment IfcCableSegmentType IfcCaissonFoundation " +
  "IfcCaissonFoundationType IfcChiller IfcChillerType IfcChimney IfcChimneyType IfcCivilElement " +
  "IfcCivilElementType IfcCoil IfcCoilType IfcColumn IfcColumnType IfcCommunicationsAppliance " +
  "IfcCommunicationsApplianceType IfcComplexPropertyTemplate IfcCompressor IfcCompressorType IfcCondenser " +
  "IfcCondenserType IfcConstructionEquipmentResource IfcConstructionEquipmentResourceType " +
  "IfcConstructionMaterialResource IfcConstructionMaterialResourceType IfcConstructionProductResource " +
  "IfcConstructionProductResourceType IfcConstructionResource IfcConstructionResourceType IfcContext IfcControl " +
  "IfcController IfcControllerType IfcConveyorSegment IfcConveyorSegmentType IfcCooledBeam IfcCooledBeamType " +
  "IfcCoolingTower IfcCoolingTowerType IfcCostItem IfcCostSchedule IfcCourse IfcCourseType IfcCovering " +
  "IfcCoveringType IfcCrewResource IfcCrewResourceType IfcCurtainWall IfcCurtainWallType IfcDamper IfcDamperType " +
  "IfcDeepFoundation IfcDeepFoundationType IfcDiscreteAccessory IfcDiscreteAccessoryType IfcDistributionBoard " +
  "IfcDistributionBoardType IfcDistributionChamberElement IfcDistributionChamberElementType " +
  "IfcDistributionCircuit IfcDistributionControlElement IfcDistributionControlElementType IfcDistributionElement " +
  "IfcDistributionElementType IfcDistributionFlowElement IfcDistributionFlowElementType IfcDistributionPort " +
  "IfcDistributionSystem IfcDoor IfcDoorLiningProperties IfcDoorPanelProperties IfcDoorType IfcDuctFitting " +
  "IfcDuctFittingType IfcDuctSegment IfcDuctSegmentType IfcDuctSilencer IfcDuctSilencerType IfcEarthworksCut " +
  "IfcEarthworksElement IfcEarthworksFill IfcElectricAppliance IfcElectricApplianceType " +
  "IfcElectricDistributionBoard IfcElectricDistributionBoardType IfcElectricFlowStorageDevice " +
  "IfcElectricFlowStorageDeviceType IfcElectricFlowTreatmentDevice IfcElectricFlowTreatmentDeviceType " +
  "IfcElectricGenerator IfcElectricGeneratorType IfcElectricMotor IfcElectricMotorType IfcElectricTimeControl " +
  "IfcElectricTimeControlType IfcElement IfcElementAssembly IfcElementAssemblyType IfcElementComponent " +
  "IfcElementComponentType IfcElementQuantity IfcElementType IfcEnergyConversionDevice " +
  "IfcEnergyConversionDeviceType IfcEngine IfcEngineType IfcEvaporativeCooler IfcEvaporativeCoolerType " +
  "IfcEvaporator IfcEvaporatorType IfcEvent IfcEventType IfcExternalSpatialElement " +
  "IfcExternalSpatialStructureElement IfcFacility IfcFacilityPart IfcFacilityPartCommon IfcFan IfcFanType " +
  "IfcFastener IfcFastenerType IfcFeatureElement IfcFeatureElementAddition IfcFeatureElementSubtraction IfcFilter " +
  "IfcFilterType IfcFireSuppressionTerminal IfcFireSuppressionTerminalType IfcFlowController " +
  "IfcFlowControllerType IfcFlowFitting IfcFlowFittingType IfcFlowInstrument IfcFlowInstrumentType IfcFlowMeter " +
  "IfcFlowMeterType IfcFlowMovingDevice IfcFlowMovingDeviceType IfcFlowSegment IfcFlowSegmentType " +
  "IfcFlowStorageDevice IfcFlowStorageDeviceType IfcFlowTerminal IfcFlowTerminalType IfcFlowTreatmentDevice " +
  "IfcFlowTreatmentDeviceType IfcFooting IfcFootingType IfcFurnishingElement IfcFurnishingElementType " +
  "IfcFurniture IfcFurnitureType IfcGeographicElement IfcGeographicElementType IfcGeomodel IfcGeoslice " +
  "IfcGeotechnicalAssembly IfcGeotechnicalElement IfcGeotechnicalStratum IfcGrid IfcGroup IfcHeatExchanger " +
  "IfcHeatExchangerType IfcHumidifier IfcHumidifierType IfcImpactProtectionDevice IfcImpactProtectionDeviceType " +
  "IfcInterceptor IfcInterceptorType IfcInventory IfcJunctionBox IfcJunctionBoxType IfcKerb IfcKerbType " +
  "IfcLaborResource IfcLaborResourceType IfcLamp IfcLampType IfcLightFixture IfcLightFixtureType IfcLinearElement " +
  "IfcLinearPositioningElement IfcLiquidTerminal IfcLiquidTerminalType IfcMarineFacility IfcMarinePart " +
  "IfcMechanicalFastener IfcMechanicalFastenerType IfcMedicalDevice IfcMedicalDeviceType IfcMember IfcMemberType " +
  "IfcMobileTelecommunicationsAppliance IfcMobileTelecommunicationsApplianceType IfcMooringDevice " +
  "IfcMooringDeviceType IfcMotorConnection IfcMotorConnectionType IfcNavigationElement IfcNavigationElementType " +
  "IfcObject IfcObjectDefinition IfcOccupant IfcOpeningElement IfcOutlet IfcOutletType IfcPavement " +
  "IfcPavementType IfcPerformanceHistory IfcPermeableCoveringProperties IfcPermit IfcPile IfcPileType " +
  "IfcPipeFitting IfcPipeFittingType IfcPipeSegment IfcPipeSegmentType IfcPlate IfcPlateType IfcPort " +
  "IfcPositioningElement IfcPreDefinedPropertySet IfcProcedure IfcProcedureType IfcProcess IfcProduct IfcProject " +
  "IfcProjectLibrary IfcProjectOrder IfcProjectionElement IfcPropertyDefinition IfcPropertySet " +
  "IfcPropertySetDefinition IfcPropertySetTemplate IfcPropertyTemplate IfcPropertyTemplateDefinition " +
  "IfcProtectiveDevice IfcProtectiveDeviceTrippingUnit IfcProtectiveDeviceTrippingUnitType " +
  "IfcProtectiveDeviceType IfcPump IfcPumpType IfcQuantitySet IfcRail IfcRailType IfcRailing IfcRailingType " +
  "IfcRailway IfcRailwayPart IfcRamp IfcRampFlight IfcRampFlightType IfcRampType IfcReferent IfcReinforcedSoil " +
  "IfcReinforcementDefinitionProperties IfcReinforcingBar IfcReinforcingBarType IfcReinforcingElement " +
  "IfcReinforcingElementType IfcReinforcingMesh IfcReinforcingMeshType IfcRelAdheresToElement IfcRelAggregates " +
  "IfcRelAssigns IfcRelAssignsToActor IfcRelAssignsToControl IfcRelAssignsToGroup IfcRelAssignsToGroupByFactor " +
  "IfcRelAssignsToProcess IfcRelAssignsToProduct IfcRelAssignsToResource IfcRelAssociates " +
  "IfcRelAssociatesApproval IfcRelAssociatesClassification IfcRelAssociatesConstraint IfcRelAssociatesDocument " +
  "IfcRelAssociatesLibrary IfcRelAssociatesMaterial IfcRelAssociatesProfileDef IfcRelConnects " +
  "IfcRelConnectsElements IfcRelConnectsPathElements IfcRelConnectsPortToElement IfcRelConnectsPorts " +
  "IfcRelConnectsStructuralActivity IfcRelConnectsStructuralMember IfcRelConnectsWithEccentricity " +
  "IfcRelConnectsWithRealizingElements IfcRelContainedInSpatialStructure IfcRelCoversBldgElements " +
  "IfcRelCoversSpaces IfcRelDeclares IfcRelDecomposes IfcRelDefines IfcRelDefinesByObject " +
  "IfcRelDefinesByProperties IfcRelDefinesByTemplate IfcRelDefinesByType IfcRelFillsElement " +
  "IfcRelFlowControlElements IfcRelInterferesElements IfcRelNests IfcRelPositions IfcRelProjectsElement " +
  "IfcRelReferencedInSpatialStructure IfcRelSequence IfcRelServicesBuildings IfcRelSpaceBoundary " +
  "IfcRelSpaceBoundary1stLevel IfcRelSpaceBoundary2ndLevel IfcRelVoidsElement IfcRelationship IfcResource IfcRoad " +
  "IfcRoadPart IfcRoof IfcRoofType IfcRoot IfcSanitaryTerminal IfcSanitaryTerminalType IfcSensor IfcSensorType " +
  "IfcShadingDevice IfcShadingDeviceType IfcSign IfcSignType IfcSignal IfcSignalType IfcSimplePropertyTemplate " +
  "IfcSite IfcSlab IfcSlabType IfcSolarDevice IfcSolarDeviceType IfcSpace IfcSpaceHeater IfcSpaceHeaterType " +
  "IfcSpaceType IfcSpatialElement IfcSpatialElementType IfcSpatialStructureElement IfcSpatialStructureElementType " +
  "IfcSpatialZone IfcSpatialZoneType IfcStackTerminal IfcStackTerminalType IfcStair IfcStairFlight " +
  "IfcStairFlightType IfcStairType IfcStructuralAction IfcStructuralActivity IfcStructuralAnalysisModel " +
  "IfcStructuralConnection IfcStructuralCurveAction IfcStructuralCurveConnection IfcStructuralCurveMember " +
  "IfcStructuralCurveMemberVarying IfcStructuralCurveReaction IfcStructuralItem IfcStructuralLinearAction " +
  "IfcStructuralLoadCase IfcStructuralLoadGroup IfcStructuralMember IfcStructuralPlanarAction " +
  "IfcStructuralPointAction IfcStructuralPointConnection IfcStructuralPointReaction IfcStructuralReaction " +
  "IfcStructuralResultGroup IfcStructuralSurfaceAction IfcStructuralSurfaceConnection IfcStructuralSurfaceMember " +
  "IfcStructuralSurfaceMemberVarying IfcStructuralSurfaceReaction IfcSubContractResource " +
  "IfcSubContractResourceType IfcSurfaceFeature IfcSwitchingDevice IfcSwitchingDeviceType IfcSystem " +
  "IfcSystemFurnitureElement IfcSystemFurnitureElementType IfcTank IfcTankType IfcTask IfcTaskType IfcTendon " +
  "IfcTendonAnchor IfcTendonAnchorType IfcTendonConduit IfcTendonConduitType IfcTendonType IfcTrackElement " +
  "IfcTrackElementType IfcTransformer IfcTransformerType IfcTransportElement IfcTransportElementType " +
  "IfcTransportationDevice IfcTransportationDeviceType IfcTubeBundle IfcTubeBundleType IfcTypeObject " +
  "IfcTypeProcess IfcTypeProduct IfcTypeResource IfcUnitaryControlElement IfcUnitaryControlElementType " +
  "IfcUnitaryEquipment IfcUnitaryEquipmentType IfcValve IfcValveType IfcVehicle IfcVehicleType IfcVibrationDamper " +
  "IfcVibrationDamperType IfcVibrationIsolator IfcVibrationIsolatorType IfcVirtualElement IfcVoidingFeature " +
  "IfcWall IfcWallStandardCase IfcWallType IfcWasteTerminal IfcWasteTerminalType IfcWindow " +
  "IfcWindowLiningProperties IfcWindowPanelProperties IfcWindowType IfcWorkCalendar IfcWorkControl IfcWorkPlan " +
  "IfcWorkSchedule IfcZone "
).trim().split(" ").map((name) => name.toUpperCase()));

/** True when the entity type (any case) derives from IfcRoot in IFC4X3_ADD2 and so carries a GlobalId first. */
export function isRootedEntity(type: string): boolean {
  return ROOTED.has(type.toUpperCase());
}
