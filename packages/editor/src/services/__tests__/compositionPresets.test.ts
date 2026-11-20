import { CommandSchema } from '@zeffuro/zerith-core/schemas';
import { describe, expect, it } from 'vitest';

import { buildCompositionPreset, compositionPresets } from '../compositionPresets';

const image = '/assets/art/Spotlight image.webp';
const background = '/assets/stages/foyer.webp';
const sound = '/assets/sounds/platform.sheet.json:door';

const examples = {
    'camera-focus': {},
    'camera-pan': {},
    'camera-slide': {},
    'camera-zoom': {},
    caption: { text: 'Approaching the terminus' },
    card: { text: 'Chapter 2' },
    'character-entrance': { character: 'porter', pose: 'neutral' },
    'character-reaction': { character: 'clerk', pose: 'surprised' },
    'court-side-swap': { leftCharacter: 'porter', rightCharacter: 'clerk' },
    'cut-in': { image, spriteId: 'cutaway_light' },
    impact: {},
    'scene-transition': { background },
    title: { text: 'The Evening Train' },
};

describe('composition presets', () => {
    it('describes every preset with unique fields and saves their commands through the core schema', () => {
        expect(compositionPresets.map(({ id }) => id).toSorted()).toEqual(Object.keys(examples).toSorted());
        for (const { description, fields, id, label } of compositionPresets) {
            expect(label.trim()).toBeTruthy();
            expect(description.trim()).toBeTruthy();
            expect(new Set(fields.map(field => field.key)).size).toBe(fields.length);
            for (const field of fields) {
                expect(field.label.trim()).toBeTruthy();
                if (field.kind === 'choice') expect(field.options.map(option => option.value)).toContain(field.defaultValue);
                if (['audio', 'background', 'character', 'image'].includes(field.kind)) expect(field.defaultValue).toBe('');
            }
            const result = buildCompositionPreset(id, examples[id as keyof typeof examples]);
            expect(result.error, id).toBeUndefined();
            expect(result.commands?.length, id).toBeGreaterThan(0);
            const savedMacro = JSON.stringify(result.commands);
            expect(CommandSchema.array().parse(JSON.parse(savedMacro))).toEqual(result.commands);
        }
    });

    it('starts an optional authored cue, then overlaps flash with a blocking shake', () => {
        expect(buildCompositionPreset('impact', { cue: sound, duration: '420', intensity: '18' })).toEqual({ commands: [
            { assetUrl: sound, type: 'sfx' },
            { duration: 210, type: 'flash', wait: false },
            { duration: 420, intensity: 18, type: 'shake', wait: true },
        ] });
        expect(buildCompositionPreset('impact', {}).commands?.map(command => command.type)).toEqual(['flash', 'shake']);
    });

    it('sizes a cut-in image, holds it, and removes only the chosen sprite ID', () => {
        expect(buildCompositionPreset('cut-in', { ...examples['cut-in'], fade: '0', hold: '530', size: '0.8' })).toEqual({ commands: [
            {
                action: 'show', anchorX: 0.5, anchorY: 0.5, assetUrl: image, duration: 0, fit: 'contain', heightRatio: 0.8,
                id: 'cutaway_light', transition: 'instant', type: 'sprite', widthRatio: 0.8, xRatio: 0.5, yRatio: 0.5, zIndex: 1000,
            },
            { duration: 530, type: 'wait' },
            { action: 'hide', duration: 0, id: 'cutaway_light', transition: 'instant', type: 'sprite' },
        ] });
    });

    it('moves the selected character from the chosen side and can restore their authored pose after a reaction', () => {
        expect(buildCompositionPreset('character-entrance', { ...examples['character-entrance'], duration: '650', side: 'right', xRatio: '0.65' })).toEqual({ commands: [
            { action: 'show', id: 'porter', pose: 'neutral', type: 'sprite', xRatio: 1.5 },
            { action: 'move', duration: 650, id: 'porter', type: 'sprite', xRatio: 0.65 },
        ] });
        expect(buildCompositionPreset('character-reaction', { ...examples['character-reaction'], hold: '280', restorePose: 'neutral' })).toEqual({ commands: [
            { action: 'pose', id: 'clerk', pose: 'surprised', type: 'sprite' },
            { duration: 280, type: 'wait' },
            { action: 'pose', id: 'clerk', pose: 'neutral', type: 'sprite' },
        ] });
        expect(buildCompositionPreset('character-reaction', { ...examples['character-reaction'], hold: '0' }).commands).toHaveLength(1);
    });

    it('uses distinct camera targets and exposes timing, zoom, focal point and motion where applicable', () => {
        expect(buildCompositionPreset('camera-pan', {}).commands).toEqual([
            { duration: 650, hold: 200, motion: 'ease', type: 'camera', xRatio: 0.64, yRatio: 0.5, zoom: 1.4 },
        ]);
        expect(buildCompositionPreset('camera-zoom', {}).commands).toEqual([
            { duration: 300, hold: 450, motion: 'ease', type: 'camera', xRatio: 0.5, yRatio: 0.5, zoom: 1.35 },
        ]);
        expect(buildCompositionPreset('camera-slide', {}).commands).toEqual([
            { duration: 450, hold: 120, motion: 'linear', type: 'camera', xRatio: 0.5, yRatio: 0.64, zoom: 1.4 },
        ]);
        expect(buildCompositionPreset('camera-focus', { duration: '500', hold: '0', motion: 'linear', xRatio: '0.7', yRatio: '0.6', zoom: '2' }).commands).toEqual([
            { duration: 500, hold: 0, motion: 'linear', type: 'camera', xRatio: 0.7, yRatio: 0.6, zoom: 2 },
        ]);
    });

    it('moves the actors to opposite destinations under a fade and preserves the background path during a scene transition', () => {
        expect(buildCompositionPreset('court-side-swap', { ...examples['court-side-swap'], fade: '180', leftX: '0.15', rightX: '0.60' })).toEqual({ commands: [
            { action: 'fade_out', duration: 180, type: 'transition' },
            { action: 'move', id: 'porter', transition: 'instant', type: 'sprite', xRatio: 0.6 },
            { action: 'move', id: 'clerk', transition: 'instant', type: 'sprite', xRatio: 0.15 },
            { action: 'fade_in', duration: 180, type: 'transition' },
        ] });
        expect(buildCompositionPreset('scene-transition', { background, fadeIn: '380', fadeOut: '240' })).toEqual({ commands: [
            { action: 'fade_out', duration: 240, type: 'transition' },
            { assetUrl: background, type: 'background' },
            { action: 'fade_in', duration: 380, type: 'transition' },
        ] });
    });

    it.each(['card', 'title', 'caption'])('expands %s to ordinary timed screen text and retains authored formatting', (style) => {
        const text = '  Next station\n{station}  ';
        expect(buildCompositionPreset(style, { duration: '875', text })).toEqual({
            commands: [{ duration: 875, style, text, type: 'screen_text' }],
        });
    });

    it.each([
        ['missing', {}, 'Choose a composition preset.'],
        ['cut-in', { spriteId: 'cutaway_light' }, 'Cut-in image is required.'],
        ['cut-in', { image, spriteId: '\t ' }, 'Cut-in sprite ID is required.'],
        ['scene-transition', { background: '\t ' }, 'New background is required.'],
        ['character-entrance', { pose: 'neutral' }, 'Character is required.'],
        ['character-reaction', { character: 'clerk' }, 'Pose is required.'],
        ['character-entrance', { ...examples['character-entrance'], side: 'above' }, 'Choose a valid value for Enter from.'],
        ['court-side-swap', { leftCharacter: 'porter', rightCharacter: ' Porter ' }, 'Choose two different characters to swap sides.'],
        ['court-side-swap', { ...examples['court-side-swap'], leftX: '0.6', rightX: '0.6' }, 'The left destination must be left of the right destination.'],
        ['camera-focus', { yRatio: '1.1' }, 'Focal point Y must be between 0 and 1.'],
        ['camera-zoom', { zoom: '0.7' }, 'Zoom factor must be between 1 and 8.'],
        ['camera-slide', { duration: '6e99' }, 'Travel each way (ms) must be between 0 and 60000.'],
        ['camera-slide', { duration: 'Infinity' }, 'Enter a number for Travel each way (ms).'],
        ['camera-pan', { hold: '200ms' }, 'Enter a number for Hold (ms).'],
        ['impact', { duration: '' }, 'Shake time (ms) is required.'],
        ['impact', { duration: '60.5' }, 'Enter a whole number for Shake time (ms).'],
        ['caption', { text: '\n ' }, 'Text is required.'],
        ['title', { duration: '0', text: 'Part II' }, 'Display time (ms) must be between 1 and 60000.'],
    ] as const)('rejects invalid %s configuration without commands', (id, values, error) => {
        expect(buildCompositionPreset(id, values)).toEqual({ error });
    });

    it('returns independent command arrays and ignores fields outside the selected template', () => {
        const result = buildCompositionPreset('camera-zoom', { xRatio: '0.82' });
        expect(result.commands?.[0]?.xRatio).toBe(0.5);
        if (result.commands) {
            result.commands[0].zoom = 6;
            result.commands.pop();
        }
        expect(buildCompositionPreset('camera-zoom', {}).commands?.[0]?.zoom).toBe(1.35);
    });
});
