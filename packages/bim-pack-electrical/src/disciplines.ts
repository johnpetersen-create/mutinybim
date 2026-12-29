import { wholeClasses, type DisciplineDef, type DisciplineGroup, type ImportedClass } from "@permitzip/bim-kernel";

const MEP: DisciplineGroup = { id: "mep", label: "MEP" };

const ELECTRICAL_CLASSES: readonly ImportedClass[] = [
  ...wholeClasses("IfcCableSegment IfcCableFitting IfcCableCarrierSegment IfcCableCarrierFitting IfcJunctionBox IfcLightFixture IfcLamp IfcOutlet IfcSwitchingDevice"),
  ...wholeClasses("IfcElectricDistributionBoard IfcDistributionBoard IfcElectricDistributionPoint IfcProtectiveDevice IfcProtectiveDeviceTrippingUnit IfcTransformer"),
  ...wholeClasses("IfcElectricGenerator IfcElectricMotor IfcMotorConnection IfcElectricFlowStorageDevice IfcElectricFlowTreatmentDevice IfcElectricTimeControl IfcElectricalElement"),
  ...wholeClasses("IfcCommunicationsAppliance IfcAudioVisualAppliance IfcMobileTelecommunicationsAppliance IfcElectricAppliance IfcMedicalDevice IfcSignal"),
  ...wholeClasses("IfcEngine IfcSensor IfcController IfcActuator IfcAlarm"),
  // What a file names only in general terms: any service it can be.
  ...wholeClasses("IfcFlowSegment IfcFlowFitting IfcFlowTerminal IfcFlowController IfcDistributionElement IfcDistributionFlowElement"),
  ...wholeClasses("IfcFlowStorageDevice IfcEnergyConversionDevice IfcDistributionControlElement IfcEquipmentElement"),
  { entity: "IfcFlowMeter", except: ["WATERMETER", "GASMETER"] },
  { entity: "IfcSolarDevice", except: ["SOLARCOLLECTOR"] },
  { entity: "IfcFlowInstrument", except: ["PRESSUREGAUGE", "THERMOMETER"] },
  { entity: "IfcUnitaryControlElement", except: ["THERMOSTAT", "HUMIDISTAT", "GASDETECTIONPANEL"] },
];

/** The Electrical add-on's discipline row (stored id frozen since round 1). Its default responsible role only suggests whom to name; who is responsible is the model's responsibility record. */
export const ELECTRICAL_DISCIPLINES: readonly DisciplineDef[] = [{ id: "electrical", label: "Electrical", group: MEP, display: { colour: "#ca8a04" }, defaultResponsibleRole: "Electrical engineer of record", ifc: { systemType: "ELECTRICAL" }, sheetPrefixes: ["E", "ED"], importedClasses: ELECTRICAL_CLASSES }];
