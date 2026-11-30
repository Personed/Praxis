import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { SkillInfo } from "../../../../shared/contracts";
import {
  buildSlashMenuItems,
  clampSlashActiveIndex,
  getSlashQuery as parseSlashQuery,
  type SlashCommand,
  type SlashMenuItem,
} from "./slashMenuModel";

export type { SlashCommand } from "./slashMenuModel";
export { BUILTIN_COMMANDS, getSlashQuery } from "./slashMenuModel";

type UseComposerSlashInput = {
  value: string;
  cwd: string | undefined;
  actions: SlashActionItem[];
};

export type SlashActionItem = Omit<SlashCommand, "prefix"> & {
  kind: "action";
  key: string;
  disabled?: boolean;
  leading: ReactNode;
  run(): Promise<void>;
};

export type SlashItem = SlashMenuItem<SlashActionItem>;

export function useComposerSlash({ value, cwd, actions }: UseComposerSlashInput) {
  const slash = useMemo(() => parseSlashQuery(value), [value]);
  const slashActive = slash !== undefined;
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const loadedForCwd = useRef<string | undefined>(undefined);

  // Load skills the first time the slash menu opens for a workspace; refresh
  // when the workspace changes so newly added skills appear without a restart.
  useEffect(() => {
    if (!slashActive || !cwd) {
      return;
    }
    if (loadedForCwd.current === cwd) {
      return;
    }
    let cancelled = false;
    void window.modus.skills
      .list(cwd)
      .then((items: SkillInfo[]) => {
        if (!cancelled) {
          // Mark loaded only once a result lands, so a request cancelled by a
          // re-render is retried instead of leaving the skill list empty.
          loadedForCwd.current = cwd;
          setSkills(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSkills([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slashActive, cwd]);

  const query = slash?.query ?? "";
  const items = useMemo<SlashItem[]>(
    () =>
      buildSlashMenuItems({
        query,
        actions,
        skills: cwd ? skills : [],
      }),
    [actions, skills, query, cwd],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, []);

  // Built-in commands and actions do not need a workspace; only skills do.
  const isOpen = slashActive && items.length > 0;

  return {
    isOpen,
    query: slash?.query,
    items,
    activeIndex: clampSlashActiveIndex(activeIndex, items.length),
    setActiveIndex,
  };
}
