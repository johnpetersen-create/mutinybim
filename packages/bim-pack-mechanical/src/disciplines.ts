import { wholeClasses, type DisciplineDef, type DisciplineGroup, type ImportedClass } from "@permitzip/bim-kernel";

const MEP: DisciplineGroup = { id: "mep", label: "MEP" };

const METER_GAUGES = ["AMMETER", "FREQUENCYMETER", "PHASEANGLEMETER", "POWERFACTORMETER", "VOLTMETER", "VOLTMETER_PEAK", "VOLTMETER_RMS"];

const MECHANICAL_CLASSES: readonly ImportedClass[] = [
  ...wholeClasses("IfcDuctSegment IfcDuctFitting IfcDuctSilencer IfcAirTerminal IfcAirTerminalBox IfcDamper IfcFan IfcConveyorSegment"),
  ...wholeClasses("IfcAirToAirHeatRecovery IfcChiller IfcCoil IfcCoolingTower IfcEvaporativeCooler IfcHumidifier IfcBurner IfcCompressor IfcCondenser"),
  ...wholeClasses("IfcCooledBeam IfcEvaporator IfcTubeBundle IfcUnitaryEquipment IfcSpaceHeater IfcBoiler IfcHeatExchanger IfcEngine IfcVibrationIsolator"),
  ...wholeClasses("IfcPipeFitting IfcTank IfcController IfcActuator"),
  // What a file names only in general terms: any service it can be.
  ...wholeClasses("IfcFlowSegment IfcFlowFitting IfcFlowTerminal IfcFlowController IfcDistributionElement IfcDistributionFlowElement IfcFlowMovingDevice"),
  ...wholeClasses("IfcFlowTreatmentDevice IfcFlowStorageDevice IfcEnergyConversionDevice IfcDistributionControlElement IfcEquipmentElement"),
  { entity: "IfcCovering", only: ["INSULATION", "SLEEVING", "WRAPPING"] },
  { entity: "IfcPipeSegment", except: ["CULVERT", "GUTTER"] },
  { entity: "IfcValve", except: ["FAUCET", "FLUSHING", "DRAWOFFCOCK", "GASCOCK", "GASTAP"] },
  { entity: "IfcPump", except: ["SUMPPUMP"] },
  { entity: "IfcFilter", except: ["WATERFILTER"] },
  { entity: "IfcFlowMeter", except: ["WATERMETER", "GASMETER", "ENERGYMETER"] },
  { entity: "IfcStackTerminal", except: ["RAINWATERHOPPER"] },
  { entity: "IfcSolarDevice", except: ["SOLARPANEL"] },
  { entity: "IfcSensor", except: ["FIRESENSOR", "SMOKESENSOR", "HEATSENSOR"] },
  { entity: "IfcFlowInstrument", except: METER_GAUGES },
  { entity: "IfcUnitaryControlElement", except: ["ALARMPANEL"] },
];

/** The Mechanical add-on's discipline row (stored id frozen since round 1). Its default responsible role only suggests whom to name; who is responsible is the model's responsibility record. */
export const MECHANICAL_DISCIPLINES: readonly DisciplineDef[] = [{ id: "mechanical", label: "Mechanical", group: MEP, display: { colour: "#16a34a" }, defaultResponsibleRole: "Mechanical engineer of record", ifc: { systemType: "MECHANICAL" }, sheetPrefixes: ["M", "MD"], importedClasses: MECHANICAL_CLASSES },
  { id: "mechanical.automation", label: "Building Automation", parent: "mechanical", group: MEP, display: { colour: "#0e7490" }, sheetPrefixes: ["BA"] },
];
