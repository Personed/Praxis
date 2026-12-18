import { IconMinus, IconSquare, IconX } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { cn } from "../../lib/cn";
import { useShellText } from "../../lib/shellText";

type WindowControlsProps = {
  className?: string | undefined;
};

export function WindowControls({ className }: WindowControlsProps) {
  const t = useShellText();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    void window.modus.window.getState().then((state: { maximized: boolean }) => {
      if (active) setMaximized(state.maximized === true);
    });
    const unsubscribe = window.modus.window.onStateChange((state: { maximized: boolean }) => {
      setMaximized(state.maximized === true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return (
    <div
      className={cn(
        "app-no-drag fixed top-0 right-0 z-[80] toolbar-row flex items-stretch text-fg-subtle",
        className,
      )}
      data-testid="window-controls"
      data-tauri-drag-region="false"
    >
      <button
        type="button"
        aria-label={t("shell.window.minimize")}
        className="grid w-[46px] place-items-center transition-colors hover:bg-hover hover:text-fg"
        onClick={() => void window.modus.window.minimize()}
      >
        <IconMinus size={14} stroke={1.8} />
      </button>
      <button
        type="button"
        aria-label={maximized ? t("shell.window.restore") : t("shell.window.maximize")}
        className="grid w-[46px] place-items-center transition-colors hover:bg-hover hover:text-fg"
        onClick={() => void window.modus.window.toggleMaximize()}
      >
        <IconSquare size={12} stroke={1.8} />
      </button>
      <button
        type="button"
        aria-label={t("shell.window.close")}
        className="grid w-[46px] place-items-center transition-colors hover:bg-danger hover:text-white"
        onClick={() => void window.modus.window.close()}
      >
        <IconX size={15} stroke={1.8} />
      </button>
    </div>
  );
}
