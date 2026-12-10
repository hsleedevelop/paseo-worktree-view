import { type PluginWorkspacePanelProps, useRpc, useTabState } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { fileDiffRpc } from "../shared/worktrees";
import { DiffTarget, getDiffTarget, subscribeDiffTarget } from "./diff-target";

const SavedTarget = DiffTarget.nullable();

type Theme = PluginWorkspacePanelProps["theme"];

function makeStyles(theme: Theme) {
  const c = theme.colors;
  const mono = { fontFamily: "Menlo, Consolas, monospace", fontSize: 12, lineHeight: 18 };
  return {
    root: { flex: 1, backgroundColor: c.surface0 },
    header: { padding: 12, gap: 2, borderBottomWidth: 1, borderColor: c.border },
    title: { color: c.foreground, fontSize: 13, fontWeight: "600" as const },
    muted: { color: c.foregroundMuted, fontSize: 12 },
    error: { color: c.statusDanger, fontSize: 12, padding: 12 },
    line: { ...mono, color: c.foreground, paddingHorizontal: 12 },
    added: { ...mono, color: c.statusSuccess, paddingHorizontal: 12, backgroundColor: c.surface1 },
    removed: { ...mono, color: c.statusDanger, paddingHorizontal: 12, backgroundColor: c.surface1 },
    hunk: { ...mono, color: c.accent, paddingHorizontal: 12, marginTop: 6 },
    meta: { ...mono, color: c.foregroundMuted, paddingHorizontal: 12 },
    button: { alignSelf: "flex-start" as const, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, backgroundColor: c.surface2, marginTop: 6 },
    buttonText: { color: c.foreground, fontSize: 12 },
  };
}

type Styles = ReturnType<typeof makeStyles>;

function lineStyle(line: string, styles: Styles) {
  if (line.startsWith("@@")) return styles.hunk;
  if (line.startsWith("+++") || line.startsWith("---")) return styles.meta;
  if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("new file") || line.startsWith("deleted file") || line.startsWith("similarity") || line.startsWith("rename ") || line.startsWith("Binary files")) return styles.meta;
  if (line.startsWith("+")) return styles.added;
  if (line.startsWith("-")) return styles.removed;
  return styles.line;
}

export function DiffPanel({ workspaceId, theme, tab }: PluginWorkspacePanelProps) {
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const [saved, setSaved] = useTabState(tab, SavedTarget, null);
  const pending = useSyncExternalStore(subscribeDiffTarget, () => getDiffTarget(workspaceId));
  useEffect(() => {
    if (pending && (pending.worktree !== saved?.worktree || pending.file !== saved?.file)) setSaved(pending);
  }, [pending, saved, setSaved]);
  const target = pending ?? saved;

  const diff = useRpc(fileDiffRpc);
  const result = useQuery({
    queryKey: ["worktrees.diff", workspaceId, target?.worktree, target?.file],
    queryFn: () => diff({ workspaceId, worktree: target!.worktree, file: target!.file }),
    enabled: target !== null,
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
  });
  const lines = useMemo(() => (result.data?.diff ?? "").replace(/\n$/, "").split("\n"), [result.data]);

  if (!target) return <View style={styles.root}><Text style={styles.error}>Press "diff" on a file in the Worktrees panel.</Text></View>;
  const { worktree, file } = target;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1}>{file}</Text>
        <Text style={styles.muted} numberOfLines={1} selectable>{worktree}</Text>
        <Text style={styles.muted}>Working tree against HEAD{result.data?.truncated ? " · truncated at 512 KB" : ""}</Text>
        <Pressable accessibilityRole="button" style={styles.button} onPress={() => void result.refetch()}>
          <Text style={styles.buttonText}>{result.isFetching ? "Refreshing…" : "Refresh"}</Text>
        </Pressable>
      </View>
      {result.isPending ? <Text style={[styles.muted, { padding: 12 }]}>Loading diff…</Text> : null}
      {result.isError ? <Text style={styles.error}>{result.error.message}</Text> : null}
      {result.data && !result.data.diff ? <Text style={[styles.muted, { padding: 12 }]}>No differences.</Text> : null}
      {result.data?.diff ? (
        <FlatList
          data={lines}
          keyExtractor={(_, index) => String(index)}
          renderItem={({ item }) => <Text style={lineStyle(item, styles)} selectable>{item || " "}</Text>}
          initialNumToRender={80}
          windowSize={10}
        />
      ) : null}
    </View>
  );
}
