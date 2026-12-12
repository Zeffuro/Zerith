import { z } from 'zod';

import type { BaseCommand } from '../types';

import { readVoiceConvention } from '../source/voiceConvention';
import { MAX_VISUAL_DESCRIPTION_LENGTH } from '../types/Accessibility';
import { MAX_DIALOGUE_CUE_OFFSET_MS, MAX_DIALOGUE_CUES } from '../types/DialoguePresentation';
import { ownAuthoringRecord } from './authoringContainers';
import { normalizeAuthoringScript, parseAuthoringSceneEnvelope, parseStrictBuiltInScript } from './authoringNormalization';
import { BackgroundAssetMoveSchema } from './backgroundAssetMoveSchema';
import {
    type ContentSchemaVersion,
    ContentSchemaVersionSchema,
    CURRENT_CONTENT_SCHEMA_VERSION,
    LEGACY_CONTENT_SCHEMA_VERSION,
} from './contentVersionSchemas';
import { LocalizationConfigSchema } from './localizationSchemas';
import { ReadAnalyticsConfigSchema } from './readAnalyticsSchemas';

export { BackgroundAssetMoveSchema, backgroundAssetPathKey, backgroundMoveImagePaths } from './backgroundAssetMoveSchema';
export * from './contentMigration';
export * from './contentVersionSchemas';
export { parseAudiosheetDescriptor, parseSheetDescriptor, parseSpritesheetDescriptor } from './descriptorSchemas';
export * from './engineConfigSchemas';
export * from './localizationSchemas';
export * from './readAnalyticsSchemas';

const NonEmptyStringSchema = z.string().trim().min(1);
const VisualDescriptionSchema = z.string().refine(value => value.length <= MAX_VISUAL_DESCRIPTION_LENGTH,
    `Use at most ${MAX_VISUAL_DESCRIPTION_LENGTH} characters for the alternative description.`).optional();

export const BaseCommandSchema = z.object({
    type: z.string(),
}).catchall(z.unknown());

export const VoiceMatchingSchema = z.unknown().transform((value, context) => {
    const convention = readVoiceConvention(value);
    if (convention) return convention;
    context.addIssue({ code: 'custom', message: 'Expected a portable relative directory and a bare file extension.' });
    return z.NEVER;
});

export const GameManifestSchema = z.looseObject({
    $schema: z.string().optional(),
    author: z.string().optional(),
    backgroundAssetMove: BackgroundAssetMoveSchema.optional(),
    characters: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    description: z.string().optional(),
    items: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    license: z.string().optional(),
    localization: z.lazy(() => LocalizationConfigSchema).optional(),
    macros: z.union([z.string(), ownAuthoringRecord(z.lazy(() => InlineBuiltInScriptSchema))]).optional(),
    readAnalytics: ReadAnalyticsConfigSchema.optional(),
    scenes: ownAuthoringRecord(z.union([
        z.string(),
        z.lazy(() => InlineBuiltInScriptSchema),
        z.lazy(() => InlineSceneEnvelopeSchema),
    ])).optional(),
    schemaVersion: ContentSchemaVersionSchema.optional(),
    startScene: z.string().optional(),
    title: z.string().optional(),
    variables: z.record(z.string(), z.unknown()).optional(),
    version: z.string().optional(),
    voiceMatching: VoiceMatchingSchema.optional(),
});

/* Background */

export const BackgroundCommandSchema = z.object({
    altText: VisualDescriptionSchema,
    assetUrl: z.string(),
    type: z.literal('background'),
});

/* BGM */

export const BgmCommandSchema = z.object({
    action: z.enum(['play', 'stop', 'pause', 'resume']),
    assetUrl: z.string().optional(),
    loop: z.boolean().optional(),
    type: z.literal('bgm'),
    volume: z.number().optional(),
});

/* SFX */

export const SfxCommandSchema = z.object({
    assetUrl: z.string(),
    type: z.literal('sfx'),
    volume: z.number().optional(),
});

/* Transition */

export const TransitionCommandSchema = z.object({
    action: z.enum(['fade_out', 'fade_in']),
    duration: z.number().optional(),
    type: z.literal('transition'),
});

/* Scene Change */

export const SceneChangeCommandSchema = z.object({
    altText: VisualDescriptionSchema,
    assetUrl: z.string(),
    duration: z.number().optional(),
    type: z.literal('scene_change'),
});

/* Shake */

export const ShakeCommandSchema = z.object({
    duration: z.number().optional(),
    intensity: z.number().optional(),
    type: z.literal('shake'),
    wait: z.boolean().optional(),
});

/* Wait */

export const WaitCommandSchema = z.object({
    duration: z.number(),
    type: z.literal('wait'),
});

/* Set */

export const SetCommandSchema = z.object({
    key: z.string(),
    op: z.enum(['set', 'add', 'sub', 'toggle']).optional(),
    type: z.literal('set'),
    value: z.unknown().optional(),
});

/* If */

const ComparisonOpSchema = z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte']);

const ConditionSchema = z.object({
    key: z.string(),
    op: ComparisonOpSchema.optional(),
    source: z.string().optional(),
    value: z.unknown().optional(),
});

export const IfCommandSchema = z.object({
    all: z.array(ConditionSchema).optional(),
    any: z.array(ConditionSchema).optional(),
    key: z.string().optional(),
    onFalse: z.array(z.lazy(() => CommandSchema)).optional(),
    onTrue: z.array(z.lazy(() => CommandSchema)).optional(),
    op: ComparisonOpSchema.optional(),
    source: z.string().optional(),
    type: z.literal('if'),
    value: z.unknown().optional(),
});

/* While */

export const WhileCommandSchema = z.object({
    all: z.array(ConditionSchema).optional(),
    any: z.array(ConditionSchema).optional(),
    body: z.array(z.lazy(() => CommandSchema)).optional(),
    key: z.string().optional(),
    maxIterations: z.number().int().positive().optional(),
    op: ComparisonOpSchema.optional(),
    source: z.string().optional(),
    type: z.literal('while'),
    value: z.unknown().optional(),
});

/* For */

export const ForCommandSchema = z.object({
    body: z.array(z.lazy(() => CommandSchema)).optional(),
    from: z.number().optional(),
    iterator: z.string().optional(),
    step: z.number().optional(),
    to: z.number().optional(),
    type: z.literal('for'),
});

/* Choice */

export const ChoiceOptionSchema = z.object({
    all: z.array(ConditionSchema).optional(),
    analyticsLabel: NonEmptyStringSchema.optional(),
    any: z.array(ConditionSchema).optional(),
    commands: z.array(z.lazy(() => CommandSchema)).optional(),
    id: NonEmptyStringSchema.optional(),
    label: z.string(),
    labelId: NonEmptyStringSchema.optional(),
    onceOnly: z.boolean().optional(),
    replayable: z.boolean().optional(),
});

export const ChoiceCommandSchema = z.object({
    analyticsLabel: NonEmptyStringSchema.optional(),
    id: NonEmptyStringSchema.optional(),
    options: z.array(ChoiceOptionSchema),
    type: z.literal('choice'),
});

/* Jump */

export const JumpCommandSchema = z.object({
    to: z.string(),
    type: z.literal('jump'),
});

/* Goto */

export const GotoCommandSchema = z.object({
    label: z.string(),
    type: z.literal('goto'),
});

/* Label */

export const LabelCommandSchema = z.object({
    name: z.string(),
    type: z.literal('label'),
});

/* Block */

export const BlockCommandSchema = z.object({
    commands: z.array(z.lazy(() => CommandSchema)),
    type: z.literal('block'),
});

/* Call */

export const CallCommandSchema = z.object({
    name: z.string(),
    type: z.literal('call'),
});

/* Sprite */

export const SpriteCommandSchema = z.object({
    action: z.enum(['show', 'hide', 'move', 'pose', 'animate']),
    altText: VisualDescriptionSchema,
    anchorX: z.number().optional(),
    anchorY: z.number().optional(),
    animation: z.string().optional(),
    assetUrl: z.string().optional(),
    duration: z.number().optional(),
    fit: z.enum(['contain', 'cover', 'stretch']).optional(),
    flip: z.boolean().optional(),
    heightRatio: z.number().optional(),
    id: z.string(),
    pose: z.string().optional(),
    scaleX: z.number().optional(),
    scaleY: z.number().optional(),
    transition: z.enum(['instant', 'fade']).optional(),
    type: z.literal('sprite'),
    wait: z.boolean().optional(),
    widthRatio: z.number().optional(),
    x: z.number().optional(),
    xRatio: z.number().optional(),
    y: z.number().optional(),
    yRatio: z.number().optional(),
    zIndex: z.number().finite().optional(),
});

/* Flash */

export const FlashCommandSchema = z.object({
    color: z.number().optional(),
    duration: z.number().optional(),
    type: z.literal('flash'),
    wait: z.boolean().optional(),
});

export const CameraCommandSchema = z.object({
    duration: z.number().min(0).max(60_000).optional(),
    hold: z.number().min(0).max(60_000).optional(),
    motion: z.enum(['ease', 'linear']).optional(),
    type: z.literal('camera'),
    xRatio: z.number().min(0).max(1).optional(),
    yRatio: z.number().min(0).max(1).optional(),
    zoom: z.number().min(1).max(8).optional(),
});

export const ScreenTextCommandSchema = z.object({
    duration: z.number().min(1).max(60_000).optional(),
    style: z.enum(['card', 'title', 'caption']).optional(),
    text: z.string().refine(text => text.trim().length > 0, 'Screen text cannot be blank.'),
    type: z.literal('screen_text'),
});

const cueDuration = z.number().min(0).max(60_000).optional();

export const DialoguePresentationSchema = z.looseObject({
    cues: z.array(z.looseObject({
        at: z.number().int().min(0).max(MAX_DIALOGUE_CUE_OFFSET_MS),
        effect: z.discriminatedUnion('type', [
            CameraCommandSchema.loose(),
            FlashCommandSchema.extend({ duration: cueDuration }).loose(),
            SfxCommandSchema.extend({ assetUrl: NonEmptyStringSchema, volume: z.number().min(0).max(1).optional() }).loose(),
            ShakeCommandSchema.extend({ duration: cueDuration, intensity: z.number().min(0).max(100).optional() }).loose(),
        ]),
    })).max(MAX_DIALOGUE_CUES).optional(),
    endPose: NonEmptyStringSchema.optional(),
    startPose: NonEmptyStringSchema.optional(),
    talkAnimation: z.union([z.literal(false), NonEmptyStringSchema]).optional(),
});

export const DialogueCommandSchema = z.object({
    autoAdvanceProfile: NonEmptyStringSchema.optional(),
    backlogVisibility: z.enum(['hide', 'show']).optional(),
    expressionRef: NonEmptyStringSchema.optional(),
    instant: z.boolean().optional(),
    lineId: NonEmptyStringSchema.optional(),
    portraitSide: z.enum(['left', 'right']).optional(),
    presentation: DialoguePresentationSchema.optional(),
    speaker: z.string(),
    tags: z.array(NonEmptyStringSchema).optional(),
    text: z.string(),
    type: z.literal('dialogue'),
    voice: z.union([
        NonEmptyStringSchema,
        z.looseObject({
            assetUrl: NonEmptyStringSchema,
            cue: NonEmptyStringSchema.optional(),
            onAdvance: z.enum(['continue', 'stop']).optional(),
            volume: z.number().optional(),
        }),
    ]).optional(),
});

/* Weather */

export const WeatherCommandSchema = z.object({
    action: z.enum(['start', 'stop', 'clear']).optional(),
    alpha: z.number().optional(),
    angle: z.number().optional(),
    color: z.number().optional(),
    density: z.number().optional(),
    fadeIn: z.number().optional(),
    fadeOut: z.number().optional(),
    id: z.string().optional(),
    layer: z.string().trim().min(1).refine((layer) => layer !== 'ui', {
        message: 'Weather layer cannot target ui.',
    }).optional(),
    preset: z.enum([
        'ash',
        'ashfall',
        'blizzard',
        'drizzle',
        'embers',
        'heavy_rain',
        'rain',
        'snow',
        'snowfall',
        'storm',
    ]).optional(),
    size: z.number().optional(),
    speed: z.number().optional(),
    type: z.literal('weather'),
    wind: z.number().optional(),
});

/* Item */

export const ItemCommandSchema = z.object({
    action: z.enum(['add', 'remove', 'update']),
    changes: z.record(z.string(), z.unknown()).optional(),
    id: z.string(),
    type: z.literal('item'),
});

/* Built-in schema set */

const BuiltInCommandSchemas = [
    DialogueCommandSchema,
    ChoiceCommandSchema,
    BackgroundCommandSchema,
    BgmCommandSchema,
    SfxCommandSchema,
    TransitionCommandSchema,
    SceneChangeCommandSchema,
    ShakeCommandSchema,
    WaitCommandSchema,
    SetCommandSchema,
    IfCommandSchema,
    WhileCommandSchema,
    ForCommandSchema,
    JumpCommandSchema,
    GotoCommandSchema,
    LabelCommandSchema,
    BlockCommandSchema,
    CallCommandSchema,
    SpriteCommandSchema,
    FlashCommandSchema,
    CameraCommandSchema,
    ScreenTextCommandSchema,
    WeatherCommandSchema,
    ItemCommandSchema,
] as const;

export const CommandSchema: z.ZodType<BaseCommand> = z.discriminatedUnion('type', BuiltInCommandSchemas);

const BuiltInCommandSchemaRegistry: Record<string, z.ZodType> = {
    background: BackgroundCommandSchema,
    bgm: BgmCommandSchema,
    block: BlockCommandSchema,
    call: CallCommandSchema,
    camera: CameraCommandSchema,
    choice: ChoiceCommandSchema,
    dialogue: DialogueCommandSchema,
    flash: FlashCommandSchema,
    for: ForCommandSchema,
    goto: GotoCommandSchema,
    if: IfCommandSchema,
    item: ItemCommandSchema,
    jump: JumpCommandSchema,
    label: LabelCommandSchema,
    scene_change: SceneChangeCommandSchema,
    screen_text: ScreenTextCommandSchema,
    set: SetCommandSchema,
    sfx: SfxCommandSchema,
    shake: ShakeCommandSchema,
    sprite: SpriteCommandSchema,
    transition: TransitionCommandSchema,
    wait: WaitCommandSchema,
    weather: WeatherCommandSchema,
    while: WhileCommandSchema,
};
const builtInSchemaEntries = Object.entries(BuiltInCommandSchemaRegistry);

type DiscriminatedOption = z.ZodObject<{ type: z.ZodLiteral<string>; } & z.ZodRawShape>;

class SchemaRegistrySingleton {
    public readonly schemas: Record<string, z.ZodType>;
    public get hasOnlyBuiltInSchemas(): boolean {
        return Object.getOwnPropertyNames(this.schemas).length === builtInSchemaEntries.length
            && builtInSchemaEntries.every(([type, schema]) => Object.getOwnPropertyDescriptor(this.schemas, type)?.value === schema);
    }

    public get revision(): number {
        return this.schemaRevision;
    }

    private schemaRevision = 0;

    constructor(initialSchemas: Record<string, z.ZodType>) {
        this.schemas = new Proxy({ ...initialSchemas }, {
            defineProperty: (target, key, descriptor) => {
                const changed = Reflect.defineProperty(target, key, descriptor);
                if (changed) this.schemaRevision++;
                return changed;
            },
            deleteProperty: (target, key) => {
                const present = Object.hasOwn(target, key);
                const changed = Reflect.deleteProperty(target, key);
                if (changed && present) this.schemaRevision++;
                return changed;
            },
        });
    }

    /**
     * Returns a schema by command type when registered.
     */
    public get(type: string): undefined | z.ZodType {
        return Object.hasOwn(this.schemas, type) ? this.schemas[type] : undefined;
    }

    public getCommandSchema(): z.ZodType {
        const options = Object.values(this.schemas) as DiscriminatedOption[];
        const knownTypes = new Set(Object.keys(this.schemas));

        const FallbackSchema = BaseCommandSchema.refine((cmd) => !knownTypes.has(cmd.type));

        if (options.length === 0) {
            return FallbackSchema;
        }

        if (options.length === 1) {
            return z.union([options[0], FallbackSchema]);
        }

        const [first, ...rest] = options as [DiscriminatedOption, ...DiscriminatedOption[]];
        const KnownCommandSchema = z.discriminatedUnion('type', [first, ...rest]);
        return z.union([KnownCommandSchema, FallbackSchema]);
    }

    public getRegistry(): Record<string, z.ZodType> {
        return this.schemas;
    }

    /**
     * Returns all registered command type keys.
     */
    public getTypes(): string[] {
        return Object.keys(this.schemas);
    }

    /**
     * Registers or replaces a schema for a command type.
     */
    public register(type: string, schema: z.ZodType): void {
        Object.defineProperty(this.schemas, type, { configurable: true, enumerable: true, value: schema, writable: true });
    }
}

/**
 * Mutable command schema registry used by validation and editor introspection.
 */
export const SchemaRegistry = new SchemaRegistrySingleton(BuiltInCommandSchemaRegistry);
export const StockCommandSchema = SchemaRegistry.getCommandSchema();

/**
 * Script-level schema built from the currently registered command schemas.
 */
export const ScriptSchema = z.array(z.lazy(() => SchemaRegistry.getCommandSchema()));

export const SceneFileEnvelopeSchema = z.looseObject({
    $schema: z.string().optional(),
    commands: z.array(z.unknown()),
    graph: z.record(z.string(), z.unknown()).optional(),
    id: NonEmptyStringSchema.optional(),
    localeNamespace: NonEmptyStringSchema.optional(),
    schemaVersion: ContentSchemaVersionSchema.optional(),
});

export interface ParsedSceneFile {
    commands: BaseCommand[];
    metadata: Omit<SceneFileEnvelope, 'commands'>;
    schemaVersion: ContentSchemaVersion;
}

type SceneFileEnvelope = z.infer<typeof SceneFileEnvelopeSchema>;

export function isSceneFileEnvelope(value: unknown): value is SceneFileEnvelope {
    return SceneFileEnvelopeSchema.safeParse(value).success;
}

export function parseSceneFile(value: unknown, options: { sceneName?: string } = {}): ParsedSceneFile {
    if (Array.isArray(value)) {
        return {
            commands: validateScript(value),
            metadata: {},
            schemaVersion: LEGACY_CONTENT_SCHEMA_VERSION,
        };
    }

    const parsed = parseAuthoringSceneEnvelope(value, SceneFileEnvelopeSchema);
    if (!parsed.success) {
        const label = options.sceneName ? ` "${options.sceneName}"` : '';
        throw new TypeError(`Invalid scene${label}: expected a command array or a scene object with a commands array.`);
    }

    const { commands, ...metadata } = parsed.data as SceneFileEnvelope;

    return {
        commands: validateScript(commands),
        metadata,
        schemaVersion: metadata.schemaVersion ?? CURRENT_CONTENT_SCHEMA_VERSION,
    };
}

/** Normalizes authoring data; invalid commands warn and retain their original object. */
export function validateScript(script: unknown[]): BaseCommand[] {
    return normalizeAuthoringScript(script, {
        base: BaseCommandSchema, builtins: new Map(Object.entries(BuiltInCommandSchemaRegistry)), condition: ConditionSchema,
        option: ChoiceOptionSchema, registry: new Map(Object.entries(SchemaRegistry.schemas)),
    });
}

const InlineBuiltInScriptSchema = z.unknown().transform((value, context) => {
    if (!Array.isArray(value)) { context.addIssue({ code: 'custom', message: 'Expected a command array.' }); return z.NEVER; }
    const result = parseStrictBuiltInScript(value, {
        base: BaseCommandSchema, builtins: new Map(Object.entries(BuiltInCommandSchemaRegistry)), condition: ConditionSchema,
        option: ChoiceOptionSchema, registry: new Map(Object.entries(BuiltInCommandSchemaRegistry)),
    });
    if (!result.success) {
        for (const issue of result.error.issues) context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
        return z.NEVER;
    }
    return result.data as BaseCommand[];
});
const InlineSceneEnvelopeSchema = z.unknown().transform((value, context) => {
    const result = parseAuthoringSceneEnvelope(value, SceneFileEnvelopeSchema);
    if (!result.success) {
        for (const issue of result.error.issues) context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
        return z.NEVER;
    }
    return result.data as SceneFileEnvelope;
});
