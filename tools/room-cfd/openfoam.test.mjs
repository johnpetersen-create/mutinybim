// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { solveBox } from "./openfoam.mjs";

const input = { spaceId: "room", originM: [0,0,2], dimensionsM: [4,3,2.5], maxCellM: 0.5, maxCells: 1000, speedMps: 0.15, iterations: 80 };
test("reject oversized jobs before spawning a solver", async () => {
  await assert.rejects(solveBox({ ...input, maxCells: 50001 }), /limits|Foundation/);
});
test("solve a 240-cell whole-face ventilation benchmark", { skip: process.env.WM_PROJECT_VERSION !== "14" }, async () => {
  const result = await solveBox(input);
  assert.deepEqual(result.counts, [8,6,5]);
  assert.equal(result.vectors.length, 240);
  assert.ok(result.initialResiduals.p < 1e-5);
  const expected = input.speedMps * 3 * 2.5;
  for (let x=0; x<8; x++) {
    const flow = result.vectors.reduce((sum,v,i) => sum + (i % 8 === x ? v[0] * 0.25 : 0),0);
    assert.ok(Math.abs(flow - expected) / expected < 0.01);
  }
});

// Replay solver output through the real process adapter without a solver install.
test("check the field and the final iteration independently", { skip: process.platform === "win32" }, async t => {
  const bin = await mkdtemp(join(tmpdir(), "room-worker-"));
  const old = { PATH: process.env.PATH, WM_PROJECT_VERSION: process.env.WM_PROJECT_VERSION };
  t.after(async () => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(bin, { recursive: true, force: true });
  });
  await writeFile(join(bin, "blockMesh"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  await writeFile(join(bin, "checkMesh"), "#!/bin/sh\necho 'Mesh OK.'\n", { mode: 0o700 });
  await writeFile(join(bin, "foamRun"), [
    "#!/bin/sh", "set -eu", "mkdir 80", 'cp "$0.field" 80/U', 'cat "$0.log"', "",
  ].join("\n"), { mode: 0o700 });
  process.env.PATH = bin + ":" + old.PATH;
  process.env.WM_PROJECT_VERSION = "14";
  const residual = name => "Solving for " + name + ", Initial residual = 1e-6, Final residual = 1e-9, No Iterations 3";
  const evidence = ["Ux", "Uy", "Uz", "p"].map(residual).join("\n");
  const replay = async (fieldText, last = evidence) => {
    await writeFile(join(bin, "foamRun.field"), "internalField " + fieldText + ";\n");
    await writeFile(join(bin, "foamRun.log"), "Time = 79\n" + evidence + "\nTime = 80\n" + last + "\n");
    return solveBox(input);
  };
  const cells = "(0.15 0 0)\n".repeat(240);
  const list = "nonuniform List<vector> 240 (" + cells + ")";
  await assert.rejects(replay(list, evidence + "\nTime = NaN"), /iteration/i);
  await assert.rejects(replay(list, evidence + "\nTime = "), /iteration/i);
  await assert.rejects(replay(list, evidence + "\nTime ="), /iteration/i);
  await assert.rejects(replay(list, evidence + "\nTime =\n80\n" + evidence), /iteration/i);
  await assert.rejects(replay(list, evidence + "\nTime = Infinity\n" + evidence), /iteration/i);
  await assert.rejects(replay(list, evidence + "\nTime = 80 foo\n" + evidence), /iteration/i);
  await assert.rejects(replay(list, evidence + "\u2028Time = NaN"), /iteration/i);
  const good = await replay(list);
  assert.equal(good.vectors.length, 240);
  assert.equal(good.initialResiduals.p, 1e-6);
  const withSummary = await replay(list, evidence + "\nExecutionTime = 0.05 s  ClockTime = 0 s");
  assert.equal(withSummary.initialResiduals.p, 1e-6);
  const later = evidence.replaceAll("1e-6", "2e-6");
  const withSeconds = await replay(list, evidence + "\nTime = 80.0 s\r\n" + later);
  assert.equal(withSeconds.initialResiduals.p, 2e-6);
  const withExponent = await replay(list, evidence + "\nTime = 8e1s\n" + later);
  assert.equal(withExponent.initialResiduals.p, 2e-6);
  const withLineSep = await replay(list, evidence + "\u2028Time = 80\u2028" + later);
  assert.equal(withLineSep.initialResiduals.p, 2e-6);
  await assert.rejects(replay(list.replace("240", "239")), /cell count/);
  await assert.rejects(replay(list, residual("p")), /Missing numerical evidence/);
  await assert.rejects(replay(list, evidence.replace("1e-9", "nan")), /Invalid numerical evidence/);
  await assert.rejects(replay(list.replace("0.15", "Infinity")), /velocity vector/);
  const flat = await replay("uniform (0.15 0 0)");
  assert.deepEqual(flat.vectors, good.vectors);
  assert.notEqual(flat.vectors[0], flat.vectors[1]);

  const request = structuredClone(input);
  const pending = solveBox(request);
  request.originM[0] = 10;
  request.dimensionsM[2] = 9;
  const snapshot = await pending;
  assert.deepEqual(snapshot.originM, input.originM);
  assert.deepEqual(snapshot.dimensionsM, input.dimensionsM);
});

test("refuse a missing geometry component before worker dispatch", async t => {
  const old = { PATH: process.env.PATH, WM_PROJECT_VERSION: process.env.WM_PROJECT_VERSION };
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.PATH = "";
  process.env.WM_PROJECT_VERSION = "14";
  for (const key of ["originM", "dimensionsM"]) {
    const request = structuredClone(input);
    request[key] = new Array(3);
    request[key][0] = 1;
    request[key][2] = 2;
    await assert.rejects(solveBox(request), /Check dimensions/);
  }
});
