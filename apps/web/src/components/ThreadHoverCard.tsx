import type { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type { ComponentProps, ReactNode } from "react";
import { TooltipPopup, TooltipProvider } from "./ui/tooltip";
import { cn } from "~/lib/utils";

// Base UI closes a hovered tooltip on mouseover of a tooltip trigger nested inside its trigger.
export function keepThreadHoverCardOverAction(
  open: boolean,
  details: TooltipPrimitive.Root.ChangeEventDetails,
) {
  if (!open && details.reason === "trigger-hover" && details.event.type === "mouseover") {
    details.cancel();
  }
}

// A delay group keeps one tooltip open, so action tooltips need a group apart from the card's.
export function ThreadHoverCardActions({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider delay={150} closeDelay={0} timeout={400}>
      {children}
    </TooltipProvider>
  );
}

export function ThreadHoverCardPopup({ className, ...props }: ComponentProps<typeof TooltipPopup>) {
  return (
    <TooltipPopup
      {...props}
      variant="glass"
      className={cn("max-w-80 text-left whitespace-normal", className)}
    />
  );
}

export function ThreadHoverCard({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 max-w-80 flex-col gap-2 px-1 py-2">
      <div className="min-w-0 truncate text-xs leading-tight font-medium text-foreground">
        {title}
      </div>
      <div className="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">{children}</div>
      {footer}
    </div>
  );
}
