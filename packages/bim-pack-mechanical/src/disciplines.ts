import { IFC_SYSTEM, importedClassesNamed, type DisciplineDef, type DisciplineGroup, type ImportedClass } from "@permitzip/bim-kernel";

const MEP: DisciplineGroup = { id: "mep", label: "MEP" };

/** The IFC classes this trade draws. A class it shares with another (a pipe, a pump) is in both lists, but for the subtypes that say whose it is. */
const MECHANICAL_CLASSES: readonly ImportedClass[] = [
  // What it wraps its pipes and ducts in.
  { entity: "IfcCovering", only: ["INSULATION", "SLEEVING", "WRAPPING"] },
  ...importedClassesNamed("IfcDuctSegment", "IfcDuctFitting", "IfcDuctSilencer", "IfcAirTerminal", "IfcAirTerminalBox", "IfcDamper", "IfcFan"),
  ...importedClassesNamed("IfcAirToAirHeatRecovery", "IfcBurner", "IfcChiller", "IfcCoil", "IfcCompressor", "IfcCondenser", "IfcCooledBeam", "IfcCoolingTower", "IfcEvaporativeCooler", "IfcEvaporator", "IfcHumidifier", "IfcSpaceHeater", "IfcTubeBundle", "IfcUnitaryEquipment", "IfcConveyorSegment"),
  ...importedClassesNamed("IfcPipeFitting", "IfcTank", "IfcBoiler", "IfcHeatExchanger", "IfcEngine", "IfcVibrationIsolator", "IfcController", "IfcActuator"),
  { entity: "IfcPipeSegment", except: ["CULVERT", "GUTTER"] },
  { entity: "IfcValve", except: ["DRAWOFFCOCK", "FAUCET", "FLUSHING", "GASCOCK", "GASTAP"] },
  { entity: "IfcPump", except: ["SUMPPUMP"] },
  { entity: "IfcStackTerminal", except: ["RAINWATERHOPPER"] },
  { entity: "IfcFilter", except: ["WATERFILTER"] },
  { entity: "IfcFlowMeter", except: ["ENERGYMETER", "GASMETER", "WATERMETER"] },
  { entity: "IfcFlowInstrument", except: ["AMMETER", "FREQUENCYMETER", "PHASEANGLEMETER", "POWERFACTORMETER", "VOLTMETER", "VOLTMETER_PEAK", "VOLTMETER_RMS"] },
  { entity: "IfcSolarDevice", except: ["SOLARPANEL"] },
  { entity: "IfcSensor", except: ["FIRESENSOR", "HEATSENSOR", "SMOKESENSOR"] },
  { entity: "IfcUnitaryControlElement", except: ["ALARMPANEL"] },
  // The systems of a file that are its work.
  { entity: IFC_SYSTEM, only: ["AIRCONDITIONING", "CHILLEDWATER", "COMPRESSEDAIR", "CONDENSERWATER", "CONTROL", "DRAINAGE", "EXHAUST", "HEATING", "REFRIGERATION", "VENTILATION"] },
  // The classes older files use for any service: the object's type or system says whose (`ifcObjectDisciplines`).
  ...importedClassesNamed("IfcFlowSegment", "IfcFlowFitting", "IfcFlowTerminal", "IfcFlowController", "IfcFlowMovingDevice", "IfcFlowTreatmentDevice", "IfcFlowStorageDevice", "IfcEnergyConversionDevice"),
  ...importedClassesNamed("IfcDistributionElement", "IfcDistributionFlowElement", "IfcDistributionControlElement", "IfcEquipmentElement"),
];

/** The Mechanical add-on's discipline row (stored id frozen since round 1). Its default responsible role only suggests whom to name; who is responsible is the model's responsibility record. */
export const MECHANICAL_DISCIPLINES: readonly DisciplineDef[] = [{ id: "mechanical", drawingSubjects: ["HVAC"], label: "Mechanical", group: MEP, display: { colour: "#16a34a" }, defaultResponsibleRole: "Mechanical engineer of record", ifc: { systemType: "MECHANICAL" }, sheetPrefixes: ["M", "MD"], importedClasses: MECHANICAL_CLASSES },
  { id: "mechanical.automation", label: "Building Automation", parent: "mechanical", group: MEP, display: { colour: "#0e7490" }, sheetPrefixes: ["BA"] },
];
