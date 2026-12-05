import type { PluginServerContext } from "@getpaseo/plugin/server";
import { fileDiff, listWorktrees } from "./server/worktrees";
import { fileDiffRpc, listWorktreesRpc } from "./shared/worktrees";

export default function contribute(server: PluginServerContext) {
  server.handle(listWorktreesRpc, listWorktrees);
  server.handle(fileDiffRpc, fileDiff);
  return () => {};
}
