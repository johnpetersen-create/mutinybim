// SPDX-License-Identifier: Apache-2.0
// Host only. Generate every case locally. Never load a caller's OpenFOAM dictionary.
import { DENSITY_KG_M3, SPECIFIC_HEAT_J_KG_K } from "./reference-air.mjs";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { ROOM_EXCHANGE_CELL_LIMIT, roomExchangeGrid } from "../../packages/bim-pack-thermal/src/airflow/room-exchange-grid.ts";
import { boxMesh } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";

import { designBoundaryRate } from "./air-steps.mjs";
import { domainGrid, wallRatio } from "./domain-grid.mjs";
import { solarSources } from "./solar.mjs";
import { domainProbes, occupiedCells, sampleOccupied } from "./occupied-sampling.mjs";
import { faceAxis, patches } from "./room-faces.mjs";
import { apertureBands, fittedCore, runApertures, wallClearance } from "./dynamic-openings.mjs";
import { compilePorts, portGeometry, operatingPorts, portDictionary, portMonitors, portVelocity, portTemperature, terminalBudget } from "./terminal-ports.mjs";
import { velocityCells } from "./openfoam.mjs";
import { reviewTurbulence, operatingRans, wallMonitor, roomRansEvidence, turbulenceSummary } from "./room-rans.mjs";
import { verifyRans } from "./jet-rans.mjs";
import { prepareJets } from "./live-jet.mjs";
import { jetComparison } from "./jet-profile.mjs";
export { patches };

const run = promisify(execFile);
const header = (object, kind="dictionary") =>
  `FoamFile { version 2.0; format ascii; class ${kind}; object ${object}; }\n`;
const temperature = v => Number.isFinite(v) && v >= 260 && v <= 340;
const product = values => values.reduce((a,b) => a*b, 1);
const pressureTolerance = 1e-10;
const pressureIterations = 1000;
// Use transient PISO on fitted angular terminal studies. At Co <= 0.5
// solve momentum and energy once per substep, with two pressure correctors
// and one non-orthogonal correction on each. Verify the timestep separately.
const correctors = 2;
const piso = {outerLoops:1,extraPasses:1};
const pimple = {outerLoops:2,extraPasses:2};
// Foundation 14 selects p_rghFinal on each outer loop's last pass. Only the
// intermediate solves can stop at a tenfold reduction in residual.
export function pressureSolvers(angled) {
  const pcg = `solver PCG; preconditioner DIC; tolerance ${pressureTolerance};`;
  return angled
    ? `p_rgh { ${pcg} maxIter ${pressureIterations}; relTol 0.1; }
      p_rghFinal { $p_rgh; relTol 0; }`
    : `"p_rgh.*" { ${pcg} relTol 0; }`;
}

// A normal process exit alone cannot establish that the pressure correctors
// converged. Check each loop independently, including restarts and retries.
export function verifyClippedPressure(log,steps,{outerLoops,extraPasses}=pimple) {
  const perLoop = correctors*(1+extraPasses);
  const perStep = outerLoops*perLoop;
  let times = 0, passes = 0;
  const rows = /^Time = |^DICPCG:\s+Solving for p_rgh, Initial residual = (\S+), Final residual = (\S+), No Iterations (\d+)$/gm;
  for (const [,before,after,iterations] of log.matchAll(rows)) {
    if (before===undefined) {
      if (passes!==times*perStep) throw Error("Incomplete pressure history.");
      times++;
      continue;
    }
    const residual = Number(after);
    passes++;
    if (passes>times*perStep || !Number.isFinite(Number(before)) || Number(before)<0 ||
        !Number.isFinite(residual) || residual<0 || Number(iterations)>=pressureIterations ||
        (passes%perLoop===0 && residual>pressureTolerance)) {
      throw Error("Invalid or unconverged pressure correction.");
    }
  }
  if (times!==steps || passes!==steps*perStep) throw Error("Incomplete pressure history.");
}
const properties = (initialK, centre, rans, angled, {outerLoops,extraPasses}) => ({
  "constant/g": header("g","uniformDimensionedVectorField")+"dimensions [acceleration]; value (0 0 -9.81);",
  "constant/momentumTransport": header("momentumTransport")+"simulationType laminar;",
  "constant/physicalProperties": header("physicalProperties")+`
    thermoType { type heRhoThermo; mixture pureMixture; transport const; thermo eConst;
      equationOfState Boussinesq; specie specie; energy sensibleInternalEnergy; }
    mixture { specie { molWeight 28.96; }
      equationOfState { rho0 ${DENSITY_KG_M3}; T0 ${initialK}; beta 0.00333333333333333; }
      thermodynamics { Cv ${SPECIFIC_HEAT_J_KG_K}; hf 0; }
      transport { mu 1.8e-5; Pr 0.71; } }`,
  "system/fvSchemes": header("fvSchemes")+`
    ddtSchemes { default Euler; }
    gradSchemes { default Gauss linear; }
    divSchemes { default Gauss linear; div(phi,U) Gauss limitedLinearV 1; div(phi,e) Gauss limitedLinear 1;
      ${rans?.divSchemes ?? ""} }
    laplacianSchemes { default Gauss linear ${angled ? "corrected" : "orthogonal"}; }
    interpolationSchemes { default linear; }
    snGradSchemes { default ${angled ? "corrected" : "orthogonal"}; }`,
  "system/fvSolution": header("fvSolution")+`
    solvers {
      ${rans?.solvers ?? ""}
      "rho.*" { solver diagonal; }
      ${pressureSolvers(angled)}
      "(U|e).*" { solver PBiCGStab; preconditioner DILU; tolerance 1e-10; relTol 0; }
    }
    PIMPLE { momentumPredictor yes; nOuterCorrectors ${outerLoops}; nCorrectors ${correctors};
      nNonOrthogonalCorrectors ${angled ? extraPasses : 0}; pRefCell ${centre}; pRefValue 0; }`,
  "system/functions": header("functions")+`
    heat { type wallHeatFlux; libs ("libfieldFunctionObjects.so");
      executeControl timeStep; writeControl timeStep; log false; }`,
  ...rans?.files,
});

function boundaries(walls,entry,ports=[],portEntry=entry) {
  return "boundaryField {\n"+walls.map((p,i) => p+" { "+entry(p,i)+" }").concat(ports.map(p => p.name+" { "+portEntry(p)+" }")).join("\n")+"\n}\n";
}

function field(name, dimensions, initial, boundary) {
  return header(name,name === "U" ? "volVectorField" : "volScalarField")+
    `dimensions [${dimensions}];\ninternalField uniform ${initial};\n`+boundary;
}

export function integrateHeat(text, areas, start, dt, steps) {
  const seen = new Set();
  const walls = Object.keys(areas);
  const joules = Object.fromEntries(walls.map(p => [p,0]));
  for (const line of text.trim().split("\n")) {
    if (line.startsWith("#") || !line.trim()) continue;
    const [time,p,min,max,q,mean,...extra] = line.trim().split(/\s+/);
    const n = Math.round((Number(time)-start)/dt);
    const id = n+"/"+p;
    if (!Object.hasOwn(areas,p) || extra.length || ![time,min,max,q,mean].every(v => Number.isFinite(Number(v))) ||
        n < 0 || n > steps || Math.abs(start+n*dt-Number(time)) > 1e-7 || seen.has(id) ||
        Math.abs(Number(q)-areas[p]*Number(mean)) > 1e-6*Math.max(1,Math.abs(Number(q)))) {
      throw Error("Invalid wall heat sample.");
    }
    seen.add(id);
    // Foundation 14 wallHeatFlux Q = sum(magSf * qp), positive into fluid.
    if (n > 0) joules[p] += Number(q)*dt;
  }
  if (seen.size !== (steps+1)*walls.length || !Object.values(joules).every(Number.isFinite)) throw Error("Missing wall heat samples.");
  if (Object.hasOwn(joules,"obstacle")) {
    if (Math.abs(joules.obstacle)>1e-6) throw Error("Unexpected heat through an insulated obstruction.");
    delete joules.obstacle;
  }
  return joules;
}

// A uniform core with geometrically expanding layers at every wall. The block
// uses explicit cell fractions. Use the same widths for storage and initial p.
function graded(mesh, dims, layers, openings, terminals, maxCellM, fitTerminals, turbulent) {
  const fit = openings || fitTerminals;
  const grid = roomExchangeGrid(dims, mesh.counts, layers);
  if ("refused" in grid) throw Error(grid.refused);
  const { counts } = grid;
  const zones = [];
  const widths = dims.map((length,i) => {
    const core = mesh.counts[i];
    if (!layers && !fit) return Array(core).fill(length/core);
    // Match the fitted-room refinement protocol on turbulent boxes. Retain
    // every physical cut and the approved cell count on both grids.
    const band = turbulent ? Math.min(length/(2*core),0.24,wallClearance(openings ?? [],terminals,i,length))
      : Math.min(length/core,0.12);
    const t = layers ? Math.min(length/6,band) : 0;
    const ratio = wallRatio(layers,turbulent);
    const wall = Array.from({length:layers},(_,j) => t*ratio**j*(ratio-1)/(ratio**layers-1));
    const expansion = ratio**(layers-1);
    if (fit) {
      const segments = fittedCore(openings ?? [],terminals,i,t,length-t,core,maxCellM);
      const coreZones = segments.map(s=>"("+s.length+" "+s.cells+" 1)").join(" ");
      zones.push(layers ? "(("+t+" "+layers+" "+expansion+") "+coreZones+" ("+t+" "+layers+" "+1/expansion+"))" : "("+coreZones+")");
      return [...wall,...segments.flatMap(s=>Array(s.cells).fill(s.length/s.cells)),...wall.reverse()];
    }
    zones.push(`((${t} ${layers} ${expansion}) (${length-2*t} ${core} 1) (${t} ${layers} ${1/expansion}))`);
    return [...wall,...Array(core).fill((length-2*t)/core),...wall.reverse()];
  });
  let blockMeshDict = mesh.blockMeshDict;
  if (layers || fit) {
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

function casePorts(terminals,openings,dims,widths) {
  const mechanical = compilePorts(terminals,dims,widths);
  if (!openings) return mechanical;
  const closed = apertureBands(openings).map(b=>({...b,flowM3s:0,kind:"exhaust"}));
  return portGeometry([...mechanical,...closed],dims,widths);
}

// A compiled interzone wall may have more thermal faces than the
// rectangular BIM shell. Reuse the original box grading and apertures.
// Only the boundary topology changes. Both review and solve use this path.
export function fittedGrid(domain,mesh,maxCellM,layers,terminals,fit,mapping,write,openings,turbulent) {
  const dims = mesh.dimensionsM;
  let box;
  if (domain.splitBox) {
    const {widths} = graded(mesh,dims,layers,openings,terminals,maxCellM,fit,turbulent);
    box = {widths,ports:casePorts(terminals,openings,dims,widths)};
  }
  return domainGrid(domain,dims,maxCellM,layers,terminals,fit,mapping,write,openings,box);
}

export function checkTerminals(terminals,mesh,jets,model,openings,maxCellM,fitTerminals,turbulent) {
  if (terminals===undefined && jets===undefined && !openings) return 0;
  let rate = 0;
  for (const layers of [4,6]) {
    const {widths} = graded(mesh,mesh.dimensionsM,layers,openings,terminals,maxCellM,fitTerminals,turbulent);
    const {ports} = prepareJets(jets,casePorts(terminals,openings,mesh.dimensionsM,widths),widths,300,model);
    rate = Math.max(rate,designBoundaryRate(ports,widths,openings));
  }
  return rate;
}

function scalarCells(text,cells,valid,error) {
  const uniform = /\binternalField\s+uniform\s+([^;\s]+)\s*;/.exec(text);
  if (uniform && valid(Number(uniform[1]))) return Array(cells).fill(Number(uniform[1]));
  const match = /\binternalField\s+nonuniform\s+List<scalar>\s+(\d+)\s*\(([^()]*)\)\s*;/.exec(text);
  const values = match?.[2].trim() ? match[2].trim().split(/\s+/).map(Number) : [];
  if (Number(match?.[1]) !== cells || values.length !== cells || !values.every(valid)) throw Error(error);
  return values;
}

export function temperatureCells(text,cells) {
  return scalarCells(text,cells,temperature,"Invalid air field.");
}

// Foundation 14 logs startup and each pre-step Courant number. At the
// interval endpoint, use the actual mass flux, local density and current
// deltaT before a restart can replace the boundary conditions or clock.
const endpointProbe = `
    endpointCo { type CourantNo; libs ("libfieldFunctionObjects.so");
      field phi; rho rho; result endpointCo;
      executeControl writeTime; writeControl writeTime; }`;

export function peakCourant(log,steps,endpoint,cells) {
  const valid = n=>Number.isFinite(n) && n>=0;
  const history = [...log.matchAll(/^Courant Number mean: .*? max: (\S+)/gm)].map(m=>Number(m[1]));
  if (history.length!==steps+1 || !history.every(valid)) throw Error("Missing Courant history.");
  let peak = Math.max(...history);
  if (endpoint!==undefined) {
    for (const value of scalarCells(endpoint,cells,valid,"Invalid Courant endpoint.")) peak = Math.max(peak,value);
  }
  return peak;
}

/** One serial worker per room. A trial always starts from the accepted checkpoint. */
export async function thermalRoom({ domain, mapping, dimensionsM, maxCellM, initialK, captureFrames, fitTerminals, symmetry = false, layers = 0, terminals, openings, jets, turbulence, occupied, originM = [0,0,0] }, signal) {
  if (process.env.WM_PROJECT_VERSION !== "14") throw Error("Source the OpenFOAM Foundation 14 environment.");
  if (!Array.isArray(dimensionsM) || dimensionsM.length !== 3 ||
      !temperature(initialK)) throw Error("Check the room dimensions and air temperature.");
  const dims = [...dimensionsM];
  const { mesh, refused } = boxMesh({ spaceId: "air", maxCellM, maxCells: ROOM_EXCHANGE_CELL_LIMIT },[0,0,0],dims);
  if (!mesh) throw Error(refused);
  if (openings && jets) throw Error("Review measured diffuser jets separately from scheduled openings.");
  if (domain && (jets || symmetry || !mapping)) throw Error("Check the irregular room study mode.");
  if (turbulence!==undefined) {
    const reviewed = reviewTurbulence(terminals,openings);
    if (jets || !fitTerminals || symmetry || !isDeepStrictEqual(turbulence,reviewed)) {
      throw Error("Check the fitted terminal turbulence review.");
    }
    // Keep the private geometry-derived values across asynchronous retries.
    turbulence = reviewed;
  }
  const grid = domain ? fittedGrid(domain,mesh,maxCellM,layers,terminals,fitTerminals,mapping,true,openings,Boolean(turbulence))
    : graded(mesh,dims,layers,openings,terminals,maxCellM,fitTerminals,Boolean(turbulence));
  const algorithm = grid.footprintM && fitTerminals && terminals?.length ? piso :
    turbulence ? {outerLoops:1,extraPasses:0} : pimple;
  const probes = occupied === undefined ? undefined : domain ? domainProbes(occupied,grid,originM,dims,true)
    : occupiedCells(occupied,grid.widths,originM,dims);
  const areas = Object.freeze(grid.areas ?? Object.fromEntries(patches.map((p,i) => [p,product(dims)/dims[faceAxis(i)]])));
  const {ports,rans:jetModel,operate} = prepareJets(jets,grid.ports ?? casePorts(terminals,openings,dims,grid.widths),grid.widths,initialK);
  if (symmetry && ports.length) throw Error("No terminals on the reference cavity.");
  const solidAreas = grid.solidAreas ?? {...areas};
  if (!domain) for (const port of ports) solidAreas[port.patch] -= port.areaM2;
  const walls = Object.keys(solidAreas);
  const rans = turbulence ? operatingRans(turbulence,ports,walls,initialK) : jetModel;
  const reference = domain ? Math.floor(grid.volumes.length/2) : grid.counts.reduceRight((a,n)=>a*n+Math.floor(n/2),0);
  const cwd = await mkdtemp(join(tmpdir(),"mutiny-thermal-"));
  const dispose = () => rm(cwd,{recursive:true,force:true});
  const execute = async tool => (await run(tool,[],{cwd, signal, timeout:120000, maxBuffer:32*1024*1024})).stdout;
  const write = (file,data) => writeFile(join(cwd,file), data+"\n");
  // Foundation keeps the cumulative step index across restarts. A new
  // adaptive step count need not divide that index. Write fields on the
  // shared physical clock while the heat and flux probes sample every step.
  const control = (start,end,dt,writeEveryS) => write("system/controlDict",header("controlDict")+
    `application foamRun; solver fluid; startFrom startTime; startTime ${start}; stopAt endTime;
    endTime ${end}; deltaT ${dt}; writeControl runTime; writeInterval ${writeEveryS};
    writeFormat ascii; writePrecision 13; timePrecision 12; runTimeModifiable false;`);
  const slip = i => symmetry && (i === 2 || i === 3);
  try {
    for (const folder of ["constant","system","0"]) await mkdir(join(cwd,folder));
    for (const [path,data] of Object.entries(properties(initialK,reference,rans,grid.footprintM,algorithm))) {
      await write(path,path==="system/functions" ? data+(domain || turbulence ? endpointProbe : "")+(turbulence ? wallMonitor : "")+"\n"+portMonitors(ports) : data);
    }
    await control(0,1,1,1);
    if (domain) {
      await mkdir(join(cwd,"constant/polyMesh"));
      for (const [name,text] of Object.entries(grid.files)) await write("constant/polyMesh/"+name,text);
    } else {
      await write("system/blockMeshDict",grid.blockMeshDict.replaceAll("type patch;", "type wall;"));
      await execute("blockMesh");
    }
    if (!domain && ports.length) {
      await write("system/createPatchDict",header("createPatchDict")+portDictionary(ports));
      await execute("createPatch");
    }
    await write("0/U",field("U","velocity","(0 0 0)",boundaries(walls,(_,i) => slip(i) ? "type slip;" : "type noSlip;",ports,portVelocity)));
    // The fluid module derives p_rgh from p at startup. Balance gravity at each cell centre.
    const hydrostatic = grid.centres.map(z => -DENSITY_KG_M3*9.81*z);
    await write("0/p",header("p","volScalarField")+"dimensions [pressure];\n"+
      `internalField nonuniform List<scalar> ${grid.volumes.length} ( ${hydrostatic.join(" ")} );\n`+
      boundaries(walls,() => "type calculated; value uniform 0;",ports));
    await write("0/p_rgh",field("p_rgh","pressure",0,boundaries(walls,() => "type fixedFluxPressure; value uniform 0;",ports)));
    if (!(await execute("checkMesh")).includes("Mesh OK.")) throw Error("Invalid thermal mesh.");
  } catch (e) {
    await dispose();
    throw e;
  }

  let start = 0, airK = initialK, pending, busy = false;
  async function trial({ temperatureK, internalW, durationS, steps, hvac, transferK, openingFlow, timeStep, solar }) {
    if (busy) throw Error("One trial at a time.");
    pending = undefined;
    if (!Number.isSafeInteger(durationS) || durationS < 1 || durationS > 3600 ||
        !Number.isInteger(steps) || steps < 1 || steps > 2000 ||
        !Number.isFinite(internalW) || Math.abs(internalW) > 1e6 ||
        !Object.keys(areas).every(p => temperatureK[p] === null || temperature(temperatureK[p]))) throw Error("Check thermal boundaries.");
    if (captureFrames !== undefined && (!Number.isSafeInteger(captureFrames) || captureFrames<1 ||
        captureFrames>32 || steps%captureFrames || grid.volumes.length*captureFrames>500000)) {
      throw Error("Invalid room playback cadence.");
    }
    const dt = durationS/steps, end = start+durationS;
    if (end > 172800) throw Error("Limit a study to 48 hours.");
    if (turbulence && hvac===undefined) throw Error("Turbulent room studies require live HVAC.");
    if (jetModel && !operate && hvac !== undefined) throw Error("A live flow cannot reuse fixed-flow jet observations.");
    const liveJet = operate?.(hvac);
    let operating = liveJet?.ports ?? operatingPorts(openings ? ports.filter(p=>!p.band) : ports,hvac);
    if (Boolean(openings)!==Boolean(openingFlow) || (openings && transferK!==undefined)) {
      throw Error("Check opening conditions for this interval.");
    }
    if (openings) operating = runApertures([...operating,...ports.filter(p=>p.band)],openingFlow);
    if (transferK !== undefined) {
      if (rans || hvac !== undefined || !temperature(transferK) || ports.length !== 2 ||
          !ports.some(p => p.kind === "return")) throw Error("Check interzone transfer conditions.");
      operating = ports.map(p => p.kind === "supply" ? {...p,temperatureK:transferK} : p);
    }
    const glass = solarSources(solar,openings,operating);
    timeStep?.before(operating,grid.widths);
    const bc = boundaries(walls,p => p==="obstacle" || temperatureK[p] === null ? "type zeroGradient;" :
      "type fixedValue; value uniform "+temperatureK[p]+";",operating,portTemperature);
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
      await control(start,end,dt,durationS/(captureFrames ?? 1));
      await write("constant/fvModels",header("fvModels")+`gains { type heatSource; cellZone all; Q ${internalW}; }`+glass);
      const file = join(cwd,String(start),"T");
      const source = start ? (await readFile(file,"utf8")).split("boundaryField")[0]+bc :
        field("T","temperature",initialK,bc);
      await writeFile(file,source);
      if (hvac !== undefined || openings) {
        // Replace the boundary values on every retry. Preserve the exact
        // accepted interior velocity field, including on a restart.
        const replace = async (name,bc) => {
          const path = join(cwd,String(start),name);
          const parts = (await readFile(path,"utf8")).split("boundaryField");
          if (parts.length !== 2 || !bc) throw Error("Invalid air checkpoint.");
          await writeFile(path,parts[0]+bc);
        };
        await replace("U",boundaries(walls,() => "type noSlip;",operating,portVelocity));
        const active = turbulence ? operatingRans(turbulence,operating,walls,initialK) : liveJet?.rans;
        if (active) {
          for (const name of ["k","epsilon"]) {
            const text = active.files["0/"+name];
            await replace(name,text.slice(text.indexOf("boundaryField")));
          }
        }
      }
      const log = await execute("foamRun");
      if (grid.footprintM || turbulence) verifyClippedPressure(log,steps,algorithm);
      if (jetModel) verifyRans(log);
      const wallYPlus = turbulence && roomRansEvidence(log,steps,walls);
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
      const jetValidation = liveJet ? liveJet.compare(velocities) : jetModel && jetComparison(ports,velocities);
      const positiveField = async name=>scalarCells(await readFile(join(cwd,String(end),name),"utf8"),
        grid.volumes.length,v=>Number.isFinite(v) && v>0,"Invalid turbulent "+name+" field.");
      const transport = turbulence && turbulenceSummary(grid.volumes,velocities,
        await positiveField("k"),await positiveField("epsilon"),wallYPlus);
      const samples = probes && sampleOccupied(probes,temperatures,velocities);
      const storageJ = (grid.airVolumeM3 ?? product(dims))*DENSITY_KG_M3*SPECIFIC_HEAT_J_KG_K*(meanK-airK);
      const residualJ = storageJ-(internalW+(solar?.windowW ?? 0))*durationS-(ventilation?.netJ ?? 0)-Object.values(energyJ).reduce((a,b) => a+b,0);
      const endpoint = domain || turbulence ? await readFile(join(cwd,String(end),"endpointCo"),"utf8") : undefined;
      const maxCo = peakCourant(log,steps,endpoint,grid.volumes.length);
      timeStep?.measured(maxCo);
      pending = Object.freeze({start,end,meanK,energyJ,storageJ,residualJ,...(ventilation && {ventilation}),
        ...(transport && {turbulence:transport}),...(openingFlow && {openings:openingFlow}),...(samples && {occupied:samples}),...(jetValidation && {jetValidation}),maxCo});
      return pending;
    } finally {
      busy = false;
    }
  }
  // Read only after a trial converges and before moving the restart.
  // Retries erase all trial directories, including intermediate samples.
  async function capture(result) {
    if (!pending || result!==pending || !captureFrames || busy) throw Error("No current playback trial.");
    busy = true;
    try {
      const names = await readdir(cwd);
      const frames = [];
      for (let i=1;i<=captureFrames;i++) {
        signal?.throwIfAborted();
        const endS = start+(result.end-start)*i/captureFrames;
        const matches = names.filter(n=>Math.abs(Number(n)-endS)<1e-7);
        if (matches.length!==1) throw Error("Missing or ambiguous field sample.");
        const dir = join(cwd,matches[0]);
        const clock = await readFile(join(dir,"uniform/time"),"utf8");
        const time = Number(/^value\s+([^;]+);/m.exec(clock)?.[1]);
        if (!Number.isFinite(time) || Math.abs(time-endS)>1e-7) throw Error("Field sample time differs.");
        frames.push({endS,
          temperaturesK:temperatureCells(await readFile(join(dir,"T"),"utf8"),grid.volumes.length),
          velocitiesMps:velocityCells(await readFile(join(dir,"U"),"utf8"),grid.volumes.length)});
      }
      return frames;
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
  return { trial, accept, dispose, counts: grid.counts, areas, ...(captureFrames && {capture, widths:structuredClone(grid.widths),
    ...(domain && !domain.splitBox && {activeCells:grid.activeCells})}) };
}
