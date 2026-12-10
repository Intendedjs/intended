# Documentation

Intended is a test runner. An intent is a chain of `given`, `when` and `then` steps. Each step that returns a plain object adds those fields to a typed context the later steps receive. Intents do not share closures, so they can run in parallel.

Start with the [tutorial](getting-started.md) if you are new. The [shop example](../examples/shop/README.md) is a small app with unit tests, an HTTP suite and a browser suite.

| Guide | What it is for |
| --- | --- |
| [Why Intended](why-intended.md) | Coming from Vitest, Jest or Mocha: what changes, speed, when not to switch |
| [Getting started](getting-started.md) | Install, write one file, read a failure |
| [Writing intents](writing-intents.md) | Context, order, features, tables, reuse, tools |
| [Assertions and snapshots](assertions.md) | `expect`, asymmetric matchers, snapshots |
| [Configuration](configuration.md) | `intended.config.ts`, environments, projects, coverage |
| [CLI](cli.md) | Commands, flags, exit codes |
| [Agents and editors](agents.md) | NDJSON, MCP, VS Code |
| [Shop example](../examples/shop/README.md) | A worked project: pricing, API, browser, a seeded failure |

Design notes live next to these guides:

- [Architecture](ARCHITECTURE.md) describes the coordinator, the workers and the event stream.
- [Decision log](adr) records why the API is a chain, why only plain objects merge, and why Node 22.18 is required.
- [Converting a suite](../packages/codemod/README.md) covers the Jest, Vitest, Mocha and `node:test` codemod.

The [project README](../README.md) is the short version of the same material.
