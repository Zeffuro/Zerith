# Zerith

Zerith is a TypeScript monorepo for visual-novel style games: a reusable runtime core, a desktop authoring editor, and web and desktop players with export tools.

![Zerith editor showing the scene timeline, project explorer, and live preview](.github/assets/editor-preview.png)

The public docs are intentionally small. The source of truth is the code, package scripts, schemas, tests, fixture guard, and CI workflow.

## Packages

- `packages/core` (`@zeffuro/zerith-core`): runtime engine, command schemas, content helpers, save/backlog/localization/story-graph utilities.
- `packages/editor` (`zerith-editor`): Tauri + React desktop workbench for authoring projects, assets, localization, validation, export, Git, and plugins.
- `packages/player` (`@zeffuro/zerith-player`): web and desktop runtimes, build scripts, and packaged-game export tools.
- `games/classic-vn-starter`: canonical starter fixture for new-project and export flows.
- `games/example-game`: first-party showcase fixture used for example deploy/runtime coverage.
- [The Last Table](games/the-last-table/README.md) is a short branching visual novel with English and French story text and recorded dialogue cues.

Choose **A quiet conversation** in the showcase for a short branching café story with expressive characters and free creator-made backgrounds. Its [asset credits](games/example-game/assets/README.md) include sources for finding more art and audio.

## Quick Start

```bash
npm ci
npm run dev:player
```

`npm run dev:player` launches the player against `games/classic-vn-starter`.

For the desktop editor:

```bash
npm run dev:editor
```

The editor uses Tauri, so local desktop development also needs the Rust/Tauri prerequisites for your platform.

See the [plugin SDK](docs/PLUGIN_SDK.md) for local Editor packages and Core runtime starter templates.

## Build And Verify

```bash
npm run lint
npm test
npm run build
npm run test:fixture-policy
```

CI runs the fixture policy guard, lint, Vitest, CI-safe Playwright editor smoke, package builds, export parity smoke, and exported runtime smoke for the approved fixtures.

Browser checks create isolated profiles in the system temporary directory and remove them after closing the browser, including failed checks. Set `ZERITH_TEST_PROFILE_DIR` to choose another location or `ZERITH_KEEP_TEST_PROFILES=1` to retain profiles for debugging. Logs and screenshots remain in the test output directory. `npm run test:visual:profiles` verifies profile cleanup.

Browser checks start fresh servers to keep application and test modules consistent. Set `ZERITH_REUSE_TEST_SERVERS=1` to reuse a server that has not received source updates.

## Export A Game

```bash
npm run build:game -- --game=games/classic-vn-starter
npm run build:game:zip -- --game=games/classic-vn-starter
```

The player build defaults to portable relative asset paths for itch/subpath hosting. See `packages/player/README.md` for the export switches.

## Current Boundaries

- Use `games/classic-vn-starter` for starter flows and `games/example-game` for showcase/deploy flows.
- GitHub Pages builds the browser editor and example game together. The in-editor dual-site export profile remains planned.
- Story Map shows routes from saved and draft scenes. Fit the graph, inspect a connection, and open the command that owns it.
- Full browser editor parity and plugin marketplace discovery remain planned.
- Dialogue voice attachments and per-line auto-advance profiles are stored as metadata; runtime playback support remains planned.
- Keep new public documentation compact and backed by commands, schemas, tests, or generated/checkable facts.
