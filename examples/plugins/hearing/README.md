# The Hall Key Hearing

The key to a community hall has gone missing before an evening class. Investigate two records, hear a volunteer's account, and present evidence that bears on the recorded statement. The signed key log can correct the return time. The committee still has to find the key.

## Run the hearing

From the repository root with workspace dependencies installed:

```sh
npm run build --workspace=@zeffuro/zerith-core
node node_modules/vite/bin/vite.js examples/plugins/hearing --host 127.0.0.1 --port 1425 --strictPort
```

Open [the hearing](http://127.0.0.1:1425/). Try the visitor sheet and the signed key log. The challenge checks that you have heard Rowan and inspected the selected record. The visitor sheet is an observation about a delivery. The key log supports a challenge to the return time. Restart hearing clears this session. Deactivate plugin retires its handlers and leaves the final notes visible. Reload the page to start a new session.

## Author the commands

Install [the Editor package manifest](editor/plugin.json) using the [plugin SDK install steps](../../../docs/PLUGIN_SDK.md#install-the-editor-starter). Use the manifest in this directory's `editor/` package and look for **Hall Key Hearing** in the installed list. In a scene, insert these commands from **Add Command**:

| Command | Default fields | Runtime effect |
| --- | --- | --- |
| Observe Evidence | `evidenceId: "key-log"` | Record an observation. Use `visitor-sheet` for the delivery record. |
| Record Statement | `statementId: "key-return"` | Record Rowan's account. |
| Check Challenge | `evidenceId: "key-log"`, `statementId: "key-return"` | Record whether the observed evidence supports challenging the recorded account. |

The timeline shows the IDs. Edit the values in scene JSON and save the scene normally. The Editor module is self-contained and contributes command metadata. It can be deactivated without removing saved command nodes.

The [runtime module](runtime/index.mjs) is registered explicitly by the [custom host](host.mjs). Its handlers keep observations, statements and the most recent challenge in an engine state variable. The host runs commands directly from its HTML controls. Editor Preview and stock Player exports have no handler for these IDs. The demo has in-memory state and no narrative save, load or checkpoint support.

## Verify

```sh
node --test examples/plugins/hearing/hearing.test.mjs
node node_modules/@playwright/test/cli.js test -c examples/plugins/hearing/playwright.config.mjs
```

The browser check requires the Core build and Playwright Chromium. It starts the hearing server on port 1425.
