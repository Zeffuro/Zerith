# Zerith plugin SDK

Zerith has two plugin APIs at version 1. An **Editor plugin** adds authoring tools. A **runtime plugin** gives an engine instance behavior. The starters share the `example.set-marker` command and can be tried independently.

| Starter | What it does |
| --- | --- |
| [Editor Marker](../examples/plugins/editor-command/) | Adds **Set Story Marker** to the scene timeline with a default value and a summary. |
| [Runtime Marker](../examples/plugins/runtime-command/) | Registers a handler that stores the command's text in the engine's `example.marker` variable. |
| [The Hall Key Hearing](../examples/plugins/hearing/) | Adds optional observation, testimony and challenge commands with an original mystery in a custom runtime host. |

## Install the Editor starter

1. In the desktop Editor, open **Settings → Plugins → Inspect Manifest...** and select the starter's [plugin.json](../examples/plugins/editor-command/plugin.json).
2. Select **Copy Source Record** and save the pasted text as a local `.json` file. Inspect that file with **Inspect Manifest...**.
3. Select **Copy Package...** and choose an install parent outside the starter directory. The Editor creates a package subfolder and writes its installed source record.
4. Under **Installed Package Loader**, select **Load Folder...** and choose the install parent. The loader scans its immediate package subfolders.
5. Confirm that **Editor Marker Starter** is active. Open a scene and use **Add Command** to insert **Set Story Marker**. Its **Arrival** summary comes from the command's `value` field. Load the installed parent again in a new Editor session.

Inspecting a manifest and copying a package work with data. Loading executes the entry, including its top-level code, in the Editor's environment. Choose a folder containing code you trust. Capability labels describe contributions. They grant no isolation. Installation records include local paths and hashes of the copied files. The loader checks recorded files before it imports the entry. Legacy records without hashes skip that check. These hashes detect changes to recorded bytes. Keep publisher verification separate.

The package's `entry` is a relative path to a self-contained JavaScript ES module. The installed entry loads from a Blob URL. Bundle package-relative dependencies into that entry. The starter is already a single dependency-free module.

## Write an Editor plugin

Define `id`, `name`, `version`, `pluginApiVersion`, and `entry` in the package manifest. Export the contribution as the module's default export and include its manifest again. The loader compares IDs, versions, API versions, and entries. Keep those fields in sync. The optional `zerithVersion` field describes compatibility and is informational.

- In `commands`, choose a unique namespaced `type` and provide a `label`. `createDefault` supplies the new node, and `getSummary` formats its timeline summary. The node is ordinary command JSON. The starter's value can be edited in scene source.
- A command can also provide a Zod `schema` and a React `Inspector`. The [Editor contribution types](../packages/editor/src/plugins/types.ts) describe the optional fields and the Inspector props. An Inspector that uses hooks needs the Editor's React instance. A command schema belongs to its unique command type. The starter leaves field validation to its runtime handler.
- Use synchronous `activate(api)` for setup. Declare commands in `commands` or register them with `api.registerCommandPlugin`. Return a synchronous cleanup function for resources you create. The optional `deactivate` hook is synchronous too.
- Deactivate from **Settings → Plugins** to remove the package's command metadata and schemas. Saved custom command nodes are preserved. Load the installed parent again to reactivate. For changed code, copy into a new install parent and load that parent after deactivation.

## Run the runtime starter

From the repository root, after installing the workspace dependencies:

```sh
npm run build --workspace=@zeffuro/zerith-core
node node_modules/vite/bin/vite.js examples/plugins/runtime-command --host 127.0.0.1 --port 1424 --strictPort
```

Open [the runtime starter](http://127.0.0.1:1424/). Select **Run marker command** to see **Arrival**, then select **Deactivate plugin**.

Use the [runtime module](../examples/plugins/runtime-command/index.mjs) in a host that imports `@zeffuro/zerith-core`. After bootstrapping your engine and before running commands that depend on the plugin, await `engine.registerPlugin(plugin)`. The context provides the engine, `registerHandler`, and `registerPanel`. Register through the context to attach resources to that plugin's lifetime.

```js
import markerPlugin from './index.mjs';

await engine.registerPlugin(markerPlugin);
await engine.runCommand({ type: 'example.set-marker', value: 'Arrival' });
console.log(engine.getState('example.marker')); // Arrival
await engine.deactivatePlugin(markerPlugin.manifest.id);
```

The [runtime API types](../packages/core/src/types/RuntimePlugin.ts) are exported by Core. Runtime activation can be asynchronous and may return a cleanup function or an object with `cleanup` or `dispose`. Use cleanup for subscriptions and timers you create yourself. Deactivation retires registered handlers and panels and runs the teardown hooks. Destroying the engine closes its plugins as well. Hosts that manage multiple plugins can also use Core's [runtime discovery helpers](../packages/core/src/utils/RuntimePluginDiscovery.ts) with their own explicit load callbacks.

Editor Preview and stock Player exports start with built-in handlers. Executing a custom command requires a host that registers its runtime plugin. The default narrative save, restore, and checkpoint paths require an engine with only supported built-in handlers. The sample demonstrates command dispatch and teardown at the host boundary.
