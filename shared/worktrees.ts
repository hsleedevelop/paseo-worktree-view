import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const WorktreeSource = z.enum(["paseo", "claude-code", "other"]);

/** "?" untracked, "U" unmerged; renames and copies are reported as "R" under the new path. */
export const ChangeStatus = z.enum(["M", "A", "D", "R", "?", "U"]);

export const ChangedFile = z.object({
  /** Relative to the worktree. */
  path: z.string(),
  status: ChangeStatus,
  /** Lines against HEAD; null for untracked and binary files. */
  additions: z.number().nullable(),
  deletions: z.number().nullable(),
});
export type ChangedFile = z.infer<typeof ChangedFile>;

export const LinkedWorkspace = z.object({
  id: z.string(),
  title: z.string().nullable(),
  background: z.boolean(),
  parentWorkspaceId: z.string().nullable(),
  parentTitle: z.string().nullable(),
});
export type LinkedWorkspace = z.infer<typeof LinkedWorkspace>;

export const Worktree = z.object({
  path: z.string(),
  branch: z.string().nullable(),
  head: z.string(),
  source: WorktreeSource,
  isMain: z.boolean(),
  locked: z.boolean(),
  /** The directory is gone; git still lists it until `git worktree prune`. */
  prunable: z.boolean(),
  /** First MAX_CHANGED files from `git status`; `changedCount` is the full count. */
  changedFiles: z.array(ChangedFile),
  changedCount: z.number(),
  additions: z.number(),
  deletions: z.number(),
  /** Set when `git status` failed for this worktree. */
  error: z.string().nullable(),
  /** The active Paseo workspace whose directory is this worktree, if any. */
  workspace: LinkedWorkspace.nullable(),
});
export type Worktree = z.infer<typeof Worktree>;

export const MAX_CHANGED = 200;

/** `repo`: the repository of the requesting workspace. `host`: every registered git project on this host. */
export const Scope = z.enum(["repo", "host"]);
export type Scope = z.infer<typeof Scope>;

export const Repo = z.object({
  /** The main worktree's path. */
  root: z.string(),
  /** The Paseo project name when the repository is registered, else the directory name. */
  name: z.string(),
  /** This repository holds the requesting workspace. */
  current: z.boolean(),
  /** The Paseo project of this repository; null when it is not registered, so worktrees cannot be added. */
  projectId: z.string().nullable(),
  worktrees: z.array(Worktree),
  /** Set when `git worktree list` failed for this repository. */
  error: z.string().nullable(),
});
export type Repo = z.infer<typeof Repo>;

export const listWorktreesRpc = defineRpc({
  name: "worktrees.list",
  input: z.object({ workspaceId: z.string(), scope: Scope.default("repo") }),
  output: z.object({
    workspaceDirectory: z.string(),
    /** The current repository first; empty when the workspace is not in a git repository. */
    repos: z.array(Repo),
  }),
});

export const MAX_DIFF_BYTES = 512 * 1024;
export const MAX_TREE_ENTRIES = 2000;

export const TreeEntry = z.object({
  name: z.string(),
  type: z.enum(["file", "dir"]),
  /** Matched by .gitignore; shown dimmed. */
  ignored: z.boolean(),
});
export type TreeEntry = z.infer<typeof TreeEntry>;

export const treeRpc = defineRpc({
  name: "worktrees.tree",
  input: z.object({
    workspaceId: z.string(),
    worktree: z.string(),
    /** Relative to the worktree; "" for its root. */
    dir: z.string(),
  }),
  output: z.object({ entries: z.array(TreeEntry), truncated: z.boolean() }),
});

export const registerRpc = defineRpc({
  name: "worktrees.register",
  input: z.object({ workspaceId: z.string(), worktree: z.string() }),
  output: z.object({ workspaceId: z.string(), created: z.boolean() }),
});

export const fileDiffRpc = defineRpc({
  name: "worktrees.diff",
  input: z.object({
    workspaceId: z.string(),
    /** Must be a worktree `worktrees.list` reports for this host; anything else is refused. */
    worktree: z.string(),
    /** Relative to the worktree, as `changedFiles[].path`. */
    file: z.string(),
  }),
  output: z.object({
    diff: z.string(),
    truncated: z.boolean(),
  }),
});
