# Checkpoint

Objective: Agent Recall v1, merged to `main` and released as v1.0.1 (see docs/GOAL.md for done criteria).

## Decisions

- Two-level FTS5 index: turn passages (`user`, `assistant`, `tools` columns) and session docs
  (`title`, `context`). Contentless tables; messages table holds the readable text.
- Subagents fold into their root conversation in results; forks stay separate and copied
  history is deduped by passage hash (oldest session keeps it).
- Current project is a ranking boost, never a filter. The running session is excluded via
  each provider's `currentSessionEnv` (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`).
- Only a root's own real title is ranked; titles derived from the first prompt are not
  indexed (they made recall-request chats outrank their target).
- Labels (desktop titles, Codex thread names, archive flags, spawn edges) live in a `labels`
  table and are merged over what the transcript said (`sessions.parsed`).
- `label_files` remembers the label each desktop session file gave, by size and modified
  time, because reading them all was most of a sync. A failed read keeps the old label and is
  retried on the next sync; `sync --full` reads every file again.
- With `--peers`, this computer and the others work at the same time. The connection limit is
  5 s, with no memory of recent failures.
- `read` text names the newest 10 subagents and points to `show`; `--json` carries them all.
- A session found in two files belongs to the newest one; the other is re-examined when the
  owner disappears.
- Database sources (OpenCode) take a cursor of per-session versions and return partial
  updates. JSONL sources resume from a byte cursor behind a sized head fingerprint.
- No redaction layer: the source stores already hold the same plaintext.
- Supported: Node ^22.16 or >=24 (node:sqlite has FTS5 from 22.16; 23 does not; `?1`
  parameters fail before 22.23). CI (`.github/workflows/check.yml`) runs `npm run check` on
  Linux, macOS and Windows with Node 22.16.0, 22 and 24. Locally, WSL Ubuntu with nvm runs
  the same check on Linux.
- Fixtures use invented names only; names from real history were scrubbed from the whole
  branch before it was pushed.
- Never run v1 against the default data home while developing: opening it removes v0's
  `agent-recall.db`. Use a scratch `AGENT_RECALL_HOME`.

## Done

- All goal lines. `npm run check` green: 48 tests, synthetic eval hit@1 1.00, hit@5 1.00.
- Private eval (37 real cases, `npm run eval:local`): v1 hit@1 0.62, hit@5 0.92;
  v0.6 on the same set 0.24 / 0.38.
- Real machine (Claude 180 + 756 subagents, Codex 628 + 1,604, OpenCode 25 + 44, Cursor
  82 + 126): fresh full index 83 s, no-op sync 0.5 s, search 0.2 s, index 393 MB.
- Waiting less (December 2026; about 2,260 desktop files, 1.7 GB index, old and new code
  alternating): sync 7.4 s to 2.1 s, its peak memory 3.2 GB to 0.33 GB, a search that syncs
  first 9.3 s to 2.4 s, the same with one unreachable computer 15.3 s to 5.3 s, `read`
  output 9.6% smaller. Labels and search output matched the old code. Existing indexes
  update in place; the first sync reads every desktop file once more (about 12 s).
- Reviewer findings: all high and medium fixed (installer links, duplicate files, read
  edges, archive filter, sync failure fallback, lock takeover, passage diffs, OpenCode
  partial updates); low items closed (config constants, provider-owned refs, newest-first
  sync, `--until` end of day, export cycle guard, Claude origin).

## Deployment

- Released as v1.0.0 on 2026-11-12 and v1.0.1 on 2026-12-26 (annotated tags on `main`).
- The maintainer runs it on three computers (Windows and macOS) from
  `~/.agents/skills/agent-recall`, with `--peers all` across them: a search over all three
  takes about a second, and non-ASCII queries survive the trip between macOS and Windows.
- To update an install: `node scripts/recall.mjs install` from a checkout.

## Next

- Two desktop files can name the same chat with different titles or archive flags;
  `applyLabels` then switches between them on every sync (older than the
  `label_files` change). It needs one rule for which file wins.
- Codex segments read as separate parts (linked by `continuesIn`); a merged read could come
  later if agents trip on it.
- OpenCode pre-SQLite JSON storage is not read (no store seen that still used it).
