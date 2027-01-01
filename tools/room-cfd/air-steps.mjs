// SPDX-License-Identifier: Apache-2.0
// Host policy. The operator approves limits, never executable solver settings.
import { apertureFlow } from "./dynamic-openings.mjs";
import { faceAxis, patches } from "./room-faces.mjs";

const targetCo = 0.4;
export const maxCo = 0.5;
const baseLimit = 1000;
const trials = 12;
const timeoutMs = 300000;

// Foundation's cell Courant number uses flux, volume and deltaT. Estimate
// the normal crossing rate at the actual boundary, including active jets
// and pressure-driven bands. Interior peaks still require measured checks.
function crossingRate(port,widths,normalSpeed) {
  const i = patches.indexOf(port.patch);
  const axis = faceAxis(i);
  // Recesses and bevels need the actual adjacent prism volume / face
  // area. There is no Cartesian end layer normal to a diagonal jamb.
  const depth = port.normalDepthM ?? widths[axis]?.at(i%2 ? -1 : 0);
  const speed = normalSpeed ?? (port.normal ? Math.hypot(...port.velocityMps) : Math.abs(port.velocityMps[axis]));
  if (i<0 || !(depth>0) || !Number.isFinite(speed/depth)) throw Error("Check the boundary speed and first cell width.");
  return speed/depth;
}

export function boundaryRate(ports,widths) {
  return ports.reduce((peak,p)=>Math.max(peak,crossingRate(p,widths)),0);
}

// Screen every scheduled interval on both grids at the orifice model's
// reference temperature. This estimate cannot approve or reject an operating
// point. The coupled trial always uses the actual live air temperature.
export function designBoundaryRate(ports,widths,openings) {
  let peak = boundaryRate(ports,widths);
  if (openings) {
    const bands = ports.filter(p=>p.band);
    if (bands.length!==2*openings.length) throw Error("Check the opening bands.");
    for (let i=0;i<openings[0].schedule.length;i++) {
      const flow = apertureFlow(openings,i,300);
      for (const [j,p] of bands.entries()) {
        if (flow.ports[j].id!==p.id) throw Error("Opening identity changed.");
        const speed = Math.abs(flow.ports[j].intoRoomM3s)/p.areaM2;
        peak = Math.max(peak,crossingRate(p,widths,speed));
      }
    }
  }
  return peak;
}

function cadence(frames,standalone) {
  const increment = standalone || frames%2 ? frames : frames/2;
  return {increment,ceiling:Math.floor(baseLimit/increment)*increment};
}

export function timeReview(spec,nominalRate,timestep,fitted=false) {
  const frequency = Object.values(timestep ?? {})[0]?.number_of_timesteps_per_hour;
  const estimate = Number.isInteger(frequency) && frequency>0 && frequency<=60
    ? nominalRate*3600/frequency/spec.substeps : undefined;
  const {ceiling} = cadence(spec.playbackFrames ?? 1,false);
  // If a fitted design already exceeds the target at the requested
  // count, reserve the full reviewed resolution from the outset. A late
  // increase on the fine grid otherwise invalidates the whole coarse run.
  const initialBaseSteps = fitted && estimate>targetCo ? ceiling : spec.substeps;
  return {
    initialBaseSteps,requested:spec.substeps,targetCo,maxCo,baseLimit:ceiling,refinedLimit:ceiling*2,
    trialsPerInterval:trials,secondsPerInterval:timeoutMs/1000,
    ...(estimate!==undefined && {nominalBoundaryCo:estimate,
      nominalAboveLimit:estimate*spec.substeps>ceiling*maxCo}),
    policy:(spec.withOpenings ? "Estimate uses design terminal flows and all opening schedules at 300 K room air. " : "")+
      (initialBaseSteps>spec.substeps ? "Start both grids at "+initialBaseSteps+" steps per interval for the estimated flow. " : "")+
      "Increase air steps only. Recheck operating flows and measured Courant numbers. "+
      "Retries share the trial and time budgets. Match both meshes and double the final count. "+
      "Withhold results if stability or convergence cannot be verified.",
  };
}

export class AirStepError extends Error {}

// The same interval has one base count on both wall grids. The final run
// doubles it. A later increase invalidates earlier runs at a different count.
// Charge retries and repeated prefixes to the original budgets for each grid.
export function airSchedule(spec,frames = spec.playbackFrames ?? 1,standalone=false,initial=spec.substeps) {
  const {substeps,intervals} = spec;
  if (!Number.isInteger(substeps) || substeps<1 || substeps>baseLimit ||
      !Number.isInteger(frames) || frames<1 || frames>32 || ((standalone ? 1 : 2)*substeps)%frames ||
      !Number.isInteger(intervals) || intervals<1 || intervals>48) throw Error("Check the approved air steps and playback cadence.");
  const {increment,ceiling} = cadence(frames,standalone);
  if (!Number.isInteger(initial) || initial<substeps || initial>ceiling || initial%increment) throw Error("Invalid starting air step count.");
  const clocks = Array.from({length:intervals},()=>({
    count:initial, adjustments:[], budgets:Array.from({length:3},()=>({attempts:0,remaining:timeoutMs})),
  }));
  const factor = stage => stage===2 ? 2 : 1;

  function interval(index,stage,durationS) {
    const clock = clocks[index];
    const budget = clock.budgets[stage];
    const multiplier = factor(stage);
    const steps = () => multiplier*clock.count;
    let retry,stepLimit;
    const check = (source,peak) => {
      if (!(Number.isFinite(peak) && peak>=0)) throw new AirStepError("Check the air Courant number.");
      if (peak<=maxCo) return;
      const minimum = Math.ceil(clock.count*peak/maxCo);
      if (minimum>ceiling) {
        if (Number.isSafeInteger(minimum)) stepLimit = {minimum,ceiling};
        throw new AirStepError("The "+source+" Courant number "+peak+" indicates at least "+minimum+
          " base steps. The reviewed limit with this playback cadence is "+ceiling+". No coupled result.");
      }
      const next = Math.min(ceiling,Math.ceil(clock.count*peak/targetCo/increment)*increment);
      clock.adjustments.push({source,stage,peak,from:clock.count,to:next});
      clock.count = next;
      retry = true;
      throw new AirStepError("Repeat the interval from its accepted checkpoint.");
    };
    return {
      steps,
      before(ports,widths) {
        budget.attempts++;
        check("boundary",boundaryRate(ports,widths)*durationS/steps());
      },
      measured(peak) { check("measured",peak); },
      report:()=>({requested:substeps*multiplier,steps:steps(),deltaS:durationS/steps(),
        attempts:budget.attempts,adjustments:[...clock.adjustments],...(stepLimit && {stepLimit})}),
      async run(exchange) {
        do {
          const iterations = trials-budget.attempts;
          if (iterations<2 || budget.remaining<1) {
            return {mode:"one-way",failureCode:budget.remaining<1 ? "interval-timeout" : "trial-limit",
              reason:"Adaptive air steps exhausted the approved interval budget."};
          }
          retry = false;
          const start = performance.now();
          const result = await exchange({iterations,timeoutMs:Math.floor(budget.remaining)});
          budget.remaining -= performance.now()-start;
          if (!retry) return result;
        } while (true);
      },
    };
  }
  return {
    interval,
    matches:(run,stage)=>run.steps.length===intervals &&
      run.steps.every((s,i)=>s.timeStep.steps===clocks[i].count*factor(stage)),
  };
}
