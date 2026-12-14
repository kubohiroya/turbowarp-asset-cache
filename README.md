# TurboWarp-Asset-Cache

<img src="assets/block-icon.svg" alt="" width="48" height="48">

English | [日本語](README.ja.md)

A browser-local image, audio, and runtime-text asset cache for TurboWarp projects, with an explicit OPFS hybrid binary backing for composition hosts. It registers external files, project-local costumes/backdrops/sounds, and Temporary Variables text references for use from TurboWarp blocks or composition hosts.

Asset Cache intentionally keeps the legacy `isLoaded` and cache lifecycle semantics. It is not a general server object store: every block is marked `server.supported: false` in the format 2 manifest. Use [`@kubohiroya/turbowarp-kvs`](https://github.com/kubohiroya/turbowarp-kvs) for portable namespace/key persistence and server lowering.

`@kubohiroya/turbowarp-asset-manager` is deprecated. Composition consumers can replace its import
path with `@kubohiroya/turbowarp-asset-cache/composition` for asset registration, rendering,
playback, DOM image resources, and verified remote-cache APIs. Import binary object, bundle, and
session-backing APIs directly from `@kubohiroya/turbowarp-kvs`. Standalone projects must also
replace the extension ID `kubohiroyaassetmanager` with `kubohiroyaassetcache`; published historical
SB3 artifacts should remain pinned to their original extension.

## Minimal demo

[Open in TurboWarp Editor](https://turbowarp.org/editor?project_url=https%3A%2F%2Fkubohiroya.github.io%2Fturbowarp-asset-cache%2Fsamples%2Fshow-cached-svg.sb3) · [Download SB3](https://kubohiroya.github.io/turbowarp-asset-cache/samples/show-cached-svg.sb3)

Click the green flag to register and display the sample-owned SVG star; `Result` becomes true. Press Space to restore the costume and remove only this sample asset from memory and cache; `Result` becomes false.

In the official TurboWarp Editor, enable **Run extension without sandbox** and choose **Allow**. The SB3 embeds this repository’s distributed JavaScript. The SVG is fetched from the same GitHub Pages site; no additional extension is required.

## User Guide

For setup, safety notes, recipes, and the illustrated block guide, see the [English user guide](https://kubohiroya.github.io/turbowarp-asset-cache/) or [Japanese user guide](https://kubohiroya.github.io/turbowarp-asset-cache/ja/).

## What It Does

- registers image, audio, project asset, and runtime text resources by logical asset name;
- applies registered images or text to sprites, clones, or the stage;
- plays registered audio and supports actor animation sequences;
- offers a block-free Composition API for host extensions;
- validates SVG and remote binary inputs before use or cache writes;
- keeps story-scoped IndexedDB cache controls available for application shells.
- keeps IndexedDB as the default while allowing composition hosts to select OPFS for verified binary object bytes.

## Choose an Integration

Use the Standalone extension when a TurboWarp project should load `dist/asset-cache.js` directly and expose Asset Cache blocks in the palette.

Use the Composition API when another unsandboxed extension or application shell should import `@kubohiroya/turbowarp-asset-cache/composition`, keep its registry private, and avoid adding Asset Cache blocks to the palette.

## Requirements and Safety

Standalone use requires TurboWarp Desktop or another TurboWarp environment that can load unsandboxed custom extensions. Runtime text rendering additionally requires Temporary Variables (`lmsTempVars2`) and Animated Text (`text`).

SVG input is reject-by-default, remote binary cache entries are size/content-type/SHA-256 verified before storage, and IndexedDB is treated as an auxiliary cache rather than a secrecy boundary.

Maintainers use Node.js 24 or later with pnpm through Corepack. The package version in `package.json` is the source of truth for install examples and CDN URLs.

## Security dialog description language

Builds include a Japanese `Description[ja]` header alongside the default English
description. A supporting shared security dialog follows the Editor locale and falls back to
the original description when no translation is available. Translation does not change the `Unsandboxed: required` requirement.

## Installation

Download [`dist/asset-cache.js`](dist/asset-cache.js), then open TurboWarp Desktop and load it as a local custom extension. Enable **Run extension without sandbox** when prompted.

The built JavaScript file is committed to this repository so users do not need to install Node.js or run the build process.

The versioned npm package contains the same reviewed build:

```bash
pnpm add --save-exact @kubohiroya/turbowarp-asset-cache@0.10.2
```

Load `node_modules/@kubohiroya/turbowarp-asset-cache/dist/asset-cache.js`, or use the version-pinned CDN URL:

```text
https://cdn.jsdelivr.net/npm/@kubohiroya/turbowarp-asset-cache@0.10.2/dist/asset-cache.js
```

## Quick Start

1. Load `dist/asset-cache.js` as an unsandboxed TurboWarp extension.
2. Register a resource with `register resource [RESOURCE_ID] as asset [NAME]`.
3. Use `show asset [NAME] on this sprite`, `set stage backdrop to asset [NAME]`, or the audio blocks to consume the asset.
4. Use the cache and deletion blocks when project lifecycle or storage policy requires explicit cleanup.

## Composition Example

```js
import {createAssetManagerComposition} from '@kubohiroya/turbowarp-asset-cache/composition';

const assets = createAssetManagerComposition();
await assets.registerEmbeddedAsset({
  name: 'Opening',
  sourceName: 'opening.svg',
  mimeType: 'image/svg+xml',
  bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
});
await assets.applyToStage('Opening');
assets.releaseAll();
```

## Integration Overview

- Standalone projects should read [Runtime and Standalone Contracts](docs/runtime-contracts.md) for resource identifiers, runtime text, diagnostics, actor animation, loading compatibility, and extension ID migration notes.
- Composition hosts should read [Composition API](docs/composition-api.md) for embedded assets, structured locators, per-target image application and MIME lookup, audio voices, DOM image resources, SVG validation, story-scoped caches, verified remote binaries, binary bundles, session-only binary backing, and the standalone storage factories.
- Block users and documentation maintainers should read [Block Reference](docs/block-reference.md) for the generated block table.

## Development

```bash
npm install --global corepack@latest
corepack enable
pnpm install --frozen-lockfile
pnpm run check
```

`src/block-definitions.json` is the canonical block API source. Regenerate block documentation after changing it:

```bash
pnpm run docs
```

The build produces `dist/asset-cache.js`, `dist/extension-manifest.json`, `dist/composition.js`, and `dist/types/composition.d.ts`. The deterministic format 2 manifest records every block signature and explicitly marks the complete Asset Cache palette as browser-only. Commit rebuilt artifacts whenever extension, block metadata, or Composition source changes.

## Release

Run the local release checks before publishing:

```bash
pnpm run pack:check
pnpm run release:check
```

The npm package archive must include README, LICENSE, the Standalone bundle, the extension API manifest, the Composition bundle, and Composition type declarations.

## License

SPDX-License-Identifier: MPL-2.0
