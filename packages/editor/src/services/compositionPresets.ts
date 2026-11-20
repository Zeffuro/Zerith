import type { Command } from '@zeffuro/zerith-core';

export type CompositionField = (
    | { kind: 'audio' | 'background' | 'character' | 'image' | 'text' }
    | { kind: 'choice'; options: readonly { label: string; value: string }[] }
    | { kind: 'number'; max?: number; min?: number; step?: number }
) & FieldBase;

type CompositionPreset = {
    description: string;
    fields: readonly CompositionField[];
    id: string;
    label: string;
};

type CompositionResult = { commands: Command[]; error?: never } | { commands?: never; error: string };

type FieldBase = {
    defaultValue: string;
    help?: string;
    key: string;
    label: string;
    required?: boolean;
};
type FieldValues = Readonly<Record<string, string>>;
type PresetDefinition = CompositionPreset & { build: (values: FieldValues) => CompositionResult };

const cue: CompositionField = { defaultValue: '', key: 'cue', kind: 'audio', label: 'Sound cue (optional)' };
const pose: CompositionField = { defaultValue: '', key: 'pose', kind: 'text', label: 'Pose', required: true };

function cameraPreset(
    id: string,
    label: string,
    description: string,
    defaults: { duration: number; hold: number; motion: 'ease' | 'linear'; xRatio?: number; yRatio?: number; zoom: number },
): PresetDefinition {
    const fields: CompositionField[] = [];
    if (defaults.xRatio !== undefined) fields.push(stageRatio('xRatio', 'Focal point X', defaults.xRatio));
    if (defaults.yRatio !== undefined) fields.push(stageRatio('yRatio', 'Focal point Y', defaults.yRatio));
    fields.push(
        numberField('zoom', 'Zoom factor', defaults.zoom, 1, 8, 0.05),
        milliseconds('duration', 'Travel each way', defaults.duration),
        milliseconds('hold', 'Hold', defaults.hold),
        {
            defaultValue: defaults.motion, key: 'motion', kind: 'choice', label: 'Motion',
            options: [{ label: 'Ease in and out', value: 'ease' }, { label: 'Linear', value: 'linear' }], required: true,
        },
    );
    return {
        build: ({ duration, hold, motion, xRatio, yRatio, zoom }) => ({ commands: [{
            duration: Number(duration), hold: Number(hold), motion, type: 'camera',
            xRatio: xRatio === undefined ? 0.5 : Number(xRatio),
            yRatio: yRatio === undefined ? 0.5 : Number(yRatio),
            zoom: Number(zoom),
        }] }),
        description, fields, id, label,
    };
}

function characterField(key: string, label: string, help?: string): CompositionField {
    return { defaultValue: '', help, key, kind: 'character', label, required: true };
}

function courtSideSwap({ cue, fade, leftCharacter, leftX, rightCharacter, rightX }: FieldValues): CompositionResult {
    if (leftCharacter.toLowerCase() === rightCharacter.toLowerCase()) {
        return { error: 'Choose two different characters to swap sides.' };
    }
    if (Number(leftX) >= Number(rightX)) return { error: 'The left destination must be left of the right destination.' };

    const duration = Number(fade);
    return { commands: [
        ...sound(cue),
        { action: 'fade_out', duration, type: 'transition' },
        { action: 'move', id: leftCharacter, transition: 'instant', type: 'sprite', xRatio: Number(rightX) },
        { action: 'move', id: rightCharacter, transition: 'instant', type: 'sprite', xRatio: Number(leftX) },
        { action: 'fade_in', duration, type: 'transition' },
    ] };
}

function cutIn({ cue, fade, hold, image, size, spriteId }: FieldValues): CompositionResult {
    const duration = Number(fade);
    const transition = duration > 0 ? 'fade' : 'instant';
    return { commands: [
        ...sound(cue),
        {
            action: 'show', anchorX: 0.5, anchorY: 0.5, assetUrl: image, duration, fit: 'contain',
            heightRatio: Number(size), id: spriteId, transition, type: 'sprite', widthRatio: Number(size),
            xRatio: 0.5, yRatio: 0.5, zIndex: 1000,
        },
        ...pause(Number(hold)),
        { action: 'hide', duration, id: spriteId, transition, type: 'sprite' },
    ] };
}

function entrance({ character, cue, duration, pose, side, xRatio }: FieldValues): CompositionResult {
    return { commands: [
        { action: 'show', id: character, pose, type: 'sprite', xRatio: side === 'left' ? -0.5 : 1.5 },
        ...sound(cue),
        { action: 'move', duration: Number(duration), id: character, type: 'sprite', xRatio: Number(xRatio) },
    ] };
}

function impact({ cue, duration, intensity }: FieldValues): CompositionResult {
    const durationMs = Number(duration);
    return { commands: [
        ...sound(cue),
        { duration: Math.round(durationMs / 2), type: 'flash', wait: false },
        { duration: durationMs, intensity: Number(intensity), type: 'shake', wait: true },
    ] };
}

function milliseconds(key: string, label: string, value: number, min = 0): CompositionField {
    return numberField(key, `${label} (ms)`, value, min, 60_000, 1);
}

function numberField(key: string, label: string, value: number, min: number, max: number, step: number): CompositionField {
    return { defaultValue: String(value), key, kind: 'number', label, max, min, required: true, step };
}

function pause(duration: number): Command[] {
    return duration > 0 ? [{ duration, type: 'wait' }] : [];
}

function reaction({ character, cue, hold, pose, restorePose }: FieldValues): CompositionResult {
    const commands: Command[] = [
        ...sound(cue),
        { action: 'pose', id: character, pose, type: 'sprite' },
        ...pause(Number(hold)),
    ];
    if (restorePose) commands.push({ action: 'pose', id: character, pose: restorePose, type: 'sprite' });
    return { commands };
}

function sceneTransition({ background, cue, fadeIn, fadeOut }: FieldValues): CompositionResult {
    return { commands: [
        ...sound(cue),
        { action: 'fade_out', duration: Number(fadeOut), type: 'transition' },
        { assetUrl: background, type: 'background' },
        { action: 'fade_in', duration: Number(fadeIn), type: 'transition' },
    ] };
}

function screenTextPreset(
    style: 'caption' | 'card' | 'title',
    label: string,
    description: string,
    defaultDuration: number,
): PresetDefinition {
    return {
        build: ({ cue, duration, text }) => ({ commands: [
            ...sound(cue),
            { duration: Number(duration), style, text, type: 'screen_text' },
        ] }),
        description,
        fields: [
            { defaultValue: '', key: 'text', kind: 'text', label: 'Text', required: true },
            milliseconds('duration', 'Display time', defaultDuration, 1),
            cue,
        ],
        id: style,
        label,
    };
}

function sound(assetUrl: string): Command[] {
    return assetUrl ? [{ assetUrl, type: 'sfx' }] : [];
}

function stageRatio(key: string, label: string, value: number): CompositionField {
    return numberField(key, label, value, 0, 1, 0.01);
}

const presets: readonly PresetDefinition[] = [
    {
        build: impact,
        description: 'Flash and shake the stage together, with an optional sound cue.',
        fields: [milliseconds('duration', 'Shake time', 350, 1), numberField('intensity', 'Shake intensity (px)', 12, 1, 100, 1), cue],
        id: 'impact',
        label: 'Impact',
    },
    {
        build: cutIn,
        description: 'Show an image over the stage for a fixed time, then remove that sprite.',
        fields: [
            { defaultValue: '', key: 'image', kind: 'image', label: 'Cut-in image', required: true },
            {
                defaultValue: '', help: 'Use a sprite ID that will be unused whenever this macro runs.',
                key: 'spriteId', kind: 'text', label: 'Cut-in sprite ID', required: true,
            },
            numberField('size', 'Stage coverage', 0.72, 0.01, 1, 0.01),
            milliseconds('fade', 'Fade each way', 140),
            milliseconds('hold', 'Hold', 700),
            cue,
        ],
        id: 'cut-in',
        label: 'Cut-in',
    },
    {
        build: entrance,
        description: 'Show a character in the chosen pose offstage and move them into view.',
        fields: [
            characterField('character', 'Character'), pose,
            {
                defaultValue: 'left', key: 'side', kind: 'choice', label: 'Enter from',
                options: [{ label: 'Left', value: 'left' }, { label: 'Right', value: 'right' }], required: true,
            },
            stageRatio('xRatio', 'Destination X', 0.35),
            milliseconds('duration', 'Travel time', 400, 1),
            cue,
        ],
        id: 'character-entrance',
        label: 'Character entrance',
    },
    {
        build: reaction,
        description: 'Change the pose of a visible character, hold it, and optionally restore a pose.',
        fields: [
            characterField('character', 'Character', 'Show this character before calling the macro.'), pose,
            { defaultValue: '', key: 'restorePose', kind: 'text', label: 'Restore pose (optional)' },
            milliseconds('hold', 'Hold', 400),
            cue,
        ],
        id: 'character-reaction',
        label: 'Character reaction',
    },
    cameraPreset('camera-pan', 'Camera pan', 'Pan horizontally across a cropped view, then return.',
        { duration: 650, hold: 200, motion: 'ease', xRatio: 0.64, zoom: 1.4 }),
    cameraPreset('camera-zoom', 'Camera zoom', 'Push in on the center of the stage, hold, and pull back.',
        { duration: 300, hold: 450, motion: 'ease', zoom: 1.35 }),
    cameraPreset('camera-slide', 'Camera slide', 'Slide toward a point on either axis with a linear motion, then return.',
        { duration: 450, hold: 120, motion: 'linear', xRatio: 0.5, yRatio: 0.64, zoom: 1.4 }),
    cameraPreset('camera-focus', 'Camera focus', 'Frame an authored focal point and hold the close-up before returning.',
        { duration: 250, hold: 800, motion: 'ease', xRatio: 0.66, yRatio: 0.42, zoom: 1.8 }),
    {
        build: courtSideSwap,
        description: 'Fade out, exchange the horizontal positions of two visible characters, and fade back in.',
        fields: [
            characterField('leftCharacter', 'Character currently on the left'),
            characterField('rightCharacter', 'Character currently on the right'),
            stageRatio('leftX', 'Left destination X', 0.25), stageRatio('rightX', 'Right destination X', 0.75),
            milliseconds('fade', 'Fade each way', 220),
            cue,
        ],
        id: 'court-side-swap',
        label: 'Court-side swap',
    },
    screenTextPreset('card', 'Card', 'Display a timed text card over the stage.', 1800),
    screenTextPreset('title', 'Title', 'Display a timed centered title.', 1500),
    screenTextPreset('caption', 'Caption', 'Display a timed caption along the bottom of the stage.', 2000),
    {
        build: sceneTransition,
        description: 'Fade from the current background to a new one.',
        fields: [
            { defaultValue: '', key: 'background', kind: 'background', label: 'New background', required: true },
            milliseconds('fadeOut', 'Fade out', 320), milliseconds('fadeIn', 'Fade in', 320), cue,
        ],
        id: 'scene-transition',
        label: 'Scene transition',
    },
];

export const compositionPresets: readonly CompositionPreset[] = presets.map(({ description, fields, id, label }) => ({
    description, fields, id, label,
}));

export function buildCompositionPreset(id: string, values: FieldValues): CompositionResult {
    const preset = presets.find(candidate => candidate.id === id);
    if (!preset) return { error: 'Choose a composition preset.' };

    const normalized: Record<string, string> = {};
    for (const field of preset.fields) {
        const input = Object.hasOwn(values, field.key) ? values[field.key] : field.defaultValue;
        const trimmed = input.trim();
        const error = validateField(field, trimmed);
        if (error) return { error };
        normalized[field.key] = field.key === 'text' ? input : trimmed;
    }
    return preset.build(normalized);
}

function validateField(field: CompositionField, value: string): string | undefined {
    if (!value) return field.required ? `${field.label} is required.` : undefined;
    if (field.kind === 'choice' && !field.options.some(option => option.value === value)) {
        return `Choose a valid value for ${field.label}.`;
    }
    if (field.kind !== 'number') return;

    const number = Number(value);
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value) || !Number.isFinite(number)) {
        return `Enter a number for ${field.label}.`;
    }
    if (field.step === 1 && !Number.isInteger(number)) return `Enter a whole number for ${field.label}.`;
    if (number < (field.min ?? -Infinity) || number > (field.max ?? Infinity)) {
        return `${field.label} must be between ${field.min} and ${field.max}.`;
    }
}
