import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { execFile, spawn } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import {
  type ChangedFile,
  type LinkedWorkspace,
  MAX_CHANGED,
  MAX_DIFF_BYTES,
  MAX_TREE_ENTRIES,
  type Repo,
  type Scope,
  type TreeEntry,
  type Worktree,
  type fileDiffRpc,
  type listWorktreesRpc,
  type registerRpc,
  type treeRpc,
} from "../shared/worktrees";

const run = promisify(execFile);

// GIT_OPTIONAL_LOCKS=0 keeps `git status` from taking index.lock while an agent works in the
// same worktree.
async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd,
    timeout: 10_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return stdout;
}

async function safeRealpath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

type Paseo = PluginHandlerContext["paseo"];

interface PorcelainEntry {
  path: string;
  head: string;
  branch: string | null;
  locked: boolean;
  prunable: boolean;
}

export function parseWorktreeList(text: string): PorcelainEntry[] {
  const entries: PorcelainEntry[] = [];
  for (const block of text.split("\n\n")) {
    const lines = block.split("\n").filter(Boolean);
    const first = lines[0];
    if (!first?.startsWith("worktree ")) continue;
    const entry: PorcelainEntry = { path: first.slice(9), head: "", branch: null, locked: false, prunable: false };
    for (const line of lines.slice(1)) {
      if (line.startsWith("HEAD ")) entry.head = line.slice(5, 12);
      else if (line.startsWith("branch ")) entry.branch = line.slice(7).replace(/^refs\/heads\//, "");
      else if (line === "locked" || line.startsWith("locked ")) entry.locked = true;
      else if (line === "prunable" || line.startsWith("prunable ")) entry.prunable = true;
    }
    entries.push(entry);
  }
  return entries;
}

function classify(path: string): Worktree["source"] {
  const paseoRoot = join(process.env.PASEO_HOME ?? join(homedir(), ".paseo"), "worktrees") + sep;
  if (path.startsWith(paseoRoot)) return "paseo";
  if (path.includes(`${sep}.claude${sep}worktrees${sep}`)) return "claude-code";
  return "other";
}

function statusOf(xy: string): ChangedFile["status"] {
  if (xy === "??") return "?";
  if (xy.includes("U") || xy === "AA" || xy === "DD") return "U";
  const code = xy[0] !== " " ? xy[0] : xy[1];
  if (code === "R" || code === "C") return "R";
  if (code === "A" || code === "D") return code;
  return "M";
}

/** `git status --porcelain=v1 -z`: "XY path\0", and "XY new\0old\0" for renames and copies. */
export function parseStatus(text: string): Array<{ path: string; status: ChangedFile["status"] }> {
  const tokens = text.split("\0");
  const files: Array<{ path: string; status: ChangedFile["status"] }> = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    files.push({ path: token.slice(3), status: statusOf(xy) });
    if (xy[0] === "R" || xy[0] === "C") i++;
  }
  return files;
}

/** `git diff --numstat -z`: "a\td\tpath\0", or "a\td\t\0old\0new\0" for a rename. "-" for binary. */
export function parseNumstat(text: string): Map<string, { additions: number | null; deletions: number | null }> {
  const tokens = text.split("\0");
  const stats = new Map<string, { additions: number | null; deletions: number | null }>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const [a, d, path] = token.split("\t");
    if (a === undefined || d === undefined) continue;
    let file = path;
    if (!file) {
      file = tokens[i + 2];
      i += 2;
    }
    if (!file) continue;
    stats.set(file, { additions: a === "-" ? null : Number(a), deletions: d === "-" ? null : Number(d) });
  }
  return stats;
}

async function changes(path: string) {
  const status = parseStatus(await git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]));
  // A repository without commits has no HEAD; its files are all untracked or added anyway.
  const numstat = parseNumstat(await git(path, ["diff", "--numstat", "-z", "HEAD"]).catch(() => ""));
  let additions = 0;
  let deletions = 0;
  const files: ChangedFile[] = status.map(({ path: file, status: code }) => {
    const stat = numstat.get(file);
    additions += stat?.additions ?? 0;
    deletions += stat?.deletions ?? 0;
    return { path: file, status: code, additions: stat?.additions ?? null, deletions: stat?.deletions ?? null };
  });
  return { files, additions, deletions };
}

async function allWorkspaces(paseo: Paseo) {
  const entries = [];
  let cursor: string | undefined;
  // The default list leaves out background workspaces, which agents often create.
  for (let pages = 0; pages < 20; pages++) {
    const result = await paseo.workspaces.list({
      filter: { includeBackground: true },
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    entries.push(...result.entries);
    if (!result.pageInfo?.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  return entries;
}

/**
 * Active workspaces by realpath. Several workspaces can share a checkout; the requesting one wins,
 * then a foreground one.
 */
async function linkedWorkspaces(paseo: Paseo, currentWorkspaceId: string): Promise<Map<string, LinkedWorkspace>> {
  const entries = await allWorkspaces(paseo);
  const titles = new Map(entries.map((w) => [w.id, w.title ?? w.name ?? null]));
  const byPath = new Map<string, LinkedWorkspace>();
  for (const w of entries) {
    if (!w.workspaceDirectory) continue;
    const link: LinkedWorkspace = {
      id: w.id,
      title: w.title ?? w.name ?? null,
      background: w.background ?? false,
      parentWorkspaceId: w.parentWorkspaceId ?? null,
      parentTitle: w.parentWorkspaceId ? (titles.get(w.parentWorkspaceId) ?? null) : null,
    };
    const path = await safeRealpath(w.workspaceDirectory);
    const existing = byPath.get(path);
    const better =
      !existing ||
      (existing.id !== currentWorkspaceId &&
        (link.id === currentWorkspaceId || (existing.background && !link.background)));
    if (better) byPath.set(path, link);
  }
  return byPath;
}

function firstLine(error: unknown): string {
  return error instanceof Error ? error.message.split("\n")[0]! : String(error);
}

/** Runs `fn` over `items` with at most `limit` in flight, keeping order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

async function workspaceDirectory(paseo: Paseo, workspaceId: string): Promise<string> {
  const raw = (await paseo.workspaces.ref(workspaceId).refresh())?.workspaceDirectory;
  if (!raw) throw new Error(`Workspace ${workspaceId} has no directory on this host.`);
  return safeRealpath(raw);
}

interface RepoSource {
  /** Any checkout of the repository, to run git in. */
  cwd: string;
  name: string | null;
  current: boolean;
  projectId: string | null;
  /** The git common dir. */
  key: string;
}

/** The git common dir identifies a repository across all of its worktrees. */
async function commonDir(cwd: string): Promise<string | null> {
  try {
    return await safeRealpath((await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
  } catch {
    return null;
  }
}

/**
 * The current workspace's repository first, then (scope "host") every registered git project,
 * one entry per repository. Projects are always read so the current repository gets its projectId.
 */
async function repoSources(paseo: Paseo, dir: string, scope: Scope): Promise<RepoSource[]> {
  const candidates: Omit<RepoSource, "key">[] = [{ cwd: dir, name: null, current: true, projectId: null }];
  const { projects } = await paseo.projects.list();
  for (const p of projects) {
    if (p.projectKind !== "git") continue;
    candidates.push({ cwd: p.projectRootPath, name: p.projectCustomName || p.projectDisplayName, current: false, projectId: p.projectId });
  }
  const keys = await mapLimit(candidates, 8, (c) => commonDir(c.cwd));
  const roots = await mapLimit(candidates, 8, (c) => safeRealpath(c.cwd));
  const byRepo = new Map<string, RepoSource>();
  candidates.forEach((candidate, i) => {
    const key = keys[i];
    if (!key) return;
    const existing = byRepo.get(key);
    if (!existing) {
      byRepo.set(key, { ...candidate, key });
      return;
    }
    // Two projects can point into one repository (e.g. one registered on a worktree). Prefer the
    // project rooted at the main checkout, whose common dir is its own .git.
    const isMainCheckout = candidate.projectId !== null && dirname(key) === roots[i];
    if (isMainCheckout || existing.projectId === null) {
      existing.projectId = candidate.projectId ?? existing.projectId;
      existing.name = candidate.name ?? existing.name;
    }
  });
  const repos = [...byRepo.values()];
  return scope === "host" ? repos : repos.filter((r) => r.current);
}

async function worktreeEntries(cwd: string) {
  const entries = parseWorktreeList(await git(cwd, ["worktree", "list", "--porcelain"]));
  const paths = await Promise.all(entries.map((entry) => safeRealpath(entry.path)));
  return entries.map((entry, i) => ({ ...entry, path: paths[i]! }));
}

async function describe(
  entry: PorcelainEntry,
  isMain: boolean,
  siblings: Set<string>,
  workspaces: Map<string, LinkedWorkspace>,
): Promise<Worktree> {
  const path = entry.path;
  let result: Awaited<ReturnType<typeof changes>> = { files: [], additions: 0, deletions: 0 };
  let error: string | null = null;
  if (!entry.prunable) {
    try {
      result = await changes(path);
      // A nested worktree (e.g. .claude/worktrees/x without a gitignore entry) shows up as an
      // untracked directory of its parent; it has its own row.
      result.files = result.files.filter((f) => !siblings.has(`${path}/${f.path.replace(/\/$/, "")}`));
    } catch (e) {
      error = firstLine(e);
    }
  }
  return {
    path,
    branch: entry.branch,
    head: entry.head,
    source: classify(path),
    isMain,
    locked: entry.locked,
    prunable: entry.prunable,
    changedFiles: result.files.slice(0, MAX_CHANGED),
    changedCount: result.files.length,
    additions: result.additions,
    deletions: result.deletions,
    error,
    workspace: workspaces.get(path) ?? null,
  };
}

export async function listWorktrees(
  { workspaceId, scope }: RpcInput<typeof listWorktreesRpc>,
  { paseo }: PluginHandlerContext,
) {
  const dir = await workspaceDirectory(paseo, workspaceId);
  const [sources, workspaces] = await Promise.all([
    repoSources(paseo, dir, scope ?? "repo"),
    linkedWorkspaces(paseo, workspaceId),
  ]);

  const listed = await mapLimit(sources, 4, async (source) => {
    try {
      return { source, entries: await worktreeEntries(source.cwd), error: null };
    } catch (e) {
      return { source, entries: [], error: firstLine(e) };
    }
  });
  // A non-git workspace yields no repository at all rather than an error row.
  if (listed[0]?.source.current && listed[0].error) listed.shift();

  // One pool for every worktree's `git status`, so a host-wide list cannot fork hundreds of gits.
  const jobs = listed.flatMap(({ entries }) => {
    const siblings = new Set(entries.map((e) => e.path));
    return entries.map((entry, i) => ({ entry, isMain: i === 0, siblings }));
  });
  const described = await mapLimit(jobs, 6, (job) => describe(job.entry, job.isMain, job.siblings, workspaces));

  let offset = 0;
  const repos: Repo[] = listed.map(({ source, entries, error }) => {
    const worktrees = described.slice(offset, offset + entries.length);
    offset += entries.length;
    const root = worktrees[0]?.path ?? source.cwd;
    return { root, name: source.name ?? basename(root), current: source.current, projectId: source.projectId, worktrees, error };
  });
  const current = repos.filter((r) => r.current);
  const others = repos.filter((r) => !r.current).sort((a, b) => a.name.localeCompare(b.name));
  return { workspaceDirectory: dir, repos: [...current, ...others] };
}

interface KnownWorktree {
  path: string;
  prunable: boolean;
  projectId: string | null;
}

// Tree expansion calls the guard once per directory; a short cache keeps that from re-running
// `git worktree list` over every registered repository each time.
const knownCache = new Map<string, { at: number; value: Promise<Map<string, KnownWorktree>> }>();
// Longer than the diff tab's 10 s poll, so polling does not re-walk every repository each time.
const KNOWN_TTL_MS = 30_000;

/** Every worktree of the current repository and of all registered git projects, by realpath. */
function knownWorktrees(paseo: Paseo, dir: string): Promise<Map<string, KnownWorktree>> {
  const cached = knownCache.get(dir);
  if (cached && Date.now() - cached.at < KNOWN_TTL_MS) return cached.value;
  const value = (async () => {
    const sources = await repoSources(paseo, dir, "host");
    const lists = await mapLimit(sources, 4, async (s) =>
      (await worktreeEntries(s.cwd).catch(() => [])).map((e) => ({ path: e.path, prunable: e.prunable, projectId: s.projectId })),
    );
    return new Map(lists.flat().map((w) => [w.path, w]));
  })();
  knownCache.set(dir, { at: Date.now(), value });
  value.catch(() => knownCache.delete(dir));
  return value;
}

const OUTSIDE = "The path must be inside the worktree.";

/**
 * Resolves a worktree the caller may read and a path inside it. `relative` "" means the root.
 * The parent's realpath is checked, not the target's: git and the tree show a symlink itself,
 * never what it points at.
 */
async function resolveInWorktree(paseo: Paseo, workspaceId: string, worktree: string, relative: string) {
  const dir = await workspaceDirectory(paseo, workspaceId);
  const root = await safeRealpath(worktree);
  const known = (await knownWorktrees(paseo, dir)).get(root);
  if (!known) throw new Error("Not a worktree of a registered project.");
  if (relative === "") return { root, relative: "", known };
  const normalized = normalize(relative);
  if (relative.includes("\0") || isAbsolute(normalized) || normalized === ".." || normalized.startsWith(`..${sep}`)) {
    throw new Error(OUTSIDE);
  }
  const parent = await existingRealpath(dirname(join(root, normalized)));
  if (parent !== root && !parent.startsWith(root + sep)) throw new Error(OUTSIDE);
  return { root, relative: normalized, known };
}

/** The nearest existing ancestor's realpath, so deleted files and symlinked dirs are checked too. */
async function existingRealpath(path: string): Promise<string> {
  let current = path;
  for (;;) {
    try {
      return await realpath(current);
    } catch {
      const parent = dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

export async function fileDiff(
  { workspaceId, worktree, file }: RpcInput<typeof fileDiffRpc>,
  { paseo }: PluginHandlerContext,
) {
  if (!file) throw new Error(OUTSIDE);
  const { root, relative } = await resolveInWorktree(paseo, workspaceId, worktree, file);

  const status = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", relative]);
  const untracked = status.startsWith("??");
  let diff: string;
  if (untracked) {
    // --no-index exits 1 when the files differ, which is always the case against /dev/null.
    diff = await git(root, ["diff", "--no-index", "--", "/dev/null", relative]).catch((e: { stdout?: string }) => {
      if (typeof e.stdout === "string") return e.stdout;
      throw e;
    });
  } else {
    diff = await git(root, ["diff", "HEAD", "--", relative]).catch(() => git(root, ["diff", "--cached", "--", relative]));
  }
  const truncated = diff.length > MAX_DIFF_BYTES;
  return { diff: truncated ? diff.slice(0, MAX_DIFF_BYTES) : diff, truncated };
}

/** `git check-ignore` reads paths on stdin and exits 1 when none is ignored. */
function ignoredPaths(cwd: string, paths: string[]): Promise<Set<string>> {
  return new Promise((resolve) => {
    if (paths.length === 0) return resolve(new Set());
    const child = spawn("git", ["check-ignore", "-z", "--stdin"], {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    let out = "";
    const timer = setTimeout(() => child.kill(), 10_000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.on("error", () => resolve(new Set()));
    child.on("close", () => {
      clearTimeout(timer);
      resolve(new Set(out.split("\0").filter(Boolean)));
    });
    child.stdin.end(paths.join("\0"));
  });
}

export async function listTree(
  { workspaceId, worktree, dir }: RpcInput<typeof treeRpc>,
  { paseo }: PluginHandlerContext,
) {
  const { root, relative } = await resolveInWorktree(paseo, workspaceId, worktree, dir);
  // readdir follows a symlinked directory, so the directory itself must resolve inside the worktree.
  const target = await realpath(join(root, relative));
  if (target !== root && !target.startsWith(root + sep)) throw new Error(OUTSIDE);
  const dirents = await readdir(target, { withFileTypes: true });
  const visible = dirents.filter((d) => d.name !== ".git");
  visible.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const truncated = visible.length > MAX_TREE_ENTRIES;
  const shown = visible.slice(0, MAX_TREE_ENTRIES);
  const paths = shown.map((d) => (relative ? `${relative}/${d.name}` : d.name));
  const ignored = await ignoredPaths(root, paths);
  const entries: TreeEntry[] = shown.map((d, i) => ({
    name: d.name,
    // A symlinked directory is listed as a file so the tree never walks out of the worktree.
    type: d.isDirectory() ? "dir" : "file",
    ignored: ignored.has(paths[i]!),
  }));
  return { entries, truncated };
}

export async function registerWorktree(
  { workspaceId, worktree }: RpcInput<typeof registerRpc>,
  { paseo }: PluginHandlerContext,
) {
  const { root, known } = await resolveInWorktree(paseo, workspaceId, worktree, "");
  if (known.prunable) throw new Error("The worktree directory is missing.");
  if (!known.projectId) throw new Error("This repository is not a Paseo project, so the worktree cannot join one.");
  const existing = (await linkedWorkspaces(paseo, workspaceId)).get(root);
  if (existing) return { workspaceId: existing.id, created: false };
  // The same request `paseo workspace create --isolation local --project <id> --path <dir>` sends.
  // Paseo records it as a worktree of the project and does not delete the directory on archive.
  const handle = await paseo.workspaces.create({
    source: { kind: "directory", path: root, projectId: known.projectId },
    title: basename(root),
  });
  return { workspaceId: handle.id, created: true };
}
