// SPDX-License-Identifier: Apache-2.0
// Host-owned Foundation 14 dictionaries. No dictionary fragments from the study.
export const foamHeader = (object, kind="dictionary") =>
  `FoamFile { version 2.0; format ascii; class ${kind}; object ${object}; }\n`;

// Area-averaged room inlets include slow flows below measured diffuser
// ranges. Keep their k at least the RAS floor, including near closure.
const kMin = 1e-5;
export function inletTurbulence({ velocityMps, turbulenceIntensity, lengthScaleM },areaAverage=false) {
  if (!Array.isArray(velocityMps) || velocityMps.length !== 3 || !Array.from(velocityMps).every(Number.isFinite) ||
      !Number.isFinite(turbulenceIntensity) || turbulenceIntensity < 0.001 || turbulenceIntensity > 0.5 ||
      !Number.isFinite(lengthScaleM) || lengthScaleM < 1e-5 || lengthScaleM > 2) {
    throw Error("Check the jet velocity, turbulence intensity fraction and length scale in meters.");
  }
  const speed = Math.hypot(...velocityMps);
  if ((areaAverage!==true && speed<0.01) || speed>50) throw Error("Check the discharge speed for this turbulence model.");
  const k = Math.max(areaAverage===true ? kMin : 0,1.5*(speed*turbulenceIntensity)**2);
  return { k, epsilon: 0.09**0.75*k**1.5/lengthScaleM };
}

/** Positive low background turbulence in initially still air and any reversed outlet flow. */
export function jetRans({ supplies, returns, walls, symmetry = [], wedges = [], empty = [], areaAverage = false }) {
  const names = [...supplies.map(s => s.name),...returns,...walls,...symmetry,...wedges,...empty];
  if (!supplies.length || !returns.length || new Set(names).size !== names.length ||
      names.some(n => typeof n !== "string" || !/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(n))) {
    throw Error("Use unique, generated inlet, outlet and wall patch names.");
  }
  const inlets = supplies.map(p => p.flowM3s===0 ? null : inletTurbulence(p,areaAverage));
  const files = {
    "constant/momentumTransport": foamHeader("momentumTransport")+
      `simulationType RAS; RAS { model realizableKE; turbulence on; kMin ${kMin}; }`,
  };
  for (const [field,units,initial,wallType] of [
    ["k","turbulentKineticEnergy",1e-4,"kqRWallFunction"],
    ["epsilon","turbulentEpsilon",1e-5,"epsilonWallFunction"],
    ["nut","turbulentViscosity",0,"nutkWallFunction"],
    ["alphat","dynamicDiffusivity",0,"compressible::alphatWallFunction"],
  ]) {
    const calculated = "type calculated; value uniform 0;";
    const boundaries = [
      ...supplies.map(({name},i) => [name,!initial ? calculated : inlets[i]===null ? "type zeroGradient;" :
        "type fixedValue; value uniform "+inlets[i][field]+";"]),
      ...returns.map(n => [n,initial ? `type inletOutlet; inletValue uniform ${initial}; value uniform ${initial};` : calculated]),
      ...walls.map(n => [n,`type ${wallType}; value uniform ${initial};`]),
      ...symmetry.map(n => [n,"type zeroGradient;"]),
      ...wedges.map(n => [n,"type wedge;"]),
      ...empty.map(n => [n,"type empty;"]),
    ];
    files["0/"+field] = foamHeader(field,"volScalarField")+
      `dimensions [${units}];\ninternalField uniform ${initial};\nboundaryField {\n`+
      boundaries.map(([name,entry]) => name+" { "+entry+" }").join("\n")+"\n}\n";
  }
  return {
    files,
    divSchemes: "div(phi,k) Gauss upwind; div(phi,epsilon) Gauss upwind;",
    solvers: '"(k|epsilon).*" { solver PBiCGStab; preconditioner DILU; tolerance 1e-10; relTol 0; }',
  };
}

/** Check the actual model selection and both transport equations in the last solver step. */
export function verifyRans(log) {
  const last = log.slice(log.lastIndexOf("\nTime = "));
  // A timestep may have several correctors. A valid first solve must
  // not hide a later failed or truncated residual for the same field.
  const solved = new Set();
  for (const line of last.split("\n")) {
    const field = /Solving for (k|epsilon),/.exec(line)?.[1];
    if (!field) continue;
    const residuals = /Initial residual = ([^,]+), Final residual = ([^,]+),/.exec(line);
    if (!residuals || !residuals.slice(1).every(v => v.trim() && Number.isFinite(Number(v)) && Number(v)>=0)) {
      throw Error("Invalid realizable k-epsilon solution evidence.");
    }
    solved.add(field);
  }
  if (!/Selecting RAS turbulence model realizableKE\s*$/m.test(log) || solved.size!==2) {
    throw Error("Missing realizable k-epsilon solution evidence.");
  }
}
