import {
  IconFileText,
  IconGitBranch,
  IconGridDots,
  IconLayoutList,
  IconShieldCheck,
  IconTerminal2,
  IconWorld,
} from "@tabler/icons-react";

export const TOOL_GROUPS = [
  {
    label: "Workspace",
    ptLabel: "Projeto",
    tools: [
      { value: "changes", label: "Changes", ptLabel: "Alterações", Icon: IconGitBranch },
      { value: "plan", label: "Plan", ptLabel: "Plano", Icon: IconLayoutList },
      { value: "files", label: "Files", ptLabel: "Arquivos", Icon: IconFileText },
      { value: "subagents", label: "Subagents", ptLabel: "Subagentes", Icon: IconGridDots },
    ],
  },
  {
    label: "Tools",
    ptLabel: "Ferramentas",
    tools: [
      { value: "browser", label: "Browser", ptLabel: "Navegador", Icon: IconWorld },
      { value: "terminal", label: "Terminal", ptLabel: "Terminal", Icon: IconTerminal2 },
      { value: "security", label: "Security", ptLabel: "Segurança", Icon: IconShieldCheck },
    ],
  },
] as const;

export const INSPECTOR_TOOLS = TOOL_GROUPS.flatMap((group) => [...group.tools]);
export type InspectorTool = (typeof INSPECTOR_TOOLS)[number];
