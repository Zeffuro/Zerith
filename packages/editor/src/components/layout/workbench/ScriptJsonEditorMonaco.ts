import { configureSafeJsonCompletion, type JsonCompletionApi, type JsonCompletionService } from './safeJsonCompletion';

export type MonacoJsonApi = {
    json?: JsonCompletionService & { jsonDefaults: { setDiagnosticsOptions: (options: ZerithJsonDiagnosticsOptions) => void } };
    KeyCode: {
        KeyS: number;
    };
    KeyMod: {
        CtrlCmd: number;
    };
    languages: JsonCompletionApi;
};

type ZerithJsonDiagnosticsOptions = {
    allowComments?: boolean;
    comments?: 'error' | 'ignore' | 'warning';
    enableSchemaRequest?: boolean;
    schemaRequest?: 'error' | 'ignore' | 'warning';
    schemas?: ZerithJsonSchemaRegistration[];
    schemaValidation?: 'error' | 'ignore' | 'warning';
    trailingCommas?: 'error' | 'ignore' | 'warning';
    validate?: boolean;
};

type ZerithJsonSchema = Record<string, unknown>;

type ZerithJsonSchemaRegistration = {
    fileMatch?: string[];
    schema: ZerithJsonSchema;
    uri: string;
};

const ZERITH_JSON_SCHEMAS: ZerithJsonSchemaRegistration[] = [
    {
        fileMatch: ['**/game.json'],
        schema: looseObjectSchema('zerith/manifest', {
            localization: { type: 'object' },
            macros: { type: ['object', 'string'] },
            scenes: { type: 'object' },
            schemaVersion: { enum: [1, 2] },
            startScene: { type: 'string' },
            title: { type: 'string' },
        }),
        uri: 'zerith://schemas/manifest.json',
    },
    {
        fileMatch: ['**/engine.config.json'],
        schema: looseObjectSchema('zerith/engine-config', {
            audio: { type: 'object' },
            display: { type: 'object' },
            schemaVersion: { enum: [1, 2] },
            theme: { type: 'object' },
        }),
        uri: 'zerith://schemas/engine-config.json',
    },
    {
        fileMatch: ['**/scenes/*.json'],
        schema: {
            oneOf: [
                { items: { type: 'object' }, type: 'array' },
                looseObjectSchema('zerith/scene', {
                    commands: { items: { type: 'object' }, type: 'array' },
                    graph: { type: 'object' },
                    id: { type: 'string' },
                    localeNamespace: { type: 'string' },
                    schemaVersion: { enum: [1, 2] },
                }),
            ],
        },
        uri: 'zerith://schemas/scene.json',
    },
    {
        fileMatch: ['**/locales/*.json'],
        schema: looseObjectSchema('zerith/locale', {
            locale: { type: 'string' },
            namespaces: {
                additionalProperties: {
                    additionalProperties: { type: 'string' },
                    type: 'object',
                },
                type: 'object',
            },
            schemaVersion: { enum: [1, 2] },
        }, ['locale', 'namespaces']),
        uri: 'zerith://schemas/locale.json',
    },
    {
        fileMatch: ['**/data/characters.json', '**/characters.json'],
        schema: looseObjectSchema('zerith/characters'),
        uri: 'zerith://schemas/characters.json',
    },
    {
        fileMatch: ['**/data/items.json', '**/items.json'],
        schema: looseObjectSchema('zerith/items'),
        uri: 'zerith://schemas/items.json',
    },
    {
        fileMatch: ['**/data/macros.json', '**/macros.json'],
        schema: looseObjectSchema('zerith/macros'),
        uri: 'zerith://schemas/macros.json',
    },
    {
        fileMatch: ['**/zerith.content.json'],
        schema: looseObjectSchema('zerith/compiled-content'),
        uri: 'zerith://schemas/compiled-content.json',
    },
];

export function configureZerithJsonDiagnostics(monaco: MonacoJsonApi): void {
    configureSafeJsonCompletion(monaco.languages, monaco.json);
    monaco.json?.jsonDefaults.setDiagnosticsOptions({
        allowComments: true,
        comments: 'error',
        enableSchemaRequest: false,
        schemaRequest: 'ignore',
        schemas: ZERITH_JSON_SCHEMAS,
        schemaValidation: 'warning',
        trailingCommas: 'error',
        validate: true,
    });
}

function looseObjectSchema(
    schemaName: string,
    properties: Record<string, ZerithJsonSchema> = {},
    required: string[] = [],
): ZerithJsonSchema {
    return {
        additionalProperties: true,
        properties: {
            $schema: { const: schemaName },
            ...properties,
        },
        required,
        type: 'object',
    };
}

