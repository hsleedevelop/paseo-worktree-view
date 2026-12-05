import { type PluginWorkspacePanelProps, useRpc, useTabState, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { z } from "zod";
import { type ChangedFile, type Repo, Scope, type Worktree, listWorktreesRpc } from "../shared/worktrees";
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

function WorktreeRow({
  worktree: w,
  currentWorkspaceId,
  styles,
  navigation,
  onOpenFile,
  onDiff,
}: {
  worktree: Worktree;
  currentWorkspaceId: string;
  styles: Styles;
  navigation: Navigation;
  onOpenFile: (worktree: Worktree, file: ChangedFile) => void;
  onDiff: (worktree: Worktree, file: ChangedFile) => void;
}) {
  const isCurrent = w.workspace?.id === currentWorkspaceId;
  const spawnedHere = w.workspace?.parentWorkspaceId === currentWorkspaceId;
  const [expanded, setExpanded] = useState(spawnedHere && w.changedCount > 0);
  const name = w.isMain ? `${basename(w.path)} (main)` : basename(w.path);

  return (
    <View style={[styles.row, isCurrent ? styles.rowCurrent : null]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${expanded ? "Collapse" : "Expand"} ${name}`}
        onPress={() => setExpanded(!expanded)}
        style={{ gap: 4 }}
      >
        <View style={styles.line}>
          <Text style={styles.muted}>{w.changedCount > 0 ? (expanded ? "▾" : "▸") : "·"}</Text>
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

      {expanded
        ? w.changedFiles.map((file) => (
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
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Diff ${file.path}`}
                onPress={() => onDiff(w, file)}
                style={styles.button}
              >
                <Text style={styles.buttonText}>diff</Text>
              </Pressable>
            </View>
          ))
        : null}
      {expanded && w.changedCount > w.changedFiles.length ? (
        <Text style={styles.muted}>…and {w.changedCount - w.changedFiles.length} more</Text>
      ) : null}

      <View style={styles.actions}>
        {w.workspace && !isCurrent && navigation ? (
          <Button
            label="Go to workspace"
            styles={styles}
            onPress={() => navigation.openWorkspace({ workspaceId: w.workspace!.id })}
          />
        ) : null}
        <Button label="Copy path" styles={styles} onPress={() => void copyText(w.path)} />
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
  const openFile = (worktree: Worktree, file: ChangedFile) =>
    open({ panelId: "paseo/file", params: { path: `${worktree.path}/${file.path}` } });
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
              styles={styles}
              navigation={navigation}
              onOpenFile={openFile}
              onDiff={openDiff}
            />
          ))}
        </RepoGroup>
      ))}
    </ScrollView>
  );
}
