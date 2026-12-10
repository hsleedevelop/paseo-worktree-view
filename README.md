# Worktree View

A [Paseo](https://paseo.sh) plugin that lists a repository's git worktrees, including ones Paseo did not create, and shows each worktree's files, changes and per-file diffs. See [OVERVIEW.md](OVERVIEW.md) for what it does and what data it reads.

## Install

```bash
paseo plugin add git:hsleedevelop/paseo-worktree-view
```

Requires Paseo 0.19.1 or later. The plugin is installed per daemon, so install it on each host whose worktrees you want to see.

## Develop

```bash
npm install
npm run typecheck
paseo plugin install "$PWD"
paseo plugin reload worktree-view
```

## License

MIT
