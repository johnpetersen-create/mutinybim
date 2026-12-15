import { ifcEntityName, isInstantiableEntity } from "../schema-ifc4x3";

/**
 * IFC2X3 wrote a distribution element as a general entity (IfcFlowSegment,
 * IfcFlowTerminal, IfcFlowController…) and said what it is by its type object
 * (IfcPipeSegmentType, IfcSanitaryTerminalType, IfcValveType…). IFC4 made each
 * of those types an occurrence entity of its own, under the same general
 * entity. These are those occurrence entities, by the general entity they sit
 * under (IFC4X3 ADD2).
 */
const SPECIFIC_UNDER: Readonly<Record<string, readonly string[]>> = {
  IfcFlowSegment: ["IfcCableCarrierSegment", "IfcCableSegment", "IfcConveyorSegment", "IfcDuctSegment", "IfcPipeSegment"],
  IfcFlowFitting: ["IfcCableCarrierFitting", "IfcCableFitting", "IfcDuctFitting", "IfcJunctionBox", "IfcPipeFitting"],
  IfcFlowTerminal: [
    "IfcAirTerminal", "IfcAudioVisualAppliance", "IfcCommunicationsAppliance", "IfcElectricAppliance", "IfcFireSuppressionTerminal", "IfcLamp",
    "IfcLightFixture", "IfcLiquidTerminal", "IfcMedicalDevice", "IfcMobileTelecommunicationsAppliance", "IfcOutlet", "IfcSanitaryTerminal",
    "IfcSignal", "IfcSpaceHeater", "IfcStackTerminal", "IfcWasteTerminal",
  ],
  IfcFlowController: [
    "IfcAirTerminalBox", "IfcDamper", "IfcDistributionBoard", "IfcElectricDistributionBoard", "IfcElectricTimeControl", "IfcFlowMeter",
    "IfcProtectiveDevice", "IfcSwitchingDevice", "IfcValve",
  ],
  IfcFlowMovingDevice: ["IfcCompressor", "IfcFan", "IfcPump"],
  IfcFlowStorageDevice: ["IfcElectricFlowStorageDevice", "IfcTank"],
  IfcFlowTreatmentDevice: ["IfcDuctSilencer", "IfcElectricFlowTreatmentDevice", "IfcFilter", "IfcInterceptor"],
  IfcEnergyConversionDevice: [
    "IfcAirToAirHeatRecovery", "IfcBoiler", "IfcBurner", "IfcChiller", "IfcCoil", "IfcCondenser", "IfcCooledBeam", "IfcCoolingTower",
    "IfcElectricGenerator", "IfcElectricMotor", "IfcEngine", "IfcEvaporativeCooler", "IfcEvaporator", "IfcHeatExchanger", "IfcHumidifier",
    "IfcMotorConnection", "IfcSolarDevice", "IfcTransformer", "IfcTubeBundle", "IfcUnitaryEquipment",
  ],
  IfcDistributionControlElement: ["IfcActuator", "IfcAlarm", "IfcController", "IfcFlowInstrument", "IfcProtectiveDeviceTrippingUnit", "IfcSensor", "IfcUnitaryControlElement"],
};

/**
 * The entity a product is, read from its type when the file wrote a general
 * IFC2X3-style entity: an IfcFlowSegment typed IfcPipeSegmentType is an
 * IfcPipeSegment. Null when the type says nothing more (none, a general type
 * such as IfcFlowSegmentType or IfcDistributionElementType), or names an
 * entity that isn't a kind of the product's own.
 */
export function specificEntityOf(entity: string, typeEntity: string | undefined): string | null {
  const under = SPECIFIC_UNDER[entity];
  if (!under || !typeEntity) return null;
  const typeName = ifcEntityName(typeEntity);
  if (!typeName?.endsWith("Type")) return null;
  const specific = typeName.slice(0, -"Type".length);
  return under.includes(specific) && isInstantiableEntity(specific) ? specific : null;
}
