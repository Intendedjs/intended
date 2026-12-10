# 0008: CommonJS module mocks use generation-scoped require caches

- Status: accepted
- Date: 2026-12-09

## Context

CommonJS caches modules by filename, ignoring the query tag used by ESM mock generations. Its `require` also loses the importing module's query. Removing the current guard would silently reuse real modules and leak state between generations.

## Decision

Give each mock generation a CommonJS cache. Create native Node `Module` instances with their original filenames, cache them before evaluation for cycles, and run their native loader with a generation-aware `module.require`. A synchronous cache swap lets Node's generated `require.cache` point at that generation without modifying the ordinary cache. Always restore the original cache, including after exceptions.

Use the existing synchronous load hook to expose a CommonJS entry as an ESM namespace. Its default is `module.exports`; named exports come from that object's properties. Local CommonJS dependencies share the generation cache. Built-ins and packages stay in Node's ordinary cache unless explicitly mocked. A CommonJS require of a mock receives the default value of a default-only mock, otherwise its exports object. This keeps named overrides in partial CommonJS mocks intact.

Native loading preserves filenames, strict directives, shebangs, JSON, require resolution, native error stacks and coverage offsets. The implementation depends on Node's longstanding `Module.load` and `Module._cache` internals; integration tests in both worker pools guard that boundary.

CommonJS dynamic `import()` and explicitly created `createRequire` functions retain Node's ordinary loader. They do not inherit a generation. Requiring a local ES module from a mocked CommonJS graph is rejected rather than silently sharing it; mock that dependency explicitly or use an ESM version of the code under test. These mixed-loader extensions are separate work.
