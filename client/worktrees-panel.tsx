import { type PluginWorkspacePanelProps, useRpc, useTabState, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { z } from "zod";
import {
  type ChangedFile,
  MAX_TREE_ENTRIES,
  type Repo,
  Scope,
  type Worktree,
  listWorktreesRpc,
  registerRpc,
  treeRpc,
} from "../shared/worktrees";
import { setDiffTarget } from "./diff-target";

const SOURCE_LABEL: Record<Worktree["source"], string> = {
  paseo: "Paseo",
  "claude-code": "Claude Code",
  other: "git",
};

type Theme = PluginWorkspacePanelProps["theme"];
type Navigation = PluginWorkspacePanelProps["navigation"];

function makeStyles(theme: Theme) {
  const c = theme.colors;
  return {
    root: { flex: 1, backgroundColor: c.surface0 },
    content: { padding: 12, gap: 8 },
    muted: { color: c.foregroundMuted, fontSize: 12 },
    title: { color: c.foreground, fontSize: 13, fontWeight: "600" as const, flexShrink: 1 },
    row: { borderWidth: 1, borderColor: c.border, borderRadius: 6, padding: 8, gap: 4 },
    rowCurrent: { borderColor: c.accent },
    line: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 },
    chips: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 4 },
    chip: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: c.surface2 },
    chipText: { color: c.foregroundMuted, fontSize: 11 },
    actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
    button: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, backgroundColor: c.surface2 },
    buttonText: { color: c.foreground, fontSize: 12 },
    buttonSelected: { backgroundColor: c.accent },
    buttonSelectedText: { color: c.accentForeground, fontSize: 12 },
    groupTitle: { color: c.foreground, fontSize: 12, fontWeight: "600" as const, marginTop: 6 },
    file: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6, paddingVertical: 2 },
    filePath: { color: c.foreground, fontSize: 12, flexShrink: 1 },
    deleted: { color: c.foregroundMuted, textDecorationLine: "line-through" as const },
    ignored: { color: c.foregroundMuted },
    treeRow: { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, paddingVertical: 1 },
    status: { width: 12, fontSize: 12, fontWeight: "600" as const },
    added: { color: c.statusSuccess, fontSize: 12 },
    removed: { color: c.statusDanger, fontSize: 12 },
    warning: { color: c.statusWarning, fontSize: 12 },
    error: { color: c.statusDanger, fontSize: 12 },
  };
}

type Styles = ReturnType<typeof makeStyles>;

function statusStyle(status: ChangedFile["status"], styles: Styles) {
  if (status === "A" || status === "?") return styles.added;
  if (status === "D") return styles.removed;
  if (status === "U") return styles.warning;
  return styles.muted;
}

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1) || path;
}

function Button({ label, onPress, styles }: { label: string; onPress: () => void; styles: Styles }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} style={styles.button} onPress={onPress}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Chip({ label, styles }: { label: string; styles: Styles }) {
  return (
    <View style={styles.chip}>
      <Text style={styles.chipText}>{label}</Text>
    </View>
  );
}

function Stats({ additions, deletions, styles }: { additions: number | null; deletions: number | null; styles: Styles }) {
  if (additions === null && deletions === null) return null;
  return (
    <Text style={styles.muted}>
      <Text style={styles.added}>+{additions ?? 0}</Text> <Text style={styles.removed}>−{deletions ?? 0}</Text>
    </Text>
  );
}

function TreeDir({
  workspaceId,
  worktree,
  dir,
  depth,
  styles,
  onOpen,
}: {
  workspaceId: string;
  worktree: string;
  dir: string;
  depth: number;
  styles: Styles;
  onOpen: (path: string) => void;
}) {
  const tree = useRpc(treeRpc);
  const result = useQuery({
    queryKey: ["worktrees.tree", workspaceId, worktree, dir],
    queryFn: () => tree({ workspaceId, worktree, dir }),
    staleTime: 10_000,
  });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const indent = { paddingLeft: depth * 12 };

  if (result.isPending) return <Text style={[styles.muted, indent]}>Loading…</Text>;
  if (result.isError) return <Text style={[styles.error, indent]}>{result.error.message}</Text>;
  return (
    <View>
      {result.data.entries.map((entry) => {
        const path = dir ? `${dir}/${entry.name}` : entry.name;
        const nameStyle = [styles.filePath, entry.ignored ? styles.ignored : null];
        if (entry.type === "file") {
          return (
            <Pressable key={path} accessibilityRole="button" accessibilityLabel={`Open ${path}`} onPress={() => onOpen(path)} style={[styles.treeRow, indent]}>
              <Text style={styles.muted}> </Text>
              <Text style={nameStyle} numberOfLines={1}>{entry.name}</Text>
            </Pressable>
          );
        }
        const isOpen = open[entry.name] ?? false;
        return (
          <View key={path}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${isOpen ? "Collapse" : "Expand"} ${path}`}
              onPress={() => setOpen({ ...open, [entry.name]: !isOpen })}
              style={[styles.treeRow, indent]}
            >
              <Text style={styles.muted}>{isOpen ? "▾" : "▸"}</Text>
              <Text style={nameStyle} numberOfLines={1}>{entry.name}/</Text>
            </Pressable>
            {isOpen ? (
              <TreeDir workspaceId={workspaceId} worktree={worktree} dir={path} depth={depth + 1} styles={styles} onOpen={onOpen} />
            ) : null}
          </View>
        );
      })}
      {result.data.entries.length === 0 ? <Text style={[styles.muted, indent]}>(empty)</Text> : null}
      {result.data.truncated ? <Text style={[styles.muted, indent]}>…showing the first {MAX_TREE_ENTRIES}</Text> : null}
    </View>
  );
}

function ChangedFiles({
  worktree: w,
  styles,
  onOpenFile,
  onDiff,
}: {
  worktree: Worktree;
  styles: Styles;
  onOpenFile: (worktree: Worktree, file: ChangedFile) => void;
  onDiff: (worktree: Worktree, file: ChangedFile) => void;
}) {
  if (w.changedCount === 0) return <Text style={styles.muted}>No changes.</Text>;
  return (
    <View>
      {w.changedFiles.map((file) => (
        <View key={file.path} style={styles.file}>
          {/* A deleted file has nothing to open; its diff is the only view. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={file.status === "D" ? `Diff ${file.path}` : `Open ${file.path}`}
            onPress={() => (file.status === "D" ? onDiff(w, file) : onOpenFile(w, file))}
            style={[styles.line, { flex: 1 }]}
          >
            <Text style={[styles.status, statusStyle(file.status, styles)]}>{file.status}</Text>
            <Text style={[styles.filePath, file.status === "D" ? styles.deleted : null]} numberOfLines={1}>
              {file.path}
            </Text>
            <Stats additions={file.additions} deletions={file.deletions} styles={styles} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`Diff ${file.path}`} onPress={() => onDiff(w, file)} style={styles.button}>
            <Text style={styles.buttonText}>diff</Text>
          </Pressable>
        </View>
      ))}
      {w.changedCount > w.changedFiles.length ? (
        <Text style={styles.muted}>…and {w.changedCount - w.changedFiles.length} more</Text>
      ) : null}
    </View>
  );
}

/** Adding a worktree writes a workspace record, so it takes a second press to confirm. */
function RegisterButton({
  workspaceId,
  worktree,
  styles,
  onDone,
}: {
  workspaceId: string;
  worktree: string;
  styles: Styles;
  onDone: () => void;
}) {
  const register = useRpc(registerRpc);
  const mutation = useMutation({ mutationFn: register, onSuccess: onDone });
  const [confirming, setConfirming] = useState(false);
  if (mutation.isPending) return <Text style={styles.muted}>Adding…</Text>;
  if (mutation.isError) return <Text style={styles.error}>Could not add: {mutation.error.message}</Text>;
  if (mutation.isSuccess) return <Text style={styles.muted}>Added to Paseo.</Text>;
  if (!confirming) return <Button label="Add to Paseo" styles={styles} onPress={() => setConfirming(true)} />;
  return (
    <>
      <Button label="Confirm: add as workspace" styles={styles} onPress={() => mutation.mutate({ workspaceId, worktree })} />
      <Button label="Cancel" styles={styles} onPress={() => setConfirming(false)} />
    </>
  );
}

type Mode = "changes" | "files";

function WorktreeRow({
  worktree: w,
  currentWorkspaceId,
  canRegister,
  styles,
  navigation,
  onOpenFile,
  onOpenPath,
  onDiff,
  onChanged,
}: {
  worktree: Worktree;
  currentWorkspaceId: string;
  canRegister: boolean;
  styles: Styles;
  navigation: Navigation;
  onOpenFile: (worktree: Worktree, file: ChangedFile) => void;
  onOpenPath: (path: string) => void;
  onDiff: (worktree: Worktree, file: ChangedFile) => void;
  onChanged: () => void;
}) {
  const isCurrent = w.workspace?.id === currentWorkspaceId;
  const spawnedHere = w.workspace?.parentWorkspaceId === currentWorkspaceId;
  const [expanded, setExpanded] = useState(spawnedHere && w.changedCount > 0);
  const [mode, setMode] = useState<Mode>("changes");
  const [copied, setCopied] = useState(false);
  const name = w.isMain ? `${basename(w.path)} (main)` : basename(w.path);
  const expandable = !w.prunable;

  return (
    <View style={[styles.row, isCurrent ? styles.rowCurrent : null]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${expanded ? "Collapse" : "Expand"} ${name}`}
        disabled={!expandable}
        onPress={() => setExpanded(!expanded)}
        style={{ gap: 4 }}
      >
        <View style={styles.line}>
          <Text style={styles.muted}>{expandable ? (expanded ? "▾" : "▸") : "·"}</Text>
          <Text style={styles.title} numberOfLines={1}>{name}</Text>
        </View>
        <Text style={styles.muted} numberOfLines={1}>
          {w.branch ?? `detached at ${w.head}`}
          {"  "}
          {w.changedCount > 0 ? `${w.changedCount} changed ` : "clean"}
          {w.additions + w.deletions > 0 ? <Stats additions={w.additions} deletions={w.deletions} styles={styles} /> : null}
        </Text>
        <View style={styles.chips}>
          <Chip label={SOURCE_LABEL[w.source]} styles={styles} />
          {isCurrent ? <Chip label="this workspace" styles={styles} /> : null}
          {!isCurrent && w.workspace ? <Chip label={`workspace: ${w.workspace.title ?? w.workspace.id}`} styles={styles} /> : null}
          {!w.workspace ? <Chip label="not in Paseo" styles={styles} /> : null}
          {spawnedHere ? <Chip label="started from this workspace" styles={styles} /> : null}
          {!spawnedHere && w.workspace?.parentTitle ? <Chip label={`from: ${w.workspace.parentTitle}`} styles={styles} /> : null}
          {w.workspace?.background ? <Chip label="background" styles={styles} /> : null}
          {w.locked ? <Chip label="locked" styles={styles} /> : null}
          {w.prunable ? <Chip label="missing directory" styles={styles} /> : null}
        </View>
      </Pressable>

      {w.error ? <Text style={styles.error}>git status failed: {w.error}</Text> : null}
      {w.prunable ? (
        <Text style={styles.muted}>
          This worktree's directory is gone, so there is nothing to open. `git worktree prune` removes the entry.
        </Text>
      ) : null}

      {expanded ? (
        <>
          <View style={styles.actions}>
            {(["changes", "files"] as const).map((value) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === value }}
                onPress={() => setMode(value)}
                style={[styles.button, mode === value ? styles.buttonSelected : null]}
              >
                <Text style={mode === value ? styles.buttonSelectedText : styles.buttonText}>
                  {value === "changes" ? `Changes (${w.changedCount})` : "Files"}
                </Text>
              </Pressable>
            ))}
          </View>
          {mode === "changes" ? (
            <ChangedFiles worktree={w} styles={styles} onOpenFile={onOpenFile} onDiff={onDiff} />
          ) : (
            <TreeDir
              workspaceId={currentWorkspaceId}
              worktree={w.path}
              dir=""
              depth={0}
              styles={styles}
              onOpen={(path) => onOpenPath(`${w.path}/${path}`)}
            />
          )}
        </>
      ) : null}

      <View style={styles.actions}>
        {w.workspace && !isCurrent && navigation ? (
          <Button
            label="Go to workspace"
            styles={styles}
            onPress={() => navigation.openWorkspace({ workspaceId: w.workspace!.id })}
          />
        ) : null}
        {!w.workspace && !w.prunable && canRegister ? (
          <RegisterButton workspaceId={currentWorkspaceId} worktree={w.path} styles={styles} onDone={onChanged} />
        ) : null}
        <Button
          label={copied ? "Copied" : "Copy path"}
          styles={styles}
          onPress={() => {
            void copyText(w.path).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        />
      </View>
    </View>
  );
}

const TabState = z.object({ scope: Scope });
const DEFAULT_TAB: z.infer<typeof TabState> = { scope: "repo" };

function RepoGroup({ repo, showHeader, children, styles }: { repo: Repo; showHeader: boolean; children: ReactNode; styles: Styles }) {
  return (
    <View style={{ gap: 8 }}>
      {showHeader ? (
        <Text style={styles.groupTitle} numberOfLines={1}>
          {repo.name}{repo.current ? " · this workspace" : ""}  <Text style={styles.muted}>{repo.worktrees.length} worktrees</Text>
        </Text>
      ) : null}
      {repo.error ? <Text style={styles.error}>git worktree list failed: {repo.error}</Text> : null}
      {children}
    </View>
  );
}

export function WorktreesPanel({ workspaceId, theme, navigation, tab }: PluginWorkspacePanelProps) {
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const layout = useWorkspaceLayout(workspaceId);
  const [saved, setSaved] = useTabState(tab, TabState, DEFAULT_TAB);
  const scope = saved.scope;
  const list = useRpc(listWorktreesRpc);
  const result = useQuery({
    queryKey: ["worktrees.list", workspaceId, scope],
    queryFn: () => list({ workspaceId, scope }),
    staleTime: 10_000,
    // Agents change worktrees while the panel is open. All projects runs git over every
    // registered repository, so it refreshes less often. Paused while the window is hidden.
    refetchInterval: scope === "host" ? 60_000 : 15_000,
    refetchOnWindowFocus: true,
  });
  const [openError, setOpenError] = useState<string | null>(null);

  const open = (target: Parameters<typeof layout.open>[0]) => {
    try {
      layout.open(target, { placement: { type: "beside" } });
      setOpenError(null);
    } catch (error) {
      setOpenError(error instanceof Error ? error.message : String(error));
    }
  };
  // Paseo's file panel takes absolute paths, including ones outside this workspace.
  const openPath = (path: string) => open({ panelId: "paseo/file", params: { path } });
  const openFile = (worktree: Worktree, file: ChangedFile) => openPath(`${worktree.path}/${file.path}`);
  // One diff tab per workspace; a new file retargets it (see client/diff-target.ts).
  const openDiff = (worktree: Worktree, file: ChangedFile) => {
    setDiffTarget(workspaceId, { worktree: worktree.path, file: file.path });
    open({ panelId: "diff" });
  };

  const toggle = (
    <View style={styles.actions}>
      {(["repo", "host"] as const).map((value) => (
        <Pressable
          key={value}
          accessibilityRole="button"
          accessibilityState={{ selected: scope === value }}
          onPress={() => setSaved({ scope: value })}
          style={[styles.button, scope === value ? styles.buttonSelected : null]}
        >
          <Text style={scope === value ? styles.buttonSelectedText : styles.buttonText}>
            {value === "repo" ? "This repository" : "All projects"}
          </Text>
        </Pressable>
      ))}
    </View>
  );

  const repos = result.data?.repos ?? [];
  const total = repos.reduce((n, r) => n + r.worktrees.length, 0);
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.line}>
        <View style={{ flex: 1 }}>{toggle}</View>
        <Button label={result.isFetching ? "Refreshing…" : "Refresh"} styles={styles} onPress={() => void result.refetch()} />
      </View>
      {result.isPending ? <Text style={styles.muted}>Loading worktrees…</Text> : null}
      {result.isError ? <Text style={styles.error}>{result.error.message}</Text> : null}
      {result.data ? (
        <Text style={styles.muted}>
          {repos.length === 0
            ? scope === "repo"
              ? "This workspace is not in a git repository. Try All projects."
              : "No registered git projects on this host."
            : `${total} worktrees in ${repos.length} ${repos.length === 1 ? "repository" : "repositories"}. Files open in Paseo's editor beside this panel; edits change that worktree.`}
        </Text>
      ) : null}
      {openError ? <Text style={styles.error}>Could not open: {openError}</Text> : null}
      {repos.map((repo) => (
        <RepoGroup key={repo.root} repo={repo} showHeader={scope === "host"} styles={styles}>
          {repo.worktrees.map((w) => (
            <WorktreeRow
              key={w.path}
              worktree={w}
              currentWorkspaceId={workspaceId}
              canRegister={repo.projectId !== null}
              styles={styles}
              navigation={navigation}
              onOpenFile={openFile}
              onOpenPath={openPath}
              onDiff={openDiff}
              onChanged={() => void result.refetch()}
            />
          ))}
        </RepoGroup>
      ))}
    </ScrollView>
  );
}
