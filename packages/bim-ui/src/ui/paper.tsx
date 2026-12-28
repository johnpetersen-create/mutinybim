import * as React from "react";
import { cn } from "./cn";

/** Text and controls inside take the ink-on-paper colors, whatever the page's scheme. */
const onPaper = [
  "[--mutiny-text:var(--mutiny-paper-text)]",
  "[--mutiny-muted:var(--mutiny-paper-muted)]",
  "[--mutiny-panel:var(--mutiny-paper)]",
  "[--mutiny-field:var(--mutiny-paper)]",
  "[--mutiny-subtle:color-mix(in_srgb,var(--mutiny-paper-text)_12%,var(--mutiny-paper))]",
  "[--mutiny-control-border:var(--mutiny-paper-muted)]",
  "[--mutiny-accent:var(--mutiny-paper-text)]",
  "[--mutiny-accent-foreground:var(--mutiny-paper)]",
  "[--mutiny-focus-ring:var(--mutiny-paper-text)]",
];

/** A sheet of paper on the page: white in light, cream in dark. */
export function Paper({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="paper" className={cn("relative isolate rounded-[calc(var(--mutiny-radius)/3)] border border-(--mutiny-border) bg-(--mutiny-paper) text-(--mutiny-text)", onPaper, className)} {...props} />;
}

/** A drawing with a white background, laid on `Paper` so its white takes the paper's color. */
export function PaperDrawing({ className, alt = "", ...props }: React.ComponentProps<"img">) {
  return <img data-slot="paper-drawing" alt={alt} className={cn("absolute inset-0 size-full object-contain mix-blend-multiply", className)} {...props} />;
}
