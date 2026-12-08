# 0004: Workers keep the registries they built during discovery

- Status: accepted
- Date: 2026-12-07

## Context

ESM module caches cannot be cleared inside a worker. Re-importing a test file for execution would either be a no-op or need a new worker.

## Decision

Discovery runs in the same workers that execute. A worker imports a file once, keeps its declared intents (with their functions) and runs them by ID. With `--isolation intent`, a worker imports a file the first time it is asked to run one of its intents. Watch mode starts a fresh pool for every rerun.

## Consequences

- No double import cost.
- Module-level side effects in a test file run once per worker that imports it, which matches what `--isolation intent` documents.
