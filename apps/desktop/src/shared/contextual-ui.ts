import { z } from "zod";

/** The host owns the components, data and callbacks. A layout only names slots. */
export const surfaceCatalog = {
  home: ["resume"],
  chat: ["tests", "changes", "plan"],
  git: ["review"],
  files: ["location"],
  terminal: ["exit"],
  plan: ["progress"],
  subagents: ["attention"],
  automations: ["history"],
  models: ["context"],
} as const;

export type Surface = keyof typeof surfaceCatalog;
export type ModuleId<S extends Surface = Surface> = (typeof surfaceCatalog)[S][number];

const layoutSchema = z.strictObject({
  version: z.literal(1),
  surface: z.enum(Object.keys(surfaceCatalog) as [Surface, ...Surface[]]),
  blocks: z.array(z.string().max(24)).min(1).max(2),
});

export type ModuleLayout<S extends Surface> = {
  version: 1;
  surface: S;
  blocks: ModuleId<S>[];
};

export function parseLayout<S extends Surface>(
  surface: S,
  input: unknown,
): ModuleLayout<S> | undefined {
  const result = layoutSchema.safeParse(input);
  if (!result.success || result.data.surface !== surface) return undefined;
  const { blocks } = result.data;
  const allowed: readonly string[] = surfaceCatalog[surface];
  if (new Set(blocks).size !== blocks.length || !blocks.every((id) => allowed.includes(id)))
    return undefined;
  return { version: 1, surface, blocks: blocks as ModuleId<S>[] };
}
