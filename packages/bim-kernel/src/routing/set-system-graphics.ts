import { finish, refuse, type AuthoredWrite, type ExecuteResult } from "../command-core";
import { TrackedReader, requireKind } from "../model";
import { draftElements } from "../store";
import { VIEW_SCHEMATIC_DETAIL_FEATURE } from "../categories/types";
import { peerReads } from "../elements/feature";
import type { MepSystem } from "./types";
import { asElementId, type ModelState } from "../types";
import { SYSTEM_LINE_PATTERNS, SYSTEM_LINE_WEIGHTS, SYSTEM_PATTERN_LABEL, SYSTEM_WEIGHT_LABEL, SYSTEM_HEX, systemStyle, type SystemGraphics, type SystemGraphicsCommand } from "./system-graphics";

function pick<T>(next: T | null | undefined, prior: T | undefined): T | undefined {
  return next === undefined ? prior : (next ?? undefined);
}

export function executeSystemGraphicsCommand(model: ModelState, cmd: SystemGraphicsCommand): ExecuteResult {
  const reader = new TrackedReader(model);
  const system = requireKind(reader.get(asElementId(cmd.systemId)), "mep_system");
  if (cmd.colour === undefined && cmd.pattern === undefined && cmd.weight === undefined && cmd.lineCode === undefined) refuse("invalid_value", `Say what to change on ${system.name}: its colour, line pattern or line weight`, [system.id]);
  const given = typeof cmd.colour === "string" ? cmd.colour.trim().toLowerCase() : cmd.colour;
  if (typeof given === "string" && !SYSTEM_HEX.test(given)) refuse("invalid_value", `${cmd.colour} isn't a colour; give it as #rrggbb (#1f6fd1)`, [system.id]);
  if (cmd.pattern && !SYSTEM_LINE_PATTERNS.includes(cmd.pattern)) refuse("invalid_value", `${cmd.pattern} isn't a line pattern; use ${SYSTEM_LINE_PATTERNS.join(", ")}`, [system.id]);
  if (cmd.weight && !SYSTEM_LINE_WEIGHTS.includes(cmd.weight)) refuse("invalid_value", `${cmd.weight} isn't a line weight; use ${SYSTEM_LINE_WEIGHTS.join(", ")}`, [system.id]);
  if (cmd.lineCode !== undefined && !peerReads(VIEW_SCHEMATIC_DETAIL_FEATURE)) refuse("invalid_value", "Inline service codes can't be saved yet: the model server this model is open on is an older version. Try again once it is updated.", [system.id]);
  const givenCode = typeof cmd.lineCode === "string" ? cmd.lineCode.trim() : cmd.lineCode;
  if (typeof givenCode === "string" && givenCode.length > 12) refuse("invalid_value", `Line code "${givenCode}" is too long (at most 12 characters)`, [system.id]);
  const prior = system.graphics ?? {};
  const colour = pick(given, prior.colour);
  const pattern = pick(cmd.pattern, prior.pattern);
  const weight = pick(cmd.weight, prior.weight);
  const lineCode = pick(givenCode, prior.lineCode);
  const graphics: SystemGraphics = { ...(colour ? { colour } : {}), ...(pattern ? { pattern } : {}), ...(weight ? { weight } : {}), ...(lineCode !== undefined ? { lineCode } : {}) };
  const { graphics: _old, ...base } = system;
  const next: MepSystem = { ...base, ...(Object.keys(graphics).length > 0 ? { graphics } : {}) };
  const working = draftElements(model.elements);
  working[system.id] = next;
  const style = systemStyle(next);
  const said: string[] = [];
  if (cmd.colour !== undefined) said.push(cmd.colour === null ? "its standard colour" : `colour ${style.colour}`);
  if (cmd.pattern !== undefined) said.push(`${SYSTEM_PATTERN_LABEL[style.pattern].toLowerCase()} lines${cmd.pattern === null ? " (standard)" : ""}`);
  if (cmd.weight !== undefined) said.push(cmd.weight === null ? "standard line weight" : `${SYSTEM_WEIGHT_LABEL[cmd.weight].toLowerCase()} lines`);
  if (cmd.lineCode !== undefined) said.push(cmd.lineCode === null ? "its standard line code" : givenCode === "" ? "no inline code" : `line code "${givenCode}"`);
  const authored: AuthoredWrite[] = [{ elementId: system.id, field: "graphics", value: `${style.colour}|${style.pattern}|${style.weight ?? ""}${lineCode !== undefined ? `|${lineCode}` : ""}` }];
  return finish(reader, working, [system.id], authored, () => [], { summary: [`${system.name} now draws with ${said.join(", ")} in 3D, plans and print`] });
}
