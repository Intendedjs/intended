# 0007: JSX transforms and isolated DOM files

- Status: accepted
- Date: 2026-12-09

## Context

Node strips TypeScript but cannot execute JSX. Component libraries also need browser globals before their static imports run. Swapping globals between files in a worker is unsafe: libraries such as Testing Library capture `document` at import time.

## Decision

- Discover `.intent.tsx` and `.intent.jsx` alongside existing intent files. Transform project `.tsx` and `.jsx` modules with TypeScript's `transpileModule`, loaded only when JSX is encountered. TypeScript is an optional peer dependency, installed by JSX users, not a bundler. Node-only users retain zero required runtime dependencies. Ordinary JavaScript and TypeScript retain the existing Node loading path.
- Read JSX settings from the nearest `tsconfig.json`, including `extends`. Default to the automatic React runtime; support classic JSX factories and custom automatic import sources. Preserve ESM and emit inline source maps so failures and declarations point into the original file. Do not transform dependencies or compile Vue/Svelte single-file components, CSS or assets.
- Add `environment: 'node' | 'jsdom' | 'happy-dom'` to run settings, including tag-selected project settings. The default stays `node`. Resolve DOM packages from the user's project; users install their chosen implementation.
- Install a DOM before importing tests. Use `http://localhost/` as its URL, expose browser globals and event constructors, and retain Node's timers, process and other runtime infrastructure. Close the DOM after worker environment teardown.
- DOM discovery uses a fresh worker for each file. Execution uses a fresh worker for each batch and never mixes files in one batch. With `isolation: 'intent'`, each intent gets a fresh worker and DOM, and concurrent intents in different files cannot share globals. With file or serial isolation, a file's intents share its DOM and may explicitly run concurrently. Serial scheduling still uses one worker.

## Consequences

DOM suites pay worker startup costs to get correct module and global isolation. Node-only suites keep their existing worker reuse and performance. Component tests must clean up mounted components between intents when using file isolation. JSX supports React and compatible runtimes; Vue and Svelte tests can use their JavaScript component APIs or precompiled components, but their single-file compilers are separate work.

TypeScript's transform changes generated offsets. Coverage must remap JSX ranges to the original source before merging workers. This decision does not enable bundler aliases, plugins or asset loaders.
