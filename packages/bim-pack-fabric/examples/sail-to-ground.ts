/**
 * One made-up sail, down to the ground: change the corners, masts or stays
 * below and run it again.
 *
 *   node node_modules/tsx/dist/cli.mjs packages/bim-pack-fabric/examples/sail-to-ground.ts
 */
import { fourCornerNet, sailToGround, type SailToGroundInput } from "../src";

const sail: SailToGroundInput = {
  load_case: "Pre-tension only",
  net: fourCornerNet({
    // Two corners up, two down. That twist is what makes a sail stiff.
    corners_m: { A1: [3, 3, 4.5], A2: [-3, 3, 2.5], A3: [-3, -3, 4.5], A4: [3, -3, 2.5] },
    divisions: 6,
    q_inside_kN_per_m: 1,
    q_edge_kN_per_m: 6,
  }),
  masts: [
    { id: "M1", corner: "A1", base_m: [3.4, 3.4, 0], stays_m: [[6.5, 4.5, 0], [4.5, 6.5, 0]] },
    { id: "M2", corner: "A3", base_m: [-3.4, -3.4, 0], stays_m: [[-6.5, -4.5, 0], [-4.5, -6.5, 0]] },
  ],
  held_corners: ["A2", "A4"],
};

function show(title: string, input: SailToGroundInput): void {
  console.log(`\n${title}`);
  const result = sailToGround(input);
  if (!result.ok) {
    console.log(`  Refused. ${result.reason}`);
    return;
  }
  console.log(`  Force on the ground in kN, load case "${result.ground.load_case}", mark ${result.ground.case_mark}`);
  for (const p of result.ground.ground) console.log(`  ${p.label.padEnd(12)} ${p.force_kN.map((f) => f.toFixed(3).padStart(9)).join(" ")}`);
  console.log(`  Left over: ${result.ground.maxForceError_kN.toExponential(1)} kN`);
}

show("One sail, two masts", sail);
show("The same sail with a stay on the wrong side", {
  ...sail,
  masts: sail.masts.map((m) => (m.id === "M1" ? { ...m, stays_m: [[1, 1.4, 0], [4.5, 6.5, 0]] } : m)),
});
