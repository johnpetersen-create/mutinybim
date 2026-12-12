"use client";

import * as React from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { cn } from "./cn";
import { MutinyContext } from "../mutiny-context";

// Undefined means a standalone control needs its own provider. Under an app
// provider all triggers share its timing, including after another hint closes.
const HoverDisabled = React.createContext<boolean | undefined>(undefined);

function TooltipProvider({
  delayDuration = 500,
  skipDelayDuration = 0,
  disableHoverableContent = true,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <HoverDisabled.Provider value={disableHoverableContent}>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delayDuration={delayDuration}
        skipDelayDuration={skipDelayDuration}
        disableHoverableContent={disableHoverableContent}
        {...props}
      />
    </HoverDisabled.Provider>
  );
}

function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const inherited = React.useContext(HoverDisabled);
  const root = <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
  if (inherited === undefined) return <TooltipProvider disableHoverableContent={props.disableHoverableContent}>{root}</TooltipProvider>;
  if (props.disableHoverableContent !== undefined && props.disableHoverableContent !== inherited) {
    return <HoverDisabled.Provider value={props.disableHoverableContent}>{root}</HoverDisabled.Provider>;
  }
  return root;
}

function TooltipTrigger(props: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

// Radix positions a separate div around the bubble. Leaving that div hit
// testable can still steal a click from a control underneath the hint.
function passThroughWrapper(node: HTMLDivElement | null) {
  const wrapper = node?.parentElement;
  if (wrapper?.hasAttribute("data-radix-popper-content-wrapper")) wrapper.style.pointerEvents = "none";
}

type TooltipContentProps = React.ComponentProps<typeof TooltipPrimitive.Content> & {
  /** Fullscreen surfaces can supply their own portal mount. */
  container?: HTMLElement | null;
};

function TooltipContent({ container, className, side = "bottom", sideOffset = 4, children, ...props }: TooltipContentProps) {
  const themed = React.useContext(MutinyContext)?.portalContainer;
  const passive = React.useContext(HoverDisabled);
  return (
    <TooltipPrimitive.Portal container={container ?? themed ?? undefined}>
      <TooltipPrimitive.Content
        ref={passive ? passThroughWrapper : undefined}
        data-slot="tooltip-content"
        side={side}
        sideOffset={sideOffset}
        className={cn(
          "z-[70] w-fit max-w-xs rounded-(--mutiny-radius) bg-(--mutiny-text) px-3 py-1.5 text-xs text-(--mutiny-panel) data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=closed]:hidden",
          passive && "pointer-events-none",
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="fill-(--mutiny-text)" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
