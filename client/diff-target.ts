import { z } from "zod";

// Paseo 0.19.1 plugin panels have no params schema in the SDK types, and a schema-less workspace
// panel accepts only `{}`. The list panel hands the diff target over through this store instead;
// the diff tab copies it into its own tab state so it survives a reload.

export const DiffTarget = z.object({ worktree: z.string(), file: z.string() });
export type DiffTarget = z.infer<typeof DiffTarget>;

const targets = new Map<string, DiffTarget>();
const listeners = new Set<() => void>();

export function setDiffTarget(workspaceId: string, target: DiffTarget) {
  targets.set(workspaceId, target);
  for (const listener of listeners) listener();
}

export function getDiffTarget(workspaceId: string): DiffTarget | null {
  return targets.get(workspaceId) ?? null;
}

export function subscribeDiffTarget(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
