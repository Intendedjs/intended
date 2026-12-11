# @intendedjs/mcp

An MCP server for [Intended](https://intendedjs.com/). It lets an AI agent list, run, rerun and diagnose intents without parsing terminal output.

```sh
npm i -D intended @intendedjs/mcp
```

Register it with your agent as a stdio server that runs `npx intended mcp` in the project root. For Claude Code: `claude mcp add intended -- npx intended mcp`.

| Tool | Purpose |
| --- | --- |
| `list_intents({ grep?, tags?, files? })` | Discover intents with steps and locations, without running them |
| `run_intents({ ids?, grep?, tags?, files?, update_snapshots? })` | Run and get a compact report plus structured counts. `update_snapshots` accepts changed snapshots, like `-u` |
| `rerun_failed()` | Rerun the last run's failures |
| `get_failure({ id })` | Steps, error, diff, source excerpt, context, output and artifacts (small text artifacts inlined) |
| `get_spec({ grep? })` | Markdown spec from intent titles |
| `get_coverage({ grep?, tags?, files?, max_files? })` | Run with coverage; the least covered files with uncovered functions and the source of lines that never ran |
