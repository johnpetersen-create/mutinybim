// SPDX-License-Identifier: Apache-2.0
// Server-only bridge to an operator-installed Linux worker. Do not inherit
// web credentials, release paths, the operator key or user-supplied options.
import { fork } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import type { ModelState } from "@permitzip/bim-kernel";

import type { StudyIdentity } from "../src/contracts/room-study-intent";

export type Intent = StudyIdentity;
export interface StudyTask { model: ModelState; intent: Intent; openings?: unknown; approval?: string }
export type RunWorker = (task: StudyTask, signal: AbortSignal) => Promise<unknown>;

export function studyWorker(entry: string, extended = false): RunWorker {
  const env: NodeJS.ProcessEnv = { PYTHONDONTWRITEBYTECODE:"1" };
  if (extended) env.MUTINYBIM_ROOM_LONG_RUN = "1";
  for (const key of ["PATH","LD_LIBRARY_PATH","PYTHONPATH","WM_PROJECT_VERSION","WM_PROJECT_DIR","WM_OPTIONS",
    "FOAM_LIBBIN","FOAM_APPBIN","FOAM_ETC","FOAM_EXT_LIBBIN","FOAM_RUN","WM_PRECISION_OPTION","WM_LABEL_SIZE"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return async (task,signal)=>{
    signal.throwIfAborted();
    // A cancelled worker cannot run its own finally blocks. Give the host
    // ownership of every job's temporary EnergyPlus and OpenFOAM files.
    const scratch = await mkdtemp(resolve(tmpdir(),"mutiny-room-worker-"));
    try {
      return await new Promise<unknown>((accept,reject)=>{
        signal.throwIfAborted();
        const child = fork(entry,[],{
          cwd:resolve(dirname(entry),"../.."), execArgv:["--import","tsx"],
          detached:true, stdio:["ignore","ignore","ignore","ipc"], env:{...env,TMPDIR:scratch},
        });
        let reply: unknown;
        let failed = false;
        const stop = () => {
          failed = true;
          if (!child.pid) return;
          try { process.kill(-child.pid,"SIGKILL"); } catch { /* Already exited. */ }
        };
        signal.addEventListener("abort",stop,{once:true});
        child.once("error",stop);
        child.once("message",value=>{ reply = value; });
        child.once("close",code=>{
          signal.removeEventListener("abort",stop);
          if (code!==0 || failed || reply===undefined) {
            if (!failed) stop(); // A crashed worker may have left a native process.
            reject(Error("Room worker unavailable."));
          } else accept(reply);
        });
        try { child.send(task,err=>{ if (err) stop(); }); }
        catch { stop(); }
      });
    } finally {
      await rm(scratch,{recursive:true,force:true,maxRetries:3});
    }
  };
}
