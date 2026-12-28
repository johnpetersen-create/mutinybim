"use client";

import { NativeSelect, NativeSelectOption } from "./components/ui/fields";
import type { ColumnAlign, ScheduleColumnDef, ScheduleSource } from "./contracts";

const CHOICES: readonly (readonly [ColumnAlign, string])[] = [
  ["center", "Centered"],
  ["left", "Left"],
  ["right", "Right"],
];

export function columnAlignWords(align: ColumnAlign): string {
  return align === "center" ? "text centered" : `text on the ${align}`;
}

/** Where a column without an alignment prints: centered, or as a typed-in table's own column says. */
function defaultAlign(source: ScheduleSource, column: ScheduleColumnDef): ColumnAlign {
  const key = "path" in column ? column.path : column.id;
  return (source.kind === "static" ? source.columns.find((c) => c.key === key)?.align : undefined) ?? "center";
}

export function printedAlign(source: ScheduleSource, column: ScheduleColumnDef): ColumnAlign {
  return column.align ?? defaultAlign(source, column);
}

/** What to store for a picked alignment: null when the column prints that way without one. */
export function alignToStore(source: ScheduleSource, column: ScheduleColumnDef, align: ColumnAlign): ColumnAlign | null {
  return align === defaultAlign(source, column) ? null : align;
}

export function withAlign(column: ScheduleColumnDef, align: ColumnAlign | null): ScheduleColumnDef {
  const { align: _was, ...rest } = column;
  return align === null ? rest : { ...rest, align };
}

/** Where a column's text sits in its cells on paper. The grid on screen doesn't change. */
export function ColumnAlignSelect({ column, value, disabled, onChange }: { readonly column: string; readonly value: ColumnAlign; readonly disabled?: boolean; readonly onChange: (align: ColumnAlign) => void }) {
  return (
    <NativeSelect
      aria-label={`Text of ${column} on paper`}
      title="Where this column's text sits in its cells on paper"
      value={value}
      disabled={disabled}
      onChange={(e) => {
        const picked = CHOICES.find(([align]) => align === e.target.value);
        if (picked) onChange(picked[0]);
      }}
    >
      {CHOICES.map(([align, words]) => (
        <NativeSelectOption key={align} value={align}>
          {words}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
