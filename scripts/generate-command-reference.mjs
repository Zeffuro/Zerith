import fs from 'node:fs';
import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { BuiltInCommandTypes } from '@zeffuro/zerith-core/types';
import { z } from 'zod';

const line = { type: 'dialogue', speaker: 'John', text: 'We have time.', lineId: 'example.time' };
const entries = {
    dialogue: ['Show a speaker and line, then wait for player or automatic advancement.', line],
    choice: ['Show options and execute the selected option’s commands before the remaining scene.', { type: 'choice', id: 'example.route', options: [{ id: 'stay', label: 'Stay', labelId: 'example.stay', commands: [line] }] }],
    background: ['Replace the background image.', { type: 'background', assetUrl: '/assets/bg/cafe-evening.webp', altText: 'The café chairs are stacked and the door is chained.' }],
    bgm: ['Play, pause, resume or stop the music track. Audio-sheet cue references are supported.', { type: 'bgm', action: 'play', assetUrl: '/assets/music/theme.ogg', loop: true, volume: 0.5 }],
    sfx: ['Play a sound effect or audio-sheet cue.', { type: 'sfx', assetUrl: '/assets/sfx/blipSelect.wav', volume: 0.5 }],
    transition: ['Fade the black overlay in or out.', { type: 'transition', action: 'fade_out', duration: 300 }],
    scene_change: ['Fade out, change the background and fade back in.', { type: 'scene_change', assetUrl: '/assets/bg/cafe-evening.webp', duration: 400 }],
    shake: ['Shake the scene, optionally waiting until it finishes.', { type: 'shake', duration: 150, intensity: 6, wait: false }],
    wait: ['Pause command playback for a duration in milliseconds.', { type: 'wait', duration: 250 }],
    set: ['Set, add, subtract or toggle a narrative variable.', { type: 'set', key: 'trust', op: 'add', value: 1 }],
    if: ['Evaluate conditions and inject the matching branch.', { type: 'if', key: 'trust', op: 'gte', value: 1, onTrue: [line] }],
    while: ['Repeat a body while its condition holds, with an iteration limit.', { type: 'while', key: 'keepGoing', value: true, maxIterations: 3, body: [{ type: 'set', key: 'keepGoing', value: false }] }],
    for: ['Expand an inclusive numeric range, assigning the iterator before each body.', { type: 'for', iterator: 'i', from: 0, to: 2, step: 1, body: [line] }],
    jump: ['Load a named scene.', { type: 'jump', to: 'ending' }],
    goto: ['Move to a named label in the current runtime scene.', { type: 'goto', label: 'resume' }],
    label: ['Declare a target for goto.', { type: 'label', name: 'resume' }],
    block: ['Inject an ordered group of commands.', { type: 'block', commands: [line] }],
    call: ['Inject a named macro template.', { type: 'call', name: 'prepare_scene' }],
    sprite: ['Show, hide, move, pose or animate a character sprite.', { type: 'sprite', action: 'show', id: 'juno', pose: 'normal', xRatio: 0.3 }],
    flash: ['Flash a color over the scene, optionally waiting for completion.', { type: 'flash', color: 16777215, duration: 100, wait: false }],
    camera: ['Move to a temporary framing of the world layers, hold, and return.', { type: 'camera', xRatio: 0.7, yRatio: 0.5, zoom: 1.6, duration: 350, hold: 900 }],
    screen_text: ['Show a timed card, title, or caption over the scene.', { type: 'screen_text', style: 'title', text: 'The next morning', duration: 1800 }],
    weather: ['Start, stop or clear a named weather effect.', { type: 'weather', action: 'start', preset: 'rain', id: 'rain' }],
    item: ['Add, remove or update an inventory item.', { type: 'item', action: 'add', id: 'letter' }],
};

const notes = {
    dialogue: 'An empty speaker displays Narrator. instant bypasses typing and inline waits/prompts. Auto-forward waits for the attached recording, then its reading delay. expressionRef changes an already shown sprite; attached voice suppresses typing blips.',
    choice: 'Use a nonempty option list. Option all, any, onceOnly, replayable and analytics fields currently remain metadata; they do not hide, disable or constrain runtime choices.',
    background: 'The image is stretched to the display dimensions. Loading finishes before playback continues. Add optional altText for important visual details.',
    bgm: 'Ordinary files default to looping and volume 0.5. Audio-sheet cue loop metadata can override the looping default. Music continues independently of later commands.',
    sfx: 'Default volume is 0.8. Playback starts without waiting for the clip to finish. Audio-sheet cue syntax is sheet.json:cueName.',
    transition: 'fade_out makes black opaque; fade_in removes black. Default duration is 500 ms. A zero duration or reduced motion applies the final opacity immediately.',
    scene_change: 'This replaces the background in the current scene. Default total duration is 1000 ms, split between fades. The current handler also treats zero as the default. Optional altText describes the new background.',
    shake: 'Defaults: duration 500 ms, intensity 10, wait false. Reduced motion suppresses shaking.',
    flash: 'Defaults: white, duration 200 ms, wait false. Reduced motion suppresses flashes.',
    camera: 'xRatio and yRatio choose the point to center on, constrained to the stage edges. Zoom ranges from 1 to 8. Duration is the time for each leg of the move. Playback waits for both legs and the hold. With reduced motion, the shot cuts in and out.',
    screen_text: 'Playback waits for the text to disappear. Text supports variable interpolation. Captions appear near the bottom of the stage.',
    wait: 'A nonpositive duration completes immediately.',
    set: 'The default operation is set. Omitting its value deletes the variable. For numeric add/sub, the default current value is 0 and operand is 1; supply numeric values. Toggle uses truthiness.',
    if: 'Condition precedence is all, then any, then a single key. The default comparison is eq; an omitted value tests truthiness. source items/evidence tests inventory membership; other sources read narrative state.',
    while: 'Conditions use the same precedence and comparisons as if. The condition is rechecked after each body. The default iteration limit is 10000.',
    for: 'Defaults: iterator i, from 0, to 0, step 1. The end is inclusive and negative steps are supported. Bounds must be finite numbers and step must be nonzero and make finite numeric progress. Eager expansion is limited to 50000 commands, including generated iterator assignments; excessive ranges fail before execution.',
    jump: 'The destination scene starts from its beginning. Narrative variables persist.',
    goto: 'A missing label warns. Label search is limited to the current runtime scene; arbitrary nested/injected-label navigation is not guaranteed.',
    label: 'Labels do nothing when executed; they identify navigation targets.',
    block: 'Commands are prepended before remaining playback, in their original order.',
    call: 'Calls prepend macro commands inline; they do not create a separate runtime return stack. A missing macro warns.',
    sprite: 'wait applies only to nonlooping animation. Looping animation never waits. Show/hide fades and movement await completion regardless of wait. The default movement/fade duration is 300 ms. Reduced motion applies movement and fades immediately, holds loops on one frame, and finishes nonlooping animations on their last frame. Optional altText describes the visual change.',
    weather: 'Defaults to starting rain. Reusing an ID replaces that effect; stop targets one ID and clear removes all. Fades are nonblocking milliseconds. Speed/wind use pixels per second; angle uses degrees. Reduced motion freezes the particles and applies opacity changes immediately.',
    item: 'Add requires a declared item. Update changes an existing inventory item and does not add one.',
};

function describe(schema, depth = 0) {
    if (schema instanceof z.ZodOptional) return describe(schema.unwrap(), depth);
    if (schema instanceof z.ZodNullable) return describe(schema.unwrap(), depth) + ' or null';
    if (schema instanceof z.ZodDefault) return describe(schema.removeDefault(), depth);
    if (schema instanceof z.ZodLazy) return 'Command';
    if (schema instanceof z.ZodArray) return `Array<${describe(schema.element, depth + 1)}>`;
    if (schema instanceof z.ZodDiscriminatedUnion) return schema.options.map(option => {
        const type = option.shape?.type;
        return type instanceof z.ZodLiteral ? `${describe(type)} command` : describe(option, depth + 1);
    }).join(' or ');
    if (schema instanceof z.ZodUnion) return schema.options.map(option => describe(option, depth + 1)).join(' or ');
    if (schema instanceof z.ZodEnum) return schema.options.map(value => JSON.stringify(value)).join(' or ');
    if (schema instanceof z.ZodLiteral) return [...schema.values].map(value => JSON.stringify(value)).join(' or ');
    if (schema instanceof z.ZodObject) {
        if (depth > 3) return 'object';
        return '{ ' + Object.entries(schema.shape).map(([key, field]) => `${key}${field.isOptional() ? '?' : ''}: ${describe(field, depth + 1)}`).join('; ') + ' }';
    }
    if (schema instanceof z.ZodRecord) return 'Record<string, ' + describe(schema.valueType, depth + 1) + '>';
    if (schema instanceof z.ZodUnknown || schema instanceof z.ZodAny) return 'JSON value';
    if (['string', 'number', 'boolean', 'null'].includes(schema.type)) return schema.type;
    throw Error(`Document this schema kind: ${schema.type}`);
}

const extra = Object.keys(entries).filter(type => !BuiltInCommandTypes.includes(type));
const missing = BuiltInCommandTypes.filter(type => !Object.hasOwn(entries, type));
if (extra.length || missing.length) throw Error(JSON.stringify({ extra, missing }));
const output = ['# Command reference', '', 'Scenes execute ordered command lists. Durations use milliseconds. Asset URLs and macro, scene, label and item names in examples must match your project.', '',
    'These tables list schema-recognized fields. Every example is validated against its built-in command schema. Optional fields have `?`; nested `Command` values use these same command types.', ''];
const coverage = [];
for (const type of BuiltInCommandTypes) {
    const schema = SchemaRegistry.get(type);
    const [summary, example] = entries[type];
    const parsed = schema.safeParse(example);
    if (!parsed.success) throw Error(type + ': ' + JSON.stringify(parsed.error.issues));
    const fields = Object.entries(schema.shape).filter(([name]) => name !== 'type');
    if (!Object.hasOwn(notes, type)) throw Error(`Missing reviewed runtime note: ${type}`);
    output.push(`## ${type}`, '', summary, '', notes[type], '', '| Field | Type |', '| --- | --- |', ...fields.map(([name, field]) => `| \`${name}${field.isOptional() ? '?' : ''}\` | ${describe(field).replaceAll('|', '\\|')} |`), '', '```json', JSON.stringify(example, null, 2), '```', '');
    coverage.push({ type, fields: fields.map(([name]) => name), exampleValid: true });
}
output.push('## Alternative descriptions', '', 'Give important backgrounds, scene changes and sprite actions an optional `altText` (plain text, up to 500 characters). Describe what the image or action tells the player. Leave decorative changes blank. The description is announced when the visual command succeeds. Loading a save or stepping back restores the stage quietly.', '',
    'Preview exposes descriptions to assistive technology. The exported Player announces them with Dialogue announcements enabled and reads them with Self-voicing enabled.', '',
    '## Dialogue details', '', '`lineId` and choice `labelId` provide stable localization identities. Give every localizable line or option an ID. Dialogue `expressionRef` uses `characterId.poseName`; `backlogVisibility: "hide"` omits a displayed line from history.', '',
    '`voice` accepts an asset URL or `{assetUrl, cue?, volume?, onAdvance?}`. `cue` selects a cue from an audio-sheet JSON descriptor. Recorded dialogue stops on advance by default; `onAdvance: "continue"` retains an already playing recording until it finishes, another voiced line starts, or the game stops. Typing blips use character/default blip settings separately.', '',
    '`presentation.startPose` and `presentation.endPose` use `characterId.poseName` for sprites already on stage. Start pose takes precedence over `expressionRef`. A named `talkAnimation` overrides the speaker’s default during text reveal and uses the chosen animation’s loop setting. Set it to `false` to turn it off for this line.', '',
    'Each of up to 16 `presentation.cues` sets an `at` offset (0–60000 ms from the start of text reveal) and an `effect` using `camera`, `flash`, `shake`, or `sfx`. Cues run in offset order and ties follow the list. Each starts at its offset or when the preceding effect finishes, whichever is later. Flash and shake wait for completion. A sound cue starts without waiting for the recording to finish.', '',
    'The line settles after the text, cues, and closing pose. Fast-forward clears remaining cues and applies the closing pose. Restoring a settled line uses the saved stage and text.', '',
    '`tags`, choice `analyticsLabel` and dialogue `autoAdvanceProfile` are content metadata. `autoAdvanceProfile` currently does not select runtime timing profiles. Auto-forward is controlled by player settings.', '',
    '## Writer source', '', 'Writer files compile into these same JSON commands. Dialogue, choices, conditions, assignments, labels, jumps and macro calls have compact syntax. Other built-in or plugin commands use `command` followed by a JSON object.', '',
    '```text', 'scene intro', 'namespace scene.intro', 'command {"type":"background","assetUrl":"/assets/bg/cafe-evening.webp","altText":"The café chairs are stacked and the door is chained."}', 'john: "We have time." [lineId="example.time", presentation={"startPose":"john.calm","cues":[{"at":300,"effect":{"type":"flash","duration":100}}]}]', 'command {"type":"wait","duration":250}', '```', '',
    'A choice can retain a complete JSON option with `- option {"label":"Stay","labelId":"example.stay","commands":[]}`. This form has no trailing colon or separate indented body; its JSON object contains the body and any additional option fields.', '');
const destination = process.argv.find(argument => argument.startsWith('--output='))?.slice('--output='.length) ?? 'packages/core/COMMANDS.md';
const content = output.join('\n');
if (process.argv.includes('--check')) {
    if (!fs.existsSync(destination) || fs.readFileSync(destination, 'utf8') !== content) {
        throw Error(`Command reference is out of date: ${destination}. Run npm run docs:commands.`);
    }
} else fs.writeFileSync(destination, content);
console.log({ commands: coverage.length, fields: coverage.reduce((count, command) => count + command.fields.length, 0), lines: output.join('\n').split('\n').length });
