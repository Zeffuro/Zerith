# @zeffuro/zerith-core

Runtime engine, schemas, and content utilities for Zerith visual novel projects.

See the [command reference](COMMANDS.md) for every built-in command, schema fields and validated examples. After building core, run `npm run docs:commands` from the repository root to regenerate it, or `npm run check:commands` to verify it.

```ts
import { parseSceneFile } from '@zeffuro/zerith-core/schemas';
import { analyzeStoryGraph } from '@zeffuro/zerith-core/utils/StoryGraph';
```

`parseSceneFile` and `validateScript` preserve additional own JSON fields on built-in commands and scene metadata. Registered custom schemas control their complete parsed output, including transforms and deliberate field removal.

The default bootstrap loads detached, immutable scene and macro content through `SceneManager.loadOwnedContent`. Explicit replacements create new content versions. The legacy mutable `loadScenes` API remains available for integrations.

Settled dialogue and shown choices create up to 128 checkpoints, bounded by separate 16 MiB logical state and source pools. Checkpoints restore narrative variables, complete inventory entries, history, presentation, background music and looping effects. Global read progress and player preferences persist. Handler or source changes can retire history when safe restoration is unavailable.

```ts
const previous = engine.checkpoints.backTarget();
if (previous) await engine.restoreCheckpoint(previous);
```

The player exposes Step back, PageUp and Earlier moments. New schema 3 saves include complete inventory and story audio, plus optional pooled history of up to 16 interactions within 8 MiB. Invalid optional history is discarded while a valid primary save remains loadable. If storage rejects optional history for quota, saving retries the complete primary state once and reports the omission. Versions 0–2 remain readable.

Native dialogue records read progress by authored scene or macro name and stable line ID. Generated commands, unidentified lines and duplicate IDs within one unit stay untracked. Read-only skip stops at these lines. `engine.readProgress.getAllAuthored?.()` exposes the source-specific records; save/load and rollback preserve them globally. Existing legacy records and APIs remain available separately. Legacy records are not promoted because they cannot reliably identify the authored source; new records start on a genuine reveal. Direct legacy handler integrations can explicitly select `DialogueConfig.authoredRead: false`.

Preview hosts can supply `authoredReadStorageKey` to isolate projects, `untrackedReadScenes` to exclude synthetic scenes, or `authoredReadTracking: false` when a reliable scope is unavailable. These bootstrap options leave the storage provider, legacy progress, saves and preferences in place.

Manifest `localization.profiles` supports locale-specific fonts, image substitutions and voice references indexed by namespace and line ID. Story source and read identities stay stable across language selection. `collectLocaleResourceDependencies`, available from `@zeffuro/zerith-core/utils/ContentCompiler`, includes these assets in compiled exports.

The desktop editor is released separately as GitHub installer artifacts.
