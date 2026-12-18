import { IconClock, IconEdit, IconSettings, IconUserPlus } from "@tabler/icons-react";
import { m } from "motion/react";
import { type ReactNode, useRef } from "react";
import { cn } from "../../lib/cn";
import { useShellText } from "../../lib/shellText";
import { ICON, ICON_STROKE } from "../../lib/uiDensity";
import { ModusBot } from "../ui/ModusBot";
import { NAV_RAIL_COLLAPSED_WIDTH, NavRail, NavRailReveal, useNavRail } from "../ui/NavRail";
import type { PrimaryDestination } from "./navigation-state";
import { useSidebarRefraction } from "./useSidebarRefraction";

export type AppSidebarProps = {
  active: PrimaryDestination;
  onNavigate(destination: PrimaryDestination): void;
  /** Pinned = always 278px and in the layout; unpinned = 68px rail that expands on hover. */
  pinned: boolean;
  onPinnedChange(pinned: boolean): void;
  onNewMessage(): void;
  /** Retained for callers; the action is rendered in the Projects section. */
  onOpenWorkspace?: (() => void) | undefined;
  /** Retained for callers; disclosure state is owned by the contextual list. */
  projectsExpanded?: boolean | undefined;
  onToggleProjects?: (() => void) | undefined;
  canCreateSession: boolean;
  onNewProfile?: (() => void) | undefined;
  /** Host slot for the pinned session list, before the Projects disclosure. */
  beforeProjects?: ReactNode;
  /** macOS: leave room for the traffic lights above the logo. */
  trafficLightClearance?: boolean;
  /** Contextual list (projects and chats) shown while expanded. */
  children?: ReactNode;
};

export const SIDEBAR_PINNED_KEY = "modus.sidebar.pinned";

/** Saved pin choice; with nothing saved the sidebar starts as the collapsed rail. */
export function readSidebarPinned(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_PINNED_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeSidebarPinned(pinned: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, pinned ? "true" : "false");
  } catch {
    // Storage unavailable: the choice lasts for this session only.
  }
}

/** Only the floating rail has 12px gutters. Hovering does not reflow main. */
export function appSidebarReservedWidth(pinned: boolean): number {
  return pinned ? 278 : NAV_RAIL_COLLAPSED_WIDTH + 24;
}

/**
 * The single left sidebar: one navigation rail (68px icons, 278px pinned)
 * holding the primary actions, the contextual list and Settings.
 */
export function AppSidebar({
  active,
  onNavigate,
  pinned,
  onPinnedChange,
  onNewMessage,
  canCreateSession,
  onNewProfile,
  beforeProjects,
  trafficLightClearance = false,
  children,
}: AppSidebarProps) {
  const t = useShellText();
  const slotRef = useRef<HTMLDivElement | null>(null);
  useSidebarRefraction(slotRef);
  return (
    <div
      ref={slotRef}
      className="app-sidebar-slot relative h-full shrink-0"
      data-destination={active}
      data-traffic-lights={trafficLightClearance || undefined}
      data-pinned={pinned ? "true" : "false"}
      data-shell-layer="app-sidebar"
      data-testid="app-sidebar"
      style={{ width: appSidebarReservedWidth(pinned) }}
    >
      <NavRail
        className={cn(
          "app-sidebar-rail justify-between gap-3 px-2 pb-2",
          trafficLightClearance ? "pt-10" : "pt-3",
        )}
        compactMenuLabel={t("shell.menu")}
        label="Primary navigation"
        pinned={pinned}
      >
        <span aria-hidden className="sidebar-glass-surface" />
        <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden">
          <Brand
            pinned={pinned}
            onPinnedChange={onPinnedChange}
            pinLabel={pinned ? t("shell.unpinSidebar") : t("shell.pinSidebar")}
          />
          <SidebarIconRow className="app-sidebar-primary mt-4">
            <SidebarIconAction
              disabled={!canCreateSession}
              icon={<IconEdit size={ICON.rail} stroke={ICON_STROKE.rail} />}
              label={t("shell.newMessage")}
              onSelect={onNewMessage}
            />
            {onNewProfile && active === "direct-messages" ? (
              <SidebarIconAction
                icon={<IconUserPlus size={ICON.rail} stroke={ICON_STROKE.rail} />}
                label={t("shell.newProfile")}
                onSelect={onNewProfile}
              />
            ) : null}
          </SidebarIconRow>
          <ExpandedOnly>{beforeProjects}</ExpandedOnly>
          <ContextList>{children}</ContextList>
        </div>
        <SidebarIconRow className="app-sidebar-footer pt-2">
          <SidebarIconAction
            current={active === "automations"}
            icon={<IconClock size={ICON.rail} stroke={ICON_STROKE.rail} />}
            label={t("shell.automations")}
            onSelect={() => onNavigate("automations")}
          />
          <SidebarIconAction
            current={active === "settings"}
            icon={<IconSettings size={ICON.rail} stroke={ICON_STROKE.rail} />}
            label={t("shell.settings")}
            onSelect={() => onNavigate("settings")}
          />
        </SidebarIconRow>
      </NavRail>
    </div>
  );
}

function Brand({
  pinned,
  onPinnedChange,
  pinLabel,
}: {
  pinned: boolean;
  onPinnedChange(pinned: boolean): void;
  pinLabel: string;
}) {
  const { expanded, motion } = useNavRail();
  return (
    <div className="flex h-8 shrink-0 items-center" data-testid="app-rail-brand" data-rail-brand="">
      <button
        aria-expanded={expanded}
        aria-label={pinLabel}
        aria-pressed={pinned}
        className={cn(
          "sidebar-brand-toggle flex h-8 min-w-0 items-center gap-2 rounded-md",
          "w-full justify-center",
        )}
        onClick={() => onPinnedChange(!pinned)}
        title={pinLabel}
        type="button"
      >
        <ModusBot className="size-7 shrink-0" motionScale={0.25} />
        {expanded ? (
          <NavRailReveal
            appear
            className="min-w-0 truncate text-sm font-semibold text-fg"
            motion={motion}
            visible
          >
            Praxis
          </NavRailReveal>
        ) : null}
      </button>
    </div>
  );
}

function SidebarIconRow({ className, children }: { className?: string; children: ReactNode }) {
  const { expanded } = useNavRail();
  return (
    <div className={cn("flex gap-1", expanded ? "flex-row justify-center" : "flex-col", className)}>
      {children}
    </div>
  );
}

function SidebarIconAction({
  icon,
  label,
  onSelect,
  current = false,
  disabled = false,
}: {
  icon: ReactNode;
  label: string;
  onSelect(): void;
  current?: boolean;
  disabled?: boolean;
}) {
  const { compact, collapse } = useNavRail();
  return (
    <button
      aria-current={current ? "page" : undefined}
      aria-label={label}
      className="sidebar-icon-action"
      data-current={current ? "true" : "false"}
      disabled={disabled}
      onClick={() => {
        onSelect();
        if (compact) collapse();
      }}
      title={label}
      type="button"
    >
      <span aria-hidden className="nav-rail-item-icon">
        {icon}
      </span>
    </button>
  );
}

function ExpandedOnly({ children }: { children?: ReactNode }) {
  const { expanded } = useNavRail();
  return expanded ? children : null;
}

/** The contextual list only exists while expanded; collapsed shows just the icons. */
function ContextList({ children }: { children?: ReactNode }) {
  const { expanded, motion } = useNavRail();
  if (!expanded || !children) return <div className="flex-1" />;
  return (
    <m.div
      animate={{ opacity: 1 }}
      className="mt-1 flex min-h-0 flex-1 flex-col"
      data-shell-layer="context-sidebar"
      data-testid="context-sidebar"
      initial={{ opacity: 0 }}
      transition={motion.content}
    >
      {children}
    </m.div>
  );
}
