import type { PluginServerContext } from "@getpaseo/plugin/server";
import { fileDiff, listTree, listWorktrees, registerWorktree } from "./server/worktrees";
import { fileDiffRpc, listWorktreesRpc, registerRpc, treeRpc } from "./shared/worktrees";

export default function contribute(server: PluginServerContext) {
  server.handle(listWorktreesRpc, listWorktrees);
  server.handle(fileDiffRpc, fileDiff);
  server.handle(treeRpc, listTree);
  server.handle(registerRpc, registerWorktree);
  return () => {};
}
