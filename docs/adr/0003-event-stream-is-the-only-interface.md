# 0003: The event stream is the only interface between execution and output

- Status: accepted
- Date: 2026-12-07

## Decision

Workers emit versioned `RunEvent`s. The coordinator stamps `v` and forwards them. Every reporter, the run cache, the MCP server and external tools consume the same stream. The stream is specified by `schema/events.v1.json`, and every event the self-tests produce is validated against it.

## Consequences

- A new reporter is a function from events to text.
- `expected` and `actual` are pre-formatted strings, so consumers need no serializer.
- Breaking a field is a schema version bump, not a refactor.
