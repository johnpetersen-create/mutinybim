// SPDX-License-Identifier: Apache-2.0
import { connectionTypeOf, type Command } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/** Where a value was read: the document, its edition, how it was read or worked out, and the table and row. Up to 80 characters each, with no "|". */
export interface FixtureUnitSourceSpec {
  readonly document: string;
  readonly edition: string;
  readonly method: string;
  readonly table: string;
}

export interface FixtureUnitsSpec {
  /** The connection type's designator, as the project's catalog has it ("LAV"). */
  readonly connectionType: string;
  /** Water supply fixture units, with the one source they were read from. A value left out keeps what the type has, and this source isn't claimed for it. */
  readonly supply?: { readonly cold?: number; readonly hot?: number; readonly total?: number; readonly source: FixtureUnitSourceSpec };
  /** Drainage fixture units and their source. */
  readonly drainage?: { readonly dfu: number; readonly source: FixtureUnitSourceSpec };
}

export type FixtureUnitStatus = "stated" | "override" | "stale" | "not_stated";
export interface FixtureUnitReading {
  readonly status: FixtureUnitStatus;
  /** As a schedule prints it. */
  readonly text: string;
  readonly value: number | null;
  readonly source: FixtureUnitSourceSpec | null;
  /** The value the source was given for; differs from `value` when stale. */
  readonly statedFor: number | null;
}
export interface FixtureUnitSourcesReport {
  readonly rows: readonly {
    readonly id: string;
    readonly mark: string;
    readonly connectionType: string | null;
    readonly values: Readonly<Partial<Record<"wsfu_cold" | "wsfu_hot" | "wsfu_total" | "dfu", FixtureUnitReading>>>;
  }[];
  readonly counts: Readonly<Record<FixtureUnitStatus, number>>;
}

const SPEC_OPTIONS = knownOptionKeys<FixtureUnitsSpec>({ connectionType: true, supply: true, drainage: true });
const SUPPLY_OPTIONS = knownOptionKeys<NonNullable<FixtureUnitsSpec["supply"]>>({ cold: true, hot: true, total: true, source: true });
const DRAINAGE_OPTIONS = knownOptionKeys<NonNullable<FixtureUnitsSpec["drainage"]>>({ dfu: true, source: true });
const SOURCE_OPTIONS = knownOptionKeys<FixtureUnitSourceSpec>({ document: true, edition: true, method: true, table: true });

const FN = "plumbing.setFixtureUnits";

function basisText(source: FixtureUnitSourceSpec | undefined, values: Readonly<Record<string, number | undefined>>, what: string): string {
  if (source === undefined) throw new ScriptRunError(`${FN}: say where the ${what} fixture units come from (source).`);
  assertKnownOptions(source, SOURCE_OPTIONS, `${FN} source`);
  const given = Object.entries(values).filter((e): e is [string, number] => e[1] !== undefined);
  if (given.length === 0) throw new ScriptRunError(`${FN}: give at least one ${what} fixture unit value.`);
  for (const [, v] of given) if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new ScriptRunError(`${FN}: fixture units must be numbers of 0 or more.`);
  // The Plumbing add-on's field checks each part when it is saved, so its words are the ones a person reads.
  return [source.document, source.edition, source.method, source.table, given.map(([k, v]) => `${k}=${v}`).join(", ")].join(" | ");
}

/** Set a connection type's fixture units together with their source, so the source always belongs to those values. Everything else on the type is kept. */
export function setFixtureUnits(ctx: ScriptContext, spec: FixtureUnitsSpec): void {
  assertKnownOptions(spec, SPEC_OPTIONS, FN);
  const { connectionType, supply, drainage } = spec;
  if (!supply && !drainage) throw new ScriptRunError(`${FN}: give supply, drainage or both.`);
  if (supply) assertKnownOptions(supply, SUPPLY_OPTIONS, `${FN} supply`);
  if (drainage) assertKnownOptions(drainage, DRAINAGE_OPTIONS, `${FN} drainage`);
  const slice = sliceOf(ctx);
  if (slice && !sliceHoldsAll(slice, "service_catalog")) throw new ScriptRunError(`${FN}: include service_catalog in reads.kinds.`);
  const entry = onWorking(ctx, FN, (model) => connectionTypeOf(model.elements, connectionType));
  if (!entry) throw new ScriptRunError(`${FN}: this project has no connection type "${connectionType}". Save it first.`);
  const { type: _type, quantities: held = {}, ...rest } = entry;
  const water = supply ? { wsfu_cold: supply.cold, wsfu_hot: supply.hot, wsfu_total: supply.total } : {};
  const drain = drainage ? { dfu: drainage.dfu } : {};
  const quantities = { ...held, ...Object.fromEntries(Object.entries({ ...water, ...drain }).filter(([, v]) => v !== undefined)) };
  ctx.edit({
    type: "save_connection_type",
    entry: {
      ...rest, quantities,
      ...(supply ? { supplyUnitBasis: basisText(supply.source, water, "water supply") } : {}),
      ...(drainage ? { drainageUnitBasis: basisText(drainage.source, drain, "drainage") } : {}),
    },
  } as Command);
}

/** Every fixture's fixture units and where each comes from, as the schedule's source columns print them. Read only. */
export function fixtureUnitSources(ctx: ScriptContext, fixtures?: ReadonlyArray<string | PlacedPart>): FixtureUnitSourcesReport {
  const answer = ctx.read<FixtureUnitSourcesReport | { readonly refused: string }>("plumbing.fixture_unit_sources", fixtures ? { fixture_ids: fixtures.map((f) => (typeof f === "string" ? f : f.id)) } : {});
  if ("refused" in answer) throw new ScriptRunError(`plumbing.fixtureUnitSources: ${answer.refused}`);
  return answer;
}
