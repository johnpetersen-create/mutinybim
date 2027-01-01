// SPDX-License-Identifier: Apache-2.0
// Host only. Generate every case locally. Never load a caller's OpenFOAM dictionary.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ROOM_EXCHANGE_CELL_LIMIT, roomExchangeGrid } from "../../packages/bim-pack-thermal/src/airflow/room-exchange-grid.ts";
import { boxMesh } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";

import { occupiedCells, sampleOccupied } from "./occupied-sampling.mjs";
import { faceAxis, patches } from "./room-faces.mjs";
import { compilePorts, operatingPorts, portDictionary, portMonitors, portVelocity, terminalBudget } from "./terminal-ports.mjs";
import { velocityCells } from "./openfoam.mjs";
import { verifyRans } from "./jet-rans.mjs";
import { prepareJets } from "./live-jet.mjs";
import { jetComparison } from "./jet-profile.mjs";
export { patches };

const run = promisify(execFile);
const header = (object, kind="dictionary") =>
  `FoamFile { version 2.0; format ascii; class ${kind}; object ${object}; }\n`;
const temperature = v => Number.isFinite(v) && v >= 260 && v <= 340;
const product = values => values.reduce((a,b) => a*b, 1);
const properties = (initialK, centre, rans) => ({
  "constant/g": header("g","uniformDimensionedVectorField")+"dimensions [acceleration]; value (0 0 -9.81);",
  "constant/momentumTransport": header("momentumTransport")+"simulationType laminar;",
  "constant/physicalProperties": header("physicalProperties")+`
    thermoType { type heRhoThermo; mixture pureMixture; transport const; thermo eConst;
      equationOfState Boussinesq; specie specie; energy sensibleInternalEnergy; }
    mixture { specie { molWeight 28.96; }
      equationOfState { rho0 1.2; T0 ${initialK}; beta 0.00333333333333333; }
      thermodynamics { Cv 1005; hf 0; }
      transport { mu 1.8e-5; Pr 0.71; } }`,
  "system/fvSchemes": header("fvSchemes")+`
    ddtSchemes { default Euler; }
    gradSchemes { default Gauss linear; }
    divSchemes { default Gauss linear; div(phi,U) Gauss limitedLinearV 1; div(phi,e) Gauss limitedLinear 1;
      ${rans?.divSchemes ?? ""} }
    laplacianSchemes { default Gauss linear orthogonal; }
    interpolationSchemes { default linear; }
    snGradSchemes { default orthogonal; }`,
  "system/fvSolution": header("fvSolution")+`
    solvers {
      ${rans?.solvers ?? ""}
      "rho.*" { solver diagonal; }
      "p_rgh.*" { solver PCG; preconditioner DIC; tolerance 1e-10; relTol 0; }
      "(U|e).*" { solver PBiCGStab; preconditioner DILU; tolerance 1e-10; relTol 0; }
    }
    PIMPLE { momentumPredictor yes; nOuterCorrectors 2; nCorrectors 2;
      nNonOrthogonalCorrectors 0; pRefCell ${centre}; pRefValue 0; }`,
  "system/functions": header("functions")+`
    heat { type wallHeatFlux; libs ("libfieldFunctionObjects.so");
      executeControl timeStep; writeControl timeStep; log false; }`,
  ...rans?.files,
});

function boundaries(entry,ports=[],portEntry=entry) {
  return "boundaryField {\n"+patches.map((p,i) => p+" { "+entry(p,i)+" }").concat(ports.map(p => p.name+" { "+portEntry(p)+" }")).join("\n")+"\n}\n";
}

function field(name, dimensions, initial, boundary) {
  return header(name,name === "U" ? "volVectorField" : "volScalarField")+
    `dimensions [${dimensions}];\ninternalField uniform ${initial};\n`+boundary;
}

export function integrateHeat(text, areas, start, dt, steps) {
  const seen = new Set();
  const joules = Object.fromEntries(patches.map(p => [p,0]));
  for (const line of text.trim().split("\n")) {
    if (line.startsWith("#") || !line.trim()) continue;
    const [time,p,min,max,q,mean,...extra] = line.trim().split(/\s+/);
    const n = Math.round((Number(time)-start)/dt);
    const id = n+"/"+p;
    if (!patches.includes(p) || extra.length || ![time,min,max,q,mean].every(v => Number.isFinite(Number(v))) ||
        n < 0 || n > steps || Math.abs(start+n*dt-Number(time)) > 1e-7 || seen.has(id) ||
        Math.abs(Number(q)-areas[p]*Number(mean)) > 1e-6*Math.max(1,Math.abs(Number(q)))) {
      throw Error("Invalid wall heat sample.");
    }
    seen.add(id);
    // Foundation 14 wallHeatFlux Q = sum(magSf * qp), positive into fluid.
    if (n > 0) joules[p] += Number(q)*dt;
  }
  if (seen.size !== (steps+1)*6 || !Object.values(joules).every(Number.isFinite)) throw Error("Missing wall heat samples.");
  return joules;
}

// A uniform core with geometrically expanding layers at every wall. The block
// uses explicit cell fractions. Use the same widths for storage and initial p.
function graded(mesh, dims, layers) {
  const grid = roomExchangeGrid(dims, mesh.counts, layers);
  if ("refused" in grid) throw Error(grid.refused);
  const { counts } = grid;
  const zones = [];
  const widths = dims.map((length,i) => {
    const core = mesh.counts[i];
    if (!layers) return Array(core).fill(length/core);
    const t = Math.min(length/6, length/core, 0.12);
    const ratio = layers === 4 ? 2 : 1.6;
    const wall = Array.from({length:layers},(_,j) => t*ratio**j*(ratio-1)/(ratio**layers-1));
    const expansion = ratio**(layers-1);
    zones.push(`((${t} ${layers} ${expansion}) (${length-2*t} ${core} 1) (${t} ${layers} ${1/expansion}))`);
    return [...wall,...Array(core).fill((length-2*t)/core),...wall.reverse()];
  });
  let blockMeshDict = mesh.blockMeshDict;
  if (layers) {
    const original = "("+mesh.counts.join(" ")+") simpleGrading (1 1 1)";
    if (!blockMeshDict.includes(original)) throw Error("Unknown box grid.");
    blockMeshDict = blockMeshDict.replace(original,"("+counts.join(" ")+") simpleGrading ("+zones.join(" ")+")");
  }
  const volumes = [], centres = [];
  let z = 0;
  for (const dz of widths[2]) {
    for (const dy of widths[1]) for (const dx of widths[0]) {
      volumes.push(dx*dy*dz);
      centres.push(z+dz/2);
    }
    z += dz;
  }
  return { counts, volumes, centres, widths, blockMeshDict };
}

export function checkTerminals(terminals,mesh,jets,model) {
  if (terminals===undefined && jets===undefined) return;
  for (const layers of [4,6]) {
    const {widths} = graded(mesh,mesh.dimensionsM,layers);
    prepareJets(jets,compilePorts(terminals,mesh.dimensionsM,widths),widths,300,model);
  }
}

export function temperatureCells(text, cells) {
  const uniform = /\binternalField\s+uniform\s+([^;]+);/.exec(text);
  if (uniform && temperature(Number(uniform[1]))) return Array(cells).fill(Number(uniform[1]));
  const match = /\binternalField\s+nonuniform\s+List<scalar>\s+(\d+)\s*\(([^()]*)\)\s*;/.exec(text);
  const values = match?.[2].trim().split(/\s+/).map(Number);
  if (Number(match?.[1]) !== cells || values?.length !== cells || !values.every(temperature)) throw Error("Invalid air field.");
  return values;
}

/** One serial worker per room. A trial always starts from the accepted checkpoint. */
export async function thermalRoom({ dimensionsM, maxCellM, initialK, symmetry = false, layers = 0, terminals, jets, occupied, originM = [0,0,0] }, signal) {
  if (process.env.WM_PROJECT_VERSION !== "14") throw Error("Source the OpenFOAM Foundation 14 environment.");
  if (!Array.isArray(dimensionsM) || dimensionsM.length !== 3 ||
      !temperature(initialK)) throw Error("Check the room dimensions and air temperature.");
  const dims = [...dimensionsM];
  const { mesh, refused } = boxMesh({ spaceId: "air", maxCellM, maxCells: ROOM_EXCHANGE_CELL_LIMIT },[0,0,0],dims);
  if (!mesh) throw Error(refused);
  const grid = graded(mesh,dims,layers);
  const probes = occupied === undefined ? undefined : occupiedCells(occupied,grid.widths,originM,dims);
  const areas = Object.freeze(Object.fromEntries(patches.map((p,i) => [p,product(dims)/dims[faceAxis(i)]])));
  const {ports,rans,operate} = prepareJets(jets,compilePorts(terminals,dims,grid.widths),grid.widths,initialK);
  if (symmetry && ports.length) throw Error("No terminals on the reference cavity.");
  const solidAreas = {...areas};
  for (const port of ports) solidAreas[port.patch] -= port.areaM2;
  const cwd = await mkdtemp(join(tmpdir(),"mutiny-thermal-"));
  const dispose = () => rm(cwd,{recursive:true,force:true});
  const execute = async tool => (await run(tool,[],{cwd, signal, timeout:120000, maxBuffer:32*1024*1024})).stdout;
  const write = (file,data) => writeFile(join(cwd,file), data+"\n");
  const control = (start,end,dt,steps) => write("system/controlDict",header("controlDict")+
    `application foamRun; solver fluid; startFrom startTime; startTime ${start}; stopAt endTime;
    endTime ${end}; deltaT ${dt}; writeControl timeStep; writeInterval ${steps};
    writeFormat ascii; writePrecision 13; timePrecision 12; runTimeModifiable false;`);
  const slip = i => symmetry && (i === 2 || i === 3);
  try {
    for (const folder of ["constant","system","0"]) await mkdir(join(cwd,folder));
    for (const [path,data] of Object.entries(properties(initialK,grid.counts.reduceRight((a,n) => a*n+Math.floor(n/2),0),rans))) await write(path,path==="system/functions" ? data+"\n"+portMonitors(ports) : data);
    await write("system/blockMeshDict",grid.blockMeshDict.replaceAll("type patch;", "type wall;"));
    await control(0,1,1,1);
    await execute("blockMesh");
    if (ports.length) {
      await write("system/createPatchDict",header("createPatchDict")+portDictionary(ports));
      await execute("createPatch");
    }
    await write("0/U",field("U","velocity","(0 0 0)",boundaries((_,i) => slip(i) ? "type slip;" : "type noSlip;",ports,portVelocity)));
    // The fluid module derives p_rgh from p at startup. Balance gravity at each cell centre.
    const hydrostatic = grid.centres.map(z => -1.2*9.81*z);
    await write("0/p",header("p","volScalarField")+"dimensions [pressure];\n"+
      `internalField nonuniform List<scalar> ${grid.volumes.length} ( ${hydrostatic.join(" ")} );\n`+
      boundaries(() => "type calculated; value uniform 0;",ports));
    await write("0/p_rgh",field("p_rgh","pressure",0,boundaries(() => "type fixedFluxPressure; value uniform 0;",ports)));
    if (!(await execute("checkMesh")).includes("Mesh OK.")) throw Error("Invalid thermal mesh.");
  } catch (e) {
    await dispose();
    throw e;
  }

  let start = 0, airK = initialK, pending, busy = false;
  async function trial({ temperatureK, internalW, durationS, steps, hvac, transferK }) {
    if (busy) throw Error("One trial at a time.");
    pending = undefined;
    if (!Number.isSafeInteger(durationS) || durationS < 1 || durationS > 3600 ||
        !Number.isInteger(steps) || steps < 1 || steps > 2000 ||
        !Number.isFinite(internalW) || Math.abs(internalW) > 1e6 ||
        !patches.every(p => temperatureK[p] === null || temperature(temperatureK[p]))) throw Error("Check thermal boundaries.");
    const dt = durationS/steps, end = start+durationS;
    if (end > 172800) throw Error("Limit a study to 48 hours.");
    if (rans && !operate && hvac !== undefined) throw Error("A live flow cannot reuse fixed-flow jet observations.");
    const liveJet = operate?.(hvac);
    let operating = liveJet?.ports ?? operatingPorts(ports,hvac);
    if (transferK !== undefined) {
      if (rans || hvac !== undefined || !temperature(transferK) || ports.length !== 2 ||
          !ports.some(p => p.kind === "return")) throw Error("Check interzone transfer conditions.");
      operating = ports.map(p => p.kind === "supply" ? {...p,temperatureK:transferK} : p);
    }
    const bc = boundaries(p => temperatureK[p] === null ? "type zeroGradient;" :
      "type fixedValue; value uniform "+temperatureK[p]+";",operating,p => p.kind==="supply" && p.flowM3s>0
        ? "type fixedValue; value uniform "+p.temperatureK+";" : "type zeroGradient;");
    busy = true;
    try {
      // Drop rejected trials and per-substep function output, retaining only
      // the approved restart. Time directories are generated by this worker.
      for (const name of await readdir(cwd)) {
        if (Number.isFinite(Number(name)) && Number(name) !== start && name !== "0") {
          await rm(join(cwd,name),{recursive:true,force:true});
        }
      }
      await rm(join(cwd,"postProcessing"),{recursive:true,force:true});
      await control(start,end,dt,steps);
      await write("constant/fvModels",header("fvModels")+`gains { type heatSource; cellZone all; Q ${internalW}; }`);
      const file = join(cwd,String(start),"T");
      const source = start ? (await readFile(file,"utf8")).split("boundaryField")[0]+bc :
        field("T","temperature",initialK,bc);
      await writeFile(file,source);
      if (hvac !== undefined) {
        // Replace the boundary values on every retry. Preserve the exact
        // accepted interior velocity field, including on a restart.
        const replace = async (name,bc) => {
          const path = join(cwd,String(start),name);
          const parts = (await readFile(path,"utf8")).split("boundaryField");
          if (parts.length !== 2 || !bc) throw Error("Invalid air checkpoint.");
          await writeFile(path,parts[0]+bc);
        };
        await replace("U",boundaries(() => "type noSlip;",operating,portVelocity));
        if (liveJet) {
          for (const name of ["k","epsilon"]) {
            const text = liveJet.rans.files["0/"+name];
            await replace(name,text.slice(text.indexOf("boundaryField")));
          }
        }
      }
      const log = await execute("foamRun");
      if (rans) verifyRans(log);
      const series = await readFile(join(cwd,"postProcessing","heat",String(start),"wallHeatFlux.dat"),"utf8");
      const energyJ = integrateHeat(series,solidAreas,start,dt,steps);
      const ventilation = ports.length ? await terminalBudget(cwd,operating,start,dt,steps) : undefined;
      // Decimal substeps can make Foundation write 119.999999999997 for 120.
      // Require one matching endpoint and normalize its clock for the next run.
      const matches = (await readdir(cwd)).filter(n => Math.abs(Number(n)-end) < 1e-7);
      if (matches.length !== 1) throw Error("Missing or ambiguous thermal restart.");
      const checkpoint = join(cwd,matches[0]);
      const clock = await readFile(join(checkpoint,"uniform/time"),"utf8");
      const time = Number(/^value\s+([^;]+);/m.exec(clock)?.[1]);
      if (!Number.isFinite(time) || Math.abs(time-end) > 1e-7) throw Error("Incorrect thermal restart time.");
      await writeFile(join(checkpoint,"uniform/time"),clock.replace(/^value\s+[^;]+;/m,"value "+end+";")
        .replace(/^name\s+[^;]+;/m,'name "'+end+'";'));
      if (matches[0] !== String(end)) await rename(checkpoint,join(cwd,String(end)));
      const temperatures = temperatureCells(await readFile(join(cwd,String(end),"T"),"utf8"),grid.volumes.length);
      const meanK = temperatures.reduce((s,v,i) => s+v*grid.volumes[i],0)/grid.volumes.reduce((a,b) => a+b,0);
      const velocities = (rans || probes) && velocityCells(await readFile(join(cwd,String(end),"U"),"utf8"),grid.volumes.length);
      const jetValidation = liveJet ? liveJet.compare(velocities) : rans && jetComparison(ports,velocities);
      const samples = probes && sampleOccupied(probes,temperatures,velocities);
      const storageJ = product(dims)*1.2*1005*(meanK-airK);
      const residualJ = storageJ-internalW*durationS-(ventilation?.netJ ?? 0)-Object.values(energyJ).reduce((a,b) => a+b,0);
      const courant = [...log.matchAll(/Courant Number mean: .*? max: (\S+)/g)].map(m => Number(m[1]));
      if (!courant.length || !courant.every(Number.isFinite)) throw Error("Missing Courant history.");
      pending = Object.freeze({start,end,meanK,energyJ,storageJ,residualJ,...(ventilation && {ventilation}),
        ...(samples && {occupied:samples}),...(jetValidation && {jetValidation}),maxCo:Math.max(...courant)});
      return pending;
    } finally {
      busy = false;
    }
  }
  function accept(result) {
    if (!pending || pending !== result || busy) throw Error("Stale trial.");
    start = pending.end;
    airK = pending.meanK;
    pending = undefined;
  }
  return { trial, accept, dispose, counts: grid.counts, areas };
}
