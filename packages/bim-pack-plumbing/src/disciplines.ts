import { wholeClasses, type DisciplineDef, type DisciplineGroup, type ImportedClass } from "@permitzip/bim-kernel";

const MEP: DisciplineGroup = { id: "mep", label: "MEP" };

const METER_GAUGES = ["AMMETER", "FREQUENCYMETER", "PHASEANGLEMETER", "POWERFACTORMETER", "VOLTMETER", "VOLTMETER_PEAK", "VOLTMETER_RMS"];

const PLUMBING_CLASSES: readonly ImportedClass[] = [
  ...wholeClasses("IfcSanitaryTerminal IfcWasteTerminal IfcInterceptor IfcStackTerminal IfcPipeFitting IfcValve IfcPump IfcTank IfcBoiler IfcHeatExchanger IfcMedicalDevice"),
  // What a file names only in general terms: any service it can be.
  ...wholeClasses("IfcFlowSegment IfcFlowFitting IfcFlowTerminal IfcFlowController IfcDistributionElement IfcDistributionFlowElement IfcFlowMovingDevice"),
  ...wholeClasses("IfcFlowTreatmentDevice IfcFlowStorageDevice IfcEnergyConversionDevice IfcEquipmentElement"),
  { entity: "IfcCovering", only: ["INSULATION", "SLEEVING", "WRAPPING"] },
  { entity: "IfcPipeSegment", except: ["CULVERT"] },
  { entity: "IfcFilter", except: ["AIRPARTICLEFILTER", "ODORFILTER"] },
  { entity: "IfcFlowMeter", except: ["ENERGYMETER"] },
  { entity: "IfcLiquidTerminal", except: ["HOSEREEL"] },
  { entity: "IfcSolarDevice", except: ["SOLARPANEL"] },
  { entity: "IfcFlowInstrument", except: METER_GAUGES },
  { entity: "IfcElectricAppliance", only: ["DISHWASHER", "WASHINGMACHINE", "FREESTANDINGWATERHEATER", "FREESTANDINGWATERCOOLER"] },
  { entity: "IfcDistributionChamberElement", except: ["MANHOLE"] },
];

/** The Plumbing and gas add-on's discipline row (stored id frozen since round 1). Its default responsible role only suggests whom to name; who is responsible is the model's responsibility record. */
export const PLUMBING_DISCIPLINES: readonly DisciplineDef[] = [{ id: "plumbing", label: "Plumbing", group: MEP, display: { colour: "#2563eb" }, defaultResponsibleRole: "Plumbing engineer of record", ifc: { systemType: "PLUMBING" }, sheetPrefixes: ["P", "PD"], importedClasses: PLUMBING_CLASSES }];
