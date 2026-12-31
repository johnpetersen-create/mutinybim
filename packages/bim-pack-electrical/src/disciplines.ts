import { IFC_SYSTEM, importedClassesNamed, type DisciplineDef, type DisciplineGroup, type ImportedClass } from "@permitzip/bim-kernel";

const MEP: DisciplineGroup = { id: "mep", label: "MEP" };

/** The IFC classes this trade draws. A class it shares with another (a sensor, a meter) is in both lists, but for the subtypes that say whose it is. */
const ELECTRICAL_CLASSES: readonly ImportedClass[] = [
  ...importedClassesNamed("IfcCableSegment", "IfcCableFitting", "IfcCableCarrierSegment", "IfcCableCarrierFitting", "IfcJunctionBox", "IfcLightFixture", "IfcLamp", "IfcOutlet", "IfcSwitchingDevice"),
  ...importedClassesNamed("IfcElectricDistributionBoard", "IfcDistributionBoard", "IfcElectricDistributionPoint", "IfcProtectiveDevice", "IfcProtectiveDeviceTrippingUnit", "IfcTransformer"),
  ...importedClassesNamed("IfcElectricGenerator", "IfcElectricMotor", "IfcMotorConnection", "IfcElectricFlowStorageDevice", "IfcElectricFlowTreatmentDevice", "IfcElectricTimeControl", "IfcElectricalElement", "IfcElectricAppliance"),
  ...importedClassesNamed("IfcCommunicationsAppliance", "IfcAudioVisualAppliance", "IfcMobileTelecommunicationsAppliance", "IfcSignal"),
  ...importedClassesNamed("IfcEngine", "IfcMedicalDevice", "IfcSensor", "IfcController", "IfcActuator", "IfcAlarm"),
  { entity: "IfcFlowMeter", except: ["GASMETER", "WATERMETER"] },
  { entity: "IfcFlowInstrument", except: ["PRESSUREGAUGE", "THERMOMETER"] },
  { entity: "IfcSolarDevice", except: ["SOLARCOLLECTOR"] },
  { entity: "IfcUnitaryControlElement", except: ["GASDETECTIONPANEL", "HUMIDISTAT", "THERMOSTAT"] },
  { entity: "IfcDiscreteAccessory", only: ["CABLEARRANGER"] },
  // The systems of a file that are its work.
  { entity: IFC_SYSTEM, only: ["AUDIOVISUAL", "COMMUNICATION", "CONTROL", "DATA", "EARTHING", "ELECTRICAL", "ELECTROACOUSTIC", "LIGHTING", "LIGHTNINGPROTECTION", "POWERGENERATION", "SECURITY", "SIGNAL", "TELEPHONE", "TV"] },
  // The classes older files use for any service: the object's type or system says whose (`ifcObjectDisciplines`).
  ...importedClassesNamed("IfcFlowSegment", "IfcFlowFitting", "IfcFlowTerminal", "IfcFlowController", "IfcFlowStorageDevice", "IfcEnergyConversionDevice"),
  ...importedClassesNamed("IfcDistributionElement", "IfcDistributionFlowElement", "IfcDistributionControlElement", "IfcEquipmentElement"),
];

/** The Electrical add-on's discipline row (stored id frozen since round 1). Its default responsible role only suggests whom to name; who is responsible is the model's responsibility record. */
export const ELECTRICAL_DISCIPLINES: readonly DisciplineDef[] = [{ id: "electrical", drawingSubjects: ["Lighting", "Power"], label: "Electrical", group: MEP, display: { colour: "#ca8a04" }, defaultResponsibleRole: "Electrical engineer of record", ifc: { systemType: "ELECTRICAL" }, sheetPrefixes: ["E", "ED"], importedClasses: ELECTRICAL_CLASSES }];
