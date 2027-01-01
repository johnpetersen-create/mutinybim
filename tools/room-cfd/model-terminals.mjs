// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { roomTerminals } from "../../packages/bim-pack-mechanical/src/airflow/room-terminals.ts";
import { terminalSpec } from "./terminal-ports.mjs";

// The protected case supplies the effective rectangle in increasing tangential axis order.
// A connector or the gross area of a drawn plate cannot establish free area.
const width = z.number().positive();
export const modelTerminalSpec = z.array(z.strictObject({
  id:z.string().min(1).max(128),clearSizeM:z.tuple([width,width]),
  temperatureK:z.number().min(260).max(340).optional(),
})).min(2).max(24);

export function modelPorts(model,spaceId,input) {
  const settings = modelTerminalSpec.parse(input);
  const byId = new Map(settings.map(row=>[row.id,row]));
  const {mapping,refused} = roomTerminals(model,spaceId);
  if (!mapping || mapping.issues.length) throw Error(refused ?? mapping.issues.join(" "));
  if (settings.length!==byId.size || settings.length!==mapping.faces.length) {
    throw Error("Confirm the clear size of every model terminal exactly once.");
  }
  const terminals = terminalSpec.parse(mapping.faces.map(({id,kind,patch,fromM,toM,flowM3s}) => {
    const row = byId.get(id);
    if (!row || id.trim()!==id || (kind==="supply")!==(row.temperatureK!==undefined)) {
      throw Error("Match every model terminal ID and supply temperatures only for inlets.");
    }
    if (row.clearSizeM.some((size,i)=>size>toM[i]-fromM[i]+1e-9)) {
      throw Error("Keep the effective opening within the terminal plate.");
    }
    const corner = sign => fromM.map((a,i)=>(a+toM[i]+sign*row.clearSizeM[i])/2);
    return {id,kind,patch,fromM:corner(-1),toM:corner(1),flowM3s,
      ...(kind==="supply" && {temperatureK:row.temperatureK})};
  }));
  return {terminals,faces:mapping.faces};
}
