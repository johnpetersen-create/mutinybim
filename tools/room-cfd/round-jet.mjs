// SPDX-License-Identifier: Apache-2.0
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { velocityCells } from "./openfoam.mjs";
import { jetRans, verifyRans, foamHeader as header } from "./jet-rans.mjs";

const exec = promisify(execFile);
const diameterM = 0.1, speed = 15;
const nx = 120, nj = 5, nr = 40;
function mesh() {
  return header("blockMeshDict")+`
    scale ${diameterM};
    vertices ((0 0 0) (80 0 0)
      (0 0.5 -0.02) (80 0.5 -0.02) (0 40 -1.6) (80 40 -1.6)
      (0 0.5 0.02) (80 0.5 0.02) (0 40 1.6) (80 40 1.6));
    blocks (
      hex (0 1 3 2 0 1 7 6) (${nx} ${nj} 1) simpleGrading (20 1 1)
      hex (2 3 5 4 6 7 9 8) (${nx} ${nr} 1) simpleGrading (20 65 1)
    );
    defaultPatch { type empty; }
    boundary (
      port0 { type patch; faces ((0 2 6 0)); }
      port1 { type patch; faces ((1 3 7 1)(3 5 9 7)); }
      ambient { type patch; faces ((2 4 8 6)(4 8 9 5)); }
      front { type wedge; faces ((0 2 3 1)(2 4 5 3)); }
      back { type wedge; faces ((0 1 7 6)(6 7 9 8)); }
    );`;
}
function field(name,kind,units,initial,inlet,outlet) {
  return header(name,kind)+`
    dimensions [${units}]; internalField uniform ${initial};
    boundaryField {
      port0 { ${inlet} }
      port1 { ${outlet} }
      ambient { ${name==="p" ? "type totalPressure; p0 uniform 0; value uniform 0;" : outlet} }
      front { type wedge; }
      back { type wedge; }
      defaultFaces { type empty; }
    }`;
}

export async function roundJetBenchmark(signal) {
  if (process.env.WM_PROJECT_VERSION !== "14") throw Error("Source the OpenFOAM Foundation 14 environment.");
  const iterations = 1400;
  const rans = jetRans({
    supplies:[{name:"port0",velocityMps:[speed,0,0],turbulenceIntensity:0.05,lengthScaleM:0.07*diameterM}],
    returns:["port1","ambient"], walls:[], wedges:["front","back"], empty:["defaultFaces"],
  });
  const files = {
    ...rans.files,
    "system/blockMeshDict":mesh(),
    "system/controlDict":header("controlDict")+`
      application foamRun; solver incompressibleFluid; startFrom startTime; startTime 0;
      stopAt endTime; endTime ${iterations}; deltaT 1; writeControl timeStep;
      writeInterval 200; writeFormat ascii; writePrecision 10; runTimeModifiable false;`,
    "constant/physicalProperties":header("physicalProperties")+"viscosityModel constant; nu [0 2 -1 0 0 0 0] 1.5e-5;",
    "system/fvSchemes":header("fvSchemes")+`
      ddtSchemes { default steadyState; } gradSchemes { default Gauss linear; }
      divSchemes { default Gauss linear; div(phi,U) bounded Gauss limitedLinearV 1; ${rans.divSchemes.replaceAll("Gauss","bounded Gauss")} }
      laplacianSchemes { default Gauss linear corrected; }
      interpolationSchemes { default linear; } snGradSchemes { default corrected; }`,
    "system/fvSolution":header("fvSolution")+`
      solvers { p { solver GAMG; smoother DICGaussSeidel; tolerance 1e-8; relTol 0.01; }
        U { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-9; relTol 0.01; } ${rans.solvers} }
      SIMPLE { nNonOrthogonalCorrectors 0; }
      relaxationFactors { fields { p 0.3; } equations { U 0.7; k 0.7; epsilon 0.7; } }`,
    "0/U":field("U","volVectorField","velocity","(0 0 0)","type fixedValue; value uniform ("+speed+" 0 0);",
      "type pressureInletOutletVelocity; value uniform (0 0 0);"),
    "0/p":field("p","volScalarField","0 2 -2 0 0 0 0","0","type zeroGradient;","type fixedValue; value uniform 0;"),
  };
  const cwd = await mkdtemp(join(tmpdir(),"mutiny-jet-"));
  const run = async tool => (await exec(tool,[],{cwd,signal,timeout:240000,maxBuffer:8*1024*1024})).stdout;
  try {
    for (const folder of ["system","constant","0"]) await mkdir(join(cwd,folder));
    for (const [name,data] of Object.entries(files)) await writeFile(join(cwd,name),data+"\n");
    await run("blockMesh");
    const check = await run("checkMesh");
    if (!check.includes("Mesh OK.")) throw Error("OpenFOAM rejected the round jet mesh.");
    verifyRans(await run("foamRun"));
    const sample = async n => measureRoundJet(velocityCells(await readFile(join(cwd,String(n),"U"),"utf8"),nx*(nj+nr)));
    const before = await sample(iterations-200);
    const after = await sample(iterations);
    const drift = Math.max(Math.abs(after.decay/before.decay-1),Math.abs(after.spread/before.spread-1));
    if (!(drift<=0.05 && Math.abs(after.decay/5.8-1)<=0.2 && Math.abs(after.spread/0.094-1)<=0.2)) {
      throw Error("Round jet decay, spread or convergence check failed.");
    }
    return {...after,drift,iterations,cells:nx*(nj+nr)};
  } finally {
    await rm(cwd,{recursive:true,force:true});
  }
}

// Recover the graded cell centres in nozzle diameters, in blockMesh order.
function centres(span,count,expansion,offset=0) {
  const ratio = expansion**(1/(count-1));
  const first = expansion===1 ? span/count : span*(ratio-1)/(ratio**count-1);
  let edge = offset;
  return Array.from({length:count},(_,i) => {
    const width = first*ratio**i;
    edge += width;
    return edge-width/2;
  });
}

// Hussein, Capp and George (1994). Measure change over the self-similar region
// to cancel the virtual origin. Interpolate both x and the radial crossing.
export function measureRoundJet(vectors) {
  const x = centres(80,nx,20);
  const radius = [...centres(0.5,nj,1),...centres(39.5,nr,65,0.5)];
  const stations = [20,30,40,50,60].map(diameters => {
    const i = x.findIndex(xi => xi>=diameters);
    const f = (diameters-x[i-1])/(x[i]-x[i-1]);
    const u = radius.map((_,j) => vectors[i-1+j*nx][0]*(1-f)+vectors[i+j*nx][0]*f);
    const centreMps = u[0];
    const j = u.findIndex(v => v<=centreMps/2);
    if (!(centreMps>0 && j>0)) throw Error("Missing round jet half-width.");
    const fraction = (u[j-1]-centreMps/2)/(u[j-1]-u[j]);
    const halfWidthD = radius[j-1]+fraction*(radius[j]-radius[j-1]);
    return {diameters,centreMps,halfWidthD};
  });
  if (stations.some((s,i) => i && !(s.centreMps<stations[i-1].centreMps && s.halfWidthD>stations[i-1].halfWidthD))) {
    throw Error("Expected downstream decay and broadening.");
  }
  const first = stations[0], last = stations.at(-1);
  const dx = last.diameters-first.diameters;
  return {stations,decay:dx/(speed/last.centreMps-speed/first.centreMps),spread:(last.halfWidthD-first.halfWidthD)/dx};
}
