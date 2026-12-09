---
name: CommonJS asset paths
description: Runtime asset path resolution for the API's esbuild CommonJS production bundle.
---

esbuild's CommonJS output does not preserve `import.meta.url`; using it to derive runtime asset paths can crash before the API starts.

**Why:** Preview runs the TypeScript source as ESM, while publishing runs a bundled CommonJS file, so a path expression can work in Preview and fail only on publish.

**How to apply:** For runtime files in the API, resolve from `process.cwd()` and check the package-root and workspace-root layouts instead of relying on `import.meta.url`.
