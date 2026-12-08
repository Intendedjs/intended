# 0002: Only plain objects merge into the context

- Status: accepted
- Date: 2026-12-07

## Context

Steps such as `account.withdraw(30)` or `page.goto(url)` return values that are not meant as context. v0.1 made any non-object return an error, which broke its own headline example.

## Decision

At runtime, a return value merges only if it is a plain object (prototype `Object.prototype` or `null`). Everything else is ignored. In the types, `Awaited<R>` merges only if it extends `Record<string, unknown>`. Object literal types do, and class instances do not, so the two rules agree in the common cases.

## Consequences

- `page.goto()` returning a Playwright `Response` never pollutes the context.
- A plain object whose declared type is an `interface` merges at runtime but not in the types. That is safe, because the types are a subset of the runtime context. Users are told to return object literals (`async () => ({ user: await create() })`).
