// SPDX-License-Identifier: Apache-2.0
/** Experimental single-step interface test for #894. Never advances either engine or
 * writes model values. Both adapters must restore their timestep checkpoint on every call.
 * Positive flux means wall to air. Heat flow to the solid has the opposite sign. */
export async function examineExchange(spec, adapters) {
  const { stepId, surfaces, iterations, relaxation, toleranceK, toleranceW, maxResidualW, timeoutMs } = spec;
  const unavailable = reason => ({ mode: "one-way", qualified: false, reason });
  if (!adapters?.trialAir || !adapters?.trialEnvelope) return unavailable("No supported surface convection replacement hook.");
  const positive = n => Number.isFinite(n) && n > 0;
  if (!stepId?.trim() || !Number.isInteger(iterations) || iterations < 2 || iterations > 100 ||
      ![relaxation,toleranceK,toleranceW,maxResidualW].every(positive) || relaxation > 1 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000 ||
      !surfaces.length || surfaces.length > 256 || surfaces.some(s => !s.id.trim() || !positive(s.areaM2) || !positive(s.temperatureK)) ||
      new Set(surfaces.map(s => s.id)).size !== surfaces.length) throw Error("Check interface faces, limits and timestep.");
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  const expires = performance.now() + timeoutMs;
  const deadline = new Promise((_,reject) => {
    timer = setTimeout(() => { controller.abort(); reject(Error("Exchange timed out.")); },timeoutMs);
  });
  const trial = async (fn,input) => {
    const r = await Promise.race([fn({ ...input, stepId },signal),deadline]);
    if (performance.now() >= expires) throw Error("Exchange timed out.");
    if (r.stepId !== stepId || r.advanced !== false || r.surfaces.length !== surfaces.length) throw Error("Inconsistent timestep checkpoint.");
    const byId = new Map(r.surfaces.map(s => [s.id,s]));
    if (surfaces.some(s => !byId.has(s.id))) throw Error("Unmatched interface faces.");
    return surfaces.map(s => byId.get(s.id));
  };
  try {
    let temperatures = surfaces.map(s => s.temperatureK);
    let previous, previousResidual;
    let weight = relaxation;
    const history = [];
    for (let i = 0; i < iterations; i++) {
      const air = await trial(adapters.trialAir,{ surfaces: surfaces.map(({id},j) => ({ id, temperatureK: temperatures[j] })) });
      const heat = air.map(({faces},j) => {
        if (!Array.isArray(faces) || !faces.length) throw Error("Invalid CFD face.");
        for (const face of faces) {
          if (!positive(face?.areaM2) || !Number.isFinite(face.toAirWm2)) throw Error("Invalid CFD face.");
        }
        const area = faces.reduce((sum,f) => sum + f.areaM2,0);
        if (Math.abs(area - surfaces[j].areaM2) > 1e-6 * surfaces[j].areaM2) throw Error("Interface area mismatch.");
        const watts = faces.reduce((sum,f) => sum + f.areaM2 * f.toAirWm2,0);
        if (!Number.isFinite(watts)) throw Error("Invalid integrated heat.");
        return watts;
      });
      const envelope = await trial(adapters.trialEnvelope,{ replaceConvection: surfaces.map(({id},j) => ({ id, toSolidW: -heat[j] })) });
      if (envelope.some(s => s.replaced !== true || !positive(s.temperatureK) || !Number.isFinite(s.appliedToSolidW))) {
        throw Error("Convection replacement was not acknowledged.");
      }
      const residualW = envelope.reduce((total,s,j) => total + Math.abs(s.appliedToSolidW + heat[j]),0);
      const deltaK = Math.max(...envelope.map((s,j) => Math.abs(s.temperatureK - temperatures[j])));
      const deltaW = previous ? Math.max(...heat.map((q,j) => Math.abs(q - previous[j]))) : null;
      if (!Number.isFinite(residualW) || (deltaW !== null && !Number.isFinite(deltaW))) throw Error("Invalid heat balance.");
      if (performance.now() >= expires) throw Error("Exchange timed out.");
      history.push({ iteration: i+1, deltaK, deltaW, residualW });
      if (deltaW !== null && deltaW <= toleranceW && deltaK <= toleranceK && residualW <= maxResidualW &&
          (!adapters.converged || adapters.converged() === true)) {
        return { mode: "interface-test", qualified: false, history, stepId, surfaces: surfaces.map(({id},j) =>
          ({ id, temperatureK: temperatures[j], toAirW: heat[j] })) };
      }
      previous = heat;
      // Bounded vector Aitken relaxation for low-inertia enclosures.
      // Only change the next guess. Convergence above always uses the
      // unrelaxed residual and independent consecutive heat measurements.
      const residual = envelope.map((s,j)=>s.temperatureK-temperatures[j]);
      if (spec.adaptiveRelaxation && previousResidual) {
        const diff = residual.map((v,j)=>v-previousResidual[j]);
        const norm2 = diff.reduce((sum,v)=>sum+v*v,0);
        if (norm2>1e-20) {
          const dot = diff.reduce((sum,v,j)=>sum+v*previousResidual[j],0);
          weight = Math.max(0.1,Math.min(1,-weight*dot/norm2));
        }
      }
      previousResidual = residual;
      temperatures = temperatures.map((v,j)=>v+weight*residual[j]);
    }
    return { ...unavailable("Iteration limit exceeded."), failureCode:"trial-limit", history };
  } catch (error) {
    if (signal.aborted || performance.now() >= expires) {
      return {...unavailable("Exchange timed out."),failureCode:"interval-timeout"};
    }
    return unavailable(String(error));
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
