import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DiffPanel } from "./client/diff-panel";
import { WorktreesPanel } from "./client/worktrees-panel";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addWorkspacePanel({
      id: "worktrees",
      title: "Worktrees",
      icon: "GitBranch",
      locations: ["explorer", "workspace"],
      Component: WorktreesPanel,
    }),
    client.addWorkspacePanel({
      id: "diff",
      title: "Worktree diff",
      icon: "FileDiff",
      locations: ["workspace"],
      Component: DiffPanel,
    }),
    client.addCommandCenterItem({
      id: "show-worktrees",
      title: "Show worktrees",
      icon: "GitBranch",
      keywords: ["worktree", "branch", "files", "changes"],
      context: "workspace",
      onSelect: ({ workspaceLayout }) => {
        workspaceLayout.open({ panelId: "worktrees" }, { placement: { type: "explorer" } });
        workspaceLayout.explorer.show();
      },
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
