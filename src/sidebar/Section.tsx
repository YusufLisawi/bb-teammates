import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/**
 * A titled, collapsible section: hairline label row in bb's section style,
 * a count, and the list beneath. Collapses to just the label.
 */
export function Section({
  label,
  count,
  collapsed,
  onToggle,
  accent,
  trailing,
  nested = false,
  children,
}: {
  /** Inside another section (Projects): drawn like a folder row, not a header. */
  nested?: boolean;
  label: string;
  count?: number;
  collapsed: boolean;
  onToggle: () => void;
  /** Tailwind text color for the small leading dot. */
  accent?: string | null;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  if (nested) {
    return (
      <section aria-label={label}>
        <div className="group/section flex h-7 items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-sidebar-accent">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            className="flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            <span className="grid size-4 shrink-0 place-items-center">
              {accent ? (
                <span className={cn("size-[7px] rounded-full", accent)} />
              ) : (
                <Icon
                  name="Pin"
                  className="size-3.5 text-subtle-foreground/80"
                />
              )}
            </span>
            <span className="truncate text-sm text-sidebar-foreground/90">
              {label}
            </span>
            {typeof count === "number" ? (
              <span className="ml-auto text-xs tabular-nums text-subtle-foreground/70">
                {count}
              </span>
            ) : null}
            <Icon
              name="ChevronRight"
              className={cn(
                "size-3 shrink-0 text-subtle-foreground/60 transition-transform duration-150",
                !collapsed && "rotate-90",
              )}
            />
          </button>
          {trailing}
        </div>
        {collapsed ? null : <div className="space-y-px pl-3">{children}</div>}
      </section>
    );
  }
  return (
    <section aria-label={label} className="mb-1">
      <div className="group/section flex h-6 items-center gap-1.5 px-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <Icon
            name="ChevronRight"
            className={cn(
              "size-3 shrink-0 text-subtle-foreground/70 transition-transform duration-150",
              !collapsed && "rotate-90",
            )}
          />
          {accent ? (
            <span className={cn("size-[6px] shrink-0 rounded-full", accent)} />
          ) : null}
          <span className="truncate text-2xs font-medium uppercase tracking-wide text-subtle-foreground/80">
            {label}
          </span>
          {typeof count === "number" ? (
            <span className="text-2xs tabular-nums text-subtle-foreground/60">
              {count}
            </span>
          ) : null}
        </button>
        {trailing}
      </div>
      {collapsed ? null : <div className="space-y-px">{children}</div>}
    </section>
  );
}
