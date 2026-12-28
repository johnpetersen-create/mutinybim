import * as React from "react";
import { Slot } from "radix-ui";
import type { VariantProps } from "class-variance-authority";
import { buttonVariants } from "./button";
import { cn } from "./cn";

/**
 * A button that opens a small panel of links and buttons. The browser opens
 * it (`details`), so it also works on server-rendered pages without React.
 * Opening one closes the others on the page.
 */
export function Menu({ className, ...props }: React.ComponentProps<"details">) {
  return <details data-slot="menu" name="menu" className={cn("relative", className)} {...props} />;
}

export function MenuTrigger({ className, variant = "ghost", size, ...props }: React.ComponentProps<"summary"> & VariantProps<typeof buttonVariants>) {
  return <summary data-slot="menu-trigger" className={cn(buttonVariants({ variant, size }), "cursor-pointer list-none [&::-webkit-details-marker]:hidden", className)} {...props} />;
}

export function MenuPanel({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="menu-panel" className={cn("absolute right-0 top-full z-20 mt-1 flex w-56 flex-col rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) p-1 text-(--mutiny-text) shadow-md", className)} {...props} />;
}

const item = "flex min-h-8 w-full cursor-pointer list-none items-center gap-2 rounded-(--mutiny-radius) px-2.5 text-left text-sm outline-none transition-colors hover:bg-(--mutiny-subtle) focus-visible:ring-2 focus-visible:ring-(--mutiny-focus-ring) [&::-webkit-details-marker]:hidden";

export function MenuItem({ className, asChild = false, destructive = false, ...props }: React.ComponentProps<"button"> & { asChild?: boolean; destructive?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return <Comp data-slot="menu-item" className={cn(item, destructive && "text-(--mutiny-danger) hover:bg-(--mutiny-danger) hover:text-(--mutiny-danger-foreground)", className)} {...props} />;
}
