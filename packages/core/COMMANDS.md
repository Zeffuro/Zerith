# Command reference

Scenes execute ordered command lists. Durations use milliseconds. Asset URLs and macro, scene, label and item names in examples must match your project.

These tables list schema-recognized fields. Every example is validated against its built-in command schema. Optional fields have `?`; nested `Command` values use these same command types.

## dialogue

Show a speaker and line, then wait for player or automatic advancement.

An empty speaker displays Narrator. instant bypasses typing and inline waits/prompts. Auto-forward waits for the attached recording, then its reading delay. expressionRef changes an already shown sprite; attached voice suppresses typing blips.

| Field | Type |
| --- | --- |
| `autoAdvanceProfile?` | string |
| `backlogVisibility?` | "hide" or "show" |
| `expressionRef?` | string |
| `instant?` | boolean |
| `lineId?` | string |
| `portraitSide?` | "left" or "right" |
| `presentation?` | { cues?: Array<{ at: number; effect: "camera" command or "flash" command or "sfx" command or "shake" command }>; endPose?: string; startPose?: string; talkAnimation?: false or string } |
| `speaker` | string |
| `tags?` | Array<string> |
| `text` | string |
| `voice?` | string or { assetUrl: string; cue?: string; onAdvance?: "continue" or "stop"; volume?: number } |

```json
{
  "type": "dialogue",
  "speaker": "John",
  "text": "We have time.",
  "lineId": "example.time"
}
```

## choice

Show options and execute the selected option’s commands before the remaining scene.

Use a nonempty option list. Option all, any, onceOnly, replayable and analytics fields currently remain metadata; they do not hide, disable or constrain runtime choices.

| Field | Type |
| --- | --- |
| `analyticsLabel?` | string |
| `id?` | string |
| `options` | Array<{ all?: Array<{ key: string; op?: "eq" or "neq" or "gt" or "gte" or "lt" or "lte"; source?: string; value?: JSON value }>; analyticsLabel?: string; any?: Array<{ key: string; op?: "eq" or "neq" or "gt" or "gte" or "lt" or "lte"; source?: string; value?: JSON value }>; commands?: Array<Command>; id?: string; label: string; labelId?: string; onceOnly?: boolean; replayable?: boolean }> |

```json
{
  "type": "choice",
  "id": "example.route",
  "options": [
    {
      "id": "stay",
      "label": "Stay",
      "labelId": "example.stay",
      "commands": [
        {
          "type": "dialogue",
          "speaker": "John",
          "text": "We have time.",
          "lineId": "example.time"
        }
      ]
    }
  ]
}
```

## background

Replace the background image.

The image is stretched to the display dimensions. Loading finishes before playback continues. Add optional altText for important visual details.

| Field | Type |
| --- | --- |
| `altText?` | string |
| `assetUrl` | string |

```json
{
  "type": "background",
  "assetUrl": "/assets/bg/cafe-evening.webp",
  "altText": "The café chairs are stacked and the door is chained."
}
```

## bgm

Play, pause, resume or stop the music track. Audio-sheet cue references are supported.

Ordinary files default to looping and volume 0.5. Audio-sheet cue loop metadata can override the looping default. Music continues independently of later commands.

| Field | Type |
| --- | --- |
| `action` | "play" or "stop" or "pause" or "resume" |
| `assetUrl?` | string |
| `loop?` | boolean |
| `volume?` | number |

```json
{
  "type": "bgm",
  "action": "play",
  "assetUrl": "/assets/music/theme.ogg",
  "loop": true,
  "volume": 0.5
}
```

## sfx

Play a sound effect or audio-sheet cue.

Default volume is 0.8. Playback starts without waiting for the clip to finish. Audio-sheet cue syntax is sheet.json:cueName.

| Field | Type |
| --- | --- |
| `assetUrl` | string |
| `volume?` | number |

```json
{
  "type": "sfx",
  "assetUrl": "/assets/sfx/blipSelect.wav",
  "volume": 0.5
}
```

## transition

Fade the black overlay in or out.

fade_out makes black opaque; fade_in removes black. Default duration is 500 ms. A zero duration or reduced motion applies the final opacity immediately.

| Field | Type |
| --- | --- |
| `action` | "fade_out" or "fade_in" |
| `duration?` | number |

```json
{
  "type": "transition",
  "action": "fade_out",
  "duration": 300
}
```

## scene_change

Fade out, change the background and fade back in.

This replaces the background in the current scene. Default total duration is 1000 ms, split between fades. The current handler also treats zero as the default. Optional altText describes the new background.

| Field | Type |
| --- | --- |
| `altText?` | string |
| `assetUrl` | string |
| `duration?` | number |

```json
{
  "type": "scene_change",
  "assetUrl": "/assets/bg/cafe-evening.webp",
  "duration": 400
}
```

## shake

Shake the scene, optionally waiting until it finishes.

Defaults: duration 500 ms, intensity 10, wait false. Reduced motion suppresses shaking.

| Field | Type |
| --- | --- |
| `duration?` | number |
| `intensity?` | number |
| `wait?` | boolean |

```json
{
  "type": "shake",
  "duration": 150,
  "intensity": 6,
  "wait": false
}
```

## wait

Pause command playback for a duration in milliseconds.

A nonpositive duration completes immediately.

| Field | Type |
| --- | --- |
| `duration` | number |

```json
{
  "type": "wait",
  "duration": 250
}
```

## set

Set, add, subtract or toggle a narrative variable.

The default operation is set. Omitting its value deletes the variable. For numeric add/sub, the default current value is 0 and operand is 1; supply numeric values. Toggle uses truthiness.

| Field | Type |
| --- | --- |
| `key` | string |
| `op?` | "set" or "add" or "sub" or "toggle" |
| `value?` | JSON value |

```json
{
  "type": "set",
  "key": "trust",
  "op": "add",
  "value": 1
}
```

## if

Evaluate conditions and inject the matching branch.

Condition precedence is all, then any, then a single key. The default comparison is eq; an omitted value tests truthiness. source items/evidence tests inventory membership; other sources read narrative state.

| Field | Type |
| --- | --- |
| `all?` | Array<{ key: string; op?: "eq" or "neq" or "gt" or "gte" or "lt" or "lte"; source?: string; value?: JSON value }> |
| `any?` | Array<{ key: string; op?: "eq" or "neq" or "gt" or "gte" or "lt" or "lte"; source?: string; value?: JSON value }> |
| `key?` | string |
| `onFalse?` | Array<Command> |
| `onTrue?` | Array<Command> |
| `op?` | "eq" or "neq" or "gt" or "gte" or "lt" or "lte" |
| `source?` | string |
| `value?` | JSON value |

```json
{
  "type": "if",
  "key": "trust",
  "op": "gte",
  "value": 1,
  "onTrue": [
    {
      "type": "dialogue",
      "speaker": "John",
      "text": "We have time.",
      "lineId": "example.time"
    }
  ]
}
```

## while

Repeat a body while its condition holds, with an iteration limit.

Conditions use the same precedence and comparisons as if. The condition is rechecked after each body. The default iteration limit is 10000.

| Field | Type |
| --- | --- |
| `all?` | Array<{ key: string; op?: "eq" or "neq" or "gt" or "gte" or "lt" or "lte"; source?: string; value?: JSON value }> |
| `any?` | Array<{ key: string; op?: "eq" or "neq" or "gt" or "gte" or "lt" or "lte"; source?: string; value?: JSON value }> |
| `body?` | Array<Command> |
| `key?` | string |
| `maxIterations?` | number |
| `op?` | "eq" or "neq" or "gt" or "gte" or "lt" or "lte" |
| `source?` | string |
| `value?` | JSON value |

```json
{
  "type": "while",
  "key": "keepGoing",
  "value": true,
  "maxIterations": 3,
  "body": [
    {
      "type": "set",
      "key": "keepGoing",
      "value": false
    }
  ]
}
```

## for

Expand an inclusive numeric range, assigning the iterator before each body.

Defaults: iterator i, from 0, to 0, step 1. The end is inclusive and negative steps are supported. Bounds must be finite numbers and step must be nonzero and make finite numeric progress. Eager expansion is limited to 50000 commands, including generated iterator assignments; excessive ranges fail before execution.

| Field | Type |
| --- | --- |
| `body?` | Array<Command> |
| `from?` | number |
| `iterator?` | string |
| `step?` | number |
| `to?` | number |

```json
{
  "type": "for",
  "iterator": "i",
  "from": 0,
  "to": 2,
  "step": 1,
  "body": [
    {
      "type": "dialogue",
      "speaker": "John",
      "text": "We have time.",
      "lineId": "example.time"
    }
  ]
}
```

## jump

Load a named scene.

The destination scene starts from its beginning. Narrative variables persist.

| Field | Type |
| --- | --- |
| `to` | string |

```json
{
  "type": "jump",
  "to": "ending"
}
```

## goto

Move to a named label in the current runtime scene.

A missing label warns. Label search is limited to the current runtime scene; arbitrary nested/injected-label navigation is not guaranteed.

| Field | Type |
| --- | --- |
| `label` | string |

```json
{
  "type": "goto",
  "label": "resume"
}
```

## label

Declare a target for goto.

Labels do nothing when executed; they identify navigation targets.

| Field | Type |
| --- | --- |
| `name` | string |

```json
{
  "type": "label",
  "name": "resume"
}
```

## block

Inject an ordered group of commands.

Commands are prepended before remaining playback, in their original order.

| Field | Type |
| --- | --- |
| `commands` | Array<Command> |

```json
{
  "type": "block",
  "commands": [
    {
      "type": "dialogue",
      "speaker": "John",
      "text": "We have time.",
      "lineId": "example.time"
    }
  ]
}
```

## call

Inject a named macro template.

Calls prepend macro commands inline; they do not create a separate runtime return stack. A missing macro warns.

| Field | Type |
| --- | --- |
| `name` | string |

```json
{
  "type": "call",
  "name": "prepare_scene"
}
```

## sprite

Show, hide, move, pose or animate a character sprite.

wait applies only to nonlooping animation. Looping animation never waits. Show/hide fades and movement await completion regardless of wait. The default movement/fade duration is 300 ms. Reduced motion applies movement and fades immediately, holds loops on one frame, and finishes nonlooping animations on their last frame. Optional altText describes the visual change.

| Field | Type |
| --- | --- |
| `action` | "show" or "hide" or "move" or "pose" or "animate" |
| `altText?` | string |
| `anchorX?` | number |
| `anchorY?` | number |
| `animation?` | string |
| `assetUrl?` | string |
| `duration?` | number |
| `fit?` | "contain" or "cover" or "stretch" |
| `flip?` | boolean |
| `heightRatio?` | number |
| `id` | string |
| `pose?` | string |
| `scaleX?` | number |
| `scaleY?` | number |
| `transition?` | "instant" or "fade" |
| `wait?` | boolean |
| `widthRatio?` | number |
| `x?` | number |
| `xRatio?` | number |
| `y?` | number |
| `yRatio?` | number |
| `zIndex?` | number |

```json
{
  "type": "sprite",
  "action": "show",
  "id": "juno",
  "pose": "normal",
  "xRatio": 0.3
}
```

## flash

Flash a color over the scene, optionally waiting for completion.

Defaults: white, duration 200 ms, wait false. Reduced motion suppresses flashes.

| Field | Type |
| --- | --- |
| `color?` | number |
| `duration?` | number |
| `wait?` | boolean |

```json
{
  "type": "flash",
  "color": 16777215,
  "duration": 100,
  "wait": false
}
```

## camera

Move to a temporary framing of the world layers, hold, and return.

xRatio and yRatio choose the point to center on, constrained to the stage edges. Zoom ranges from 1 to 8. Duration is the time for each leg of the move. Playback waits for both legs and the hold. With reduced motion, the shot cuts in and out.

| Field | Type |
| --- | --- |
| `duration?` | number |
| `hold?` | number |
| `motion?` | "ease" or "linear" |
| `xRatio?` | number |
| `yRatio?` | number |
| `zoom?` | number |

```json
{
  "type": "camera",
  "xRatio": 0.7,
  "yRatio": 0.5,
  "zoom": 1.6,
  "duration": 350,
  "hold": 900
}
```

## screen_text

Show a timed card, title, or caption over the scene.

Playback waits for the text to disappear. Text supports variable interpolation. Captions appear near the bottom of the stage.

| Field | Type |
| --- | --- |
| `duration?` | number |
| `style?` | "card" or "title" or "caption" |
| `text` | string |

```json
{
  "type": "screen_text",
  "style": "title",
  "text": "The next morning",
  "duration": 1800
}
```

## weather

Start, stop or clear a named weather effect.

Defaults to starting rain. Reusing an ID replaces that effect; stop targets one ID and clear removes all. Fades are nonblocking milliseconds. Speed/wind use pixels per second; angle uses degrees. Reduced motion freezes the particles and applies opacity changes immediately.

| Field | Type |
| --- | --- |
| `action?` | "start" or "stop" or "clear" |
| `alpha?` | number |
| `angle?` | number |
| `color?` | number |
| `density?` | number |
| `fadeIn?` | number |
| `fadeOut?` | number |
| `id?` | string |
| `layer?` | string |
| `preset?` | "ash" or "ashfall" or "blizzard" or "drizzle" or "embers" or "heavy_rain" or "rain" or "snow" or "snowfall" or "storm" |
| `size?` | number |
| `speed?` | number |
| `wind?` | number |

```json
{
  "type": "weather",
  "action": "start",
  "preset": "rain",
  "id": "rain"
}
```

## item

Add, remove or update an inventory item.

Add requires a declared item. Update changes an existing inventory item and does not add one.

| Field | Type |
| --- | --- |
| `action` | "add" or "remove" or "update" |
| `changes?` | Record<string, JSON value> |
| `id` | string |

```json
{
  "type": "item",
  "action": "add",
  "id": "letter"
}
```

## Alternative descriptions

Give important backgrounds, scene changes and sprite actions an optional `altText` (plain text, up to 500 characters). Describe what the image or action tells the player. Leave decorative changes blank. The description is announced when the visual command succeeds. Loading a save or stepping back restores the stage quietly.

Preview exposes descriptions to assistive technology. The exported Player announces them with Dialogue announcements enabled and reads them with Self-voicing enabled.

## Dialogue details

`lineId` and choice `labelId` provide stable localization identities. Give every localizable line or option an ID. Dialogue `expressionRef` uses `characterId.poseName`; `backlogVisibility: "hide"` omits a displayed line from history.

`voice` accepts an asset URL or `{assetUrl, cue?, volume?, onAdvance?}`. `cue` selects a cue from an audio-sheet JSON descriptor. Recorded dialogue stops on advance by default; `onAdvance: "continue"` retains an already playing recording until it finishes, another voiced line starts, or the game stops. Typing blips use character/default blip settings separately.

`presentation.startPose` and `presentation.endPose` use `characterId.poseName` for sprites already on stage. Start pose takes precedence over `expressionRef`. A named `talkAnimation` overrides the speaker’s default during text reveal and uses the chosen animation’s loop setting. Set it to `false` to turn it off for this line.

Each of up to 16 `presentation.cues` sets an `at` offset (0–60000 ms from the start of text reveal) and an `effect` using `camera`, `flash`, `shake`, or `sfx`. Cues run in offset order and ties follow the list. Each starts at its offset or when the preceding effect finishes, whichever is later. Flash and shake wait for completion. A sound cue starts without waiting for the recording to finish.

The line settles after the text, cues, and closing pose. Fast-forward clears remaining cues and applies the closing pose. Restoring a settled line uses the saved stage and text.

`tags`, choice `analyticsLabel` and dialogue `autoAdvanceProfile` are content metadata. `autoAdvanceProfile` currently does not select runtime timing profiles. Auto-forward is controlled by player settings.

## Writer source

Writer files compile into these same JSON commands. Dialogue, choices, conditions, assignments, labels, jumps and macro calls have compact syntax. Other built-in or plugin commands use `command` followed by a JSON object.

```text
scene intro
namespace scene.intro
command {"type":"background","assetUrl":"/assets/bg/cafe-evening.webp","altText":"The café chairs are stacked and the door is chained."}
john: "We have time." [lineId="example.time", presentation={"startPose":"john.calm","cues":[{"at":300,"effect":{"type":"flash","duration":100}}]}]
command {"type":"wait","duration":250}
```

A choice can retain a complete JSON option with `- option {"label":"Stay","labelId":"example.stay","commands":[]}`. This form has no trailing colon or separate indented body; its JSON object contains the body and any additional option fields.
