import { IconPin, IconPinnedFilled, IconRestore, IconX } from "@tabler/icons-react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { type ReactNode, useState } from "react";
import { type ModuleId, parseLayout, type Surface } from "../../../../shared/contextual-ui";
import { motionTransition, tween } from "../../lib/motion";
import { usePortuguese } from "../../lib/uiLocale";
import { type Preferences, readPreferences, selectModules } from "./modulePreferences";

export type ContextModule<S extends Surface> = {
  id: ModuleId<S>;
  icon: ReactNode;
  title: string;
  source: string;
  body: ReactNode;
};

type Props<S extends Surface> = {
  surface: S;
  scope: string;
  items: ContextModule<NoInfer<S>>[];
  layout?: unknown;
};

export function ContextModules<S extends Surface>(props: Props<S>) {
  if (!props.items.length) return null;
  const storageKey = `praxis.modules.v1.${props.surface}.${props.scope}`;
  // Remount preferences on a scope change before painting the new workspace.
  return <ModuleGroup key={storageKey} storageKey={storageKey} {...props} />;
}

function ModuleGroup<S extends Surface>({
  surface,
  items,
  layout,
  storageKey,
}: Props<S> & { storageKey: string }) {
  const pt = usePortuguese();
  const reduced = useReducedMotion();
  const [prefs, setPrefs] = useState(() => readPreferences(surface, storageKey));
  const suggested = layout ? parseLayout(surface, layout)?.blocks : undefined;
  const shown = selectModules(items, prefs, suggested);
  function save(next: Preferences) {
    setPrefs(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* session only */
    }
  }
  const control =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus-ring";
  return (
    <div
      className="grid min-w-0 gap-2"
      data-context-surface={surface}
      style={
        surface === "chat"
          ? { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 21rem), 1fr))" }
          : undefined
      }
    >
      <AnimatePresence initial={false}>
        {shown.map(({ id, icon, title, source, body }) => {
          const pinned = prefs.pinned === id;
          const pin = pinned ? (pt ? "Desafixar" : "Unpin") : pt ? "Fixar" : "Pin";
          const hide = pt ? "Ocultar" : "Hide";
          return (
            <m.section
              key={id}
              data-context-module={id}
              data-layout-origin={pinned ? "pinned" : suggested?.includes(id) ? "model" : "local"}
              aria-label={title}
              className="min-w-0 rounded-xl border border-hairline bg-surface px-3 py-2 text-fg text-xs"
              layout={reduced ? false : "position"}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={motionTransition(tween(), reduced)}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-accent" aria-hidden>
                  {icon}
                </span>
                <span className="min-w-0 truncate font-medium" title={title}>
                  {title}
                </span>
                <div className="ml-auto flex shrink-0">
                  {items.length > 1 || pinned ? (
                    <button
                      className={control}
                      type="button"
                      title={pin}
                      aria-label={`${pin} · ${title}`}
                      aria-pressed={pinned}
                      onClick={() =>
                        save(pinned ? { hidden: prefs.hidden } : { ...prefs, pinned: id })
                      }
                    >
                      {pinned ? (
                        <IconPinnedFilled size={15} className="text-accent" />
                      ) : (
                        <IconPin size={15} />
                      )}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={control}
                    title={hide}
                    aria-label={`${hide} · ${title}`}
                    onClick={() =>
                      save({
                        ...(prefs.pinned && !pinned ? { pinned: prefs.pinned } : {}),
                        hidden: [...prefs.hidden, id],
                      })
                    }
                  >
                    <IconX size={14} />
                  </button>
                </div>
              </div>
              <div className="mt-1 min-w-0 wrap-anywhere">{body}</div>
              <div className="mt-1.5 truncate text-2xs text-fg-muted" title={source}>
                {source}
              </div>
            </m.section>
          );
        })}
      </AnimatePresence>
      {items.some((item) => prefs.hidden.includes(item.id)) ? (
        <button
          type="button"
          className="col-span-full inline-flex items-center gap-1 justify-self-end rounded-md px-1 py-0.5 text-2xs text-fg-muted hover:text-fg"
          onClick={() => save({ ...prefs, hidden: [] })}
        >
          <IconRestore size={13} />
          {pt ? "Restaurar módulos" : "Restore modules"}
        </button>
      ) : null}
    </div>
  );
}
