import { IconLayoutSidebarRight } from "@tabler/icons-react";
import { TOOLBAR_ICON, ToolbarButton } from "../../components/ui/ToolbarButton";
import { usePortuguese } from "../../lib/uiLocale";
import type { WidthTier } from "../../lib/useWidthTier";
import { INSPECTOR_TOOLS } from "../inspector/tools";

const shortcuts = INSPECTOR_TOOLS.filter(
  (tool) => tool.value !== "browser" && tool.value !== "security",
);

/** Reserve the compact header for the title and the complete tool menu. */
export function HeaderActions({
  inspectorOpen,
  onToggleInspector,
  onSelectTool,
  activeTool,
  tier = "lg",
}: {
  inspectorOpen: boolean;
  onToggleInspector(): void;
  onSelectTool?: ((value: string) => void) | undefined;
  activeTool?: string;
  tier?: WidthTier;
}) {
  const pt = usePortuguese();
  const inspectorLabel = pt
    ? inspectorOpen
      ? "Ocultar painel direito"
      : "Mostrar painel direito"
    : inspectorOpen
      ? "Hide right sidebar"
      : "Show right sidebar";
  return (
    <div className="app-no-drag flex h-8 items-center gap-1" data-width-tier={tier}>
      {tier === "lg" && onSelectTool
        ? shortcuts.map(({ value, Icon, label, ptLabel }) => (
            <ToolbarButton
              key={value}
              active={inspectorOpen && activeTool === value}
              pressed={inspectorOpen && activeTool === value}
              label={pt ? ptLabel : label}
              onClick={() => onSelectTool(value)}
            >
              <Icon size={TOOLBAR_ICON.size} stroke={TOOLBAR_ICON.stroke} />
            </ToolbarButton>
          ))
        : null}
      <ToolbarButton active={inspectorOpen} label={inspectorLabel} onClick={onToggleInspector}>
        <IconLayoutSidebarRight size={TOOLBAR_ICON.size} stroke={TOOLBAR_ICON.stroke} />
      </ToolbarButton>
    </div>
  );
}
