# The Last Table

Two friends close a café for the last time. The key can go back to its owner. The blue book is harder to let go of.

Open `games/the-last-table` as a project in Zerith Editor and run **Play Preview** from `scenes/closing.zerith`. The chapter takes a few minutes to play. Its two routes share an opening and a closing beat. The **Localization** workspace contains the English and French dialogue and choice labels. Two short English recordings demonstrate line-specific voices and History replay.

To play the exported chapter, use **File → Export Game → Itch.io HTML5**. You can also build the ZIP from the repository root.

```sh
npm run build --workspace=@zeffuro/zerith-core
node packages/player/scripts/build-game.mjs --game=games/the-last-table --outDir=dist/the-last-table --zip --zipFile=dist/the-last-table.zip --base=./
```

Serve the output directory over HTTP, or extract the ZIP and serve the extracted files.

- Save at the decision, pick a route, then **Step back** from the pause menu to try the other route. Reload and choose **Load** on the title screen to restore the decision.
- Open **History** after either spoken “Ready?” to replay the recording. In **Settings**, try **Auto-Advance**, or select **Read text only** and hold **Ctrl** on a return visit to skip previously read lines. Both pause at the decision.
- Change **Language** to `fr` in **Settings** for French story text and choices.

Open `data/macros.json` to see the title and scene transition from reusable compositions. [Asset credits](assets/CREDITS.txt)
