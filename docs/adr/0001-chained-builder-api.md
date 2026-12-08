# 0001: Chained builder instead of statement-style steps

- Status: accepted
- Date: 2026-12-07

## Context

PRD v0.1 proposed `intent(title, ({ given, when, then }) => { given(...); when(...); then(...) })`. Goal G1 requires the compiler to infer the accumulated context at each step with no annotations. TypeScript cannot carry a type from one statement to a sibling statement, so that API can never meet G1.

## Decision

Steps chain: `intent(title).given(...).when(...).then(...)`. Each method returns a builder typed with the merged context. Separate interfaces per phase (`IntentStart`, `AfterGiven`, `AfterWhen`, `AfterThen`) make out-of-order steps a type error. The runtime checks the order too, for JavaScript users.

## Consequences

- Full inference, verified by `test/types.test-d.ts` up to 10-step chains.
- Step order errors appear in the editor.
- Reusable steps are values (`step(title, fn)`) with a typed context requirement.
- The single-step form `intent(title, fn)` covers trivial tests.
