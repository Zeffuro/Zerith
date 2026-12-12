import type {
    BaseCommand,
    DialogueLocalizationReference,
    LocaleBundle,
    LocaleEntryReference,
    LocalizableCommand,
    LocalizationCoverageResult,
    TextLocalizationReference,
} from '../types';

export * from '../runtime/localeFonts';

export interface CollectDialogueLocalizationOptions {
    namespace?: string;
}

export interface ResolveLocalizedTextOptions {
    fallback?: string;
    namespace?: string;
}

export function collectDialogueLocalizationReferences(
    commands: BaseCommand[],
    options: CollectDialogueLocalizationOptions = {},
): DialogueLocalizationReference[] {
    return collectTextLocalizationReferences(commands, options)
        .filter((reference): reference is DialogueLocalizationReference => reference.kind === 'dialogue');
}

export function collectTextLocalizationReferences(
    commands: BaseCommand[],
    options: CollectDialogueLocalizationOptions = {},
): TextLocalizationReference[] {
    const references: TextLocalizationReference[] = [];
    visitCommands(commands, [], (command, path) => {
        const localizable = command as LocalizableCommand;
        if (command.type === 'dialogue') {
            if (typeof localizable.lineId !== 'string' || !localizable.lineId.trim()) return;
            if (typeof localizable.text !== 'string') return;

            references.push({
                kind: 'dialogue',
                lineId: localizable.lineId,
                namespace: options.namespace,
                path,
                text: localizable.text,
            });
            return;
        }

        if (command.type === 'choice' && Array.isArray(localizable.options)) {
            for (const option of localizable.options) {
                if (typeof option.labelId !== 'string' || !option.labelId.trim()) continue;
                if (typeof option.label !== 'string') continue;

                references.push({
                    choiceId: typeof localizable.id === 'string' ? localizable.id : undefined,
                    kind: 'choice-option',
                    lineId: option.labelId,
                    namespace: options.namespace,
                    optionId: typeof option.id === 'string' ? option.id : undefined,
                    path,
                    text: option.label,
                });
            }
        }
    });

    return references;
}

export function resolveLocalizedText(
    bundle: LocaleBundle,
    lineId: string,
    options: ResolveLocalizedTextOptions = {},
): string | undefined {
    if (options.namespace) {
        const entries = Object.hasOwn(bundle.namespaces, options.namespace) ? bundle.namespaces[options.namespace] : undefined;
        return entries && Object.hasOwn(entries, lineId) ? entries[lineId] : options.fallback;
    }

    for (const namespace of Object.values(bundle.namespaces)) {
        const value = Object.hasOwn(namespace, lineId) ? namespace[lineId] : undefined;
        if (value !== undefined) {
            return value;
        }
    }

    return options.fallback;
}

export function validateLocalizationCoverage(
    bundle: LocaleBundle,
    references: TextLocalizationReference[],
): LocalizationCoverageResult {
    const usedEntries = new Set<string>();
    const missing: TextLocalizationReference[] = [];

    for (const reference of references) {
        const resolved = resolveLocalizedText(bundle, reference.lineId, {
            namespace: reference.namespace,
        });

        if (resolved === undefined) {
            missing.push(reference);
            continue;
        }

        const namespace = reference.namespace || Object.entries(bundle.namespaces)
            .find(([, entries]) => Object.hasOwn(entries, reference.lineId) && entries[reference.lineId] !== undefined)?.[0];
        usedEntries.add(toEntryKey(namespace, reference.lineId));
    }

    return {
        missing,
        references,
        unused: collectUnusedEntries(bundle, usedEntries),
    };
}

function collectUnusedEntries(bundle: LocaleBundle, usedEntries: Set<string>): LocaleEntryReference[] {
    const unused: LocaleEntryReference[] = [];

    for (const [namespace, entries] of Object.entries(bundle.namespaces)) {
        for (const lineId of Object.keys(entries)) {
            if (!usedEntries.has(toEntryKey(namespace, lineId))) {
                unused.push({ lineId, namespace });
            }
        }
    }

    return unused.toSorted((left, right) => (
        left.namespace.localeCompare(right.namespace)
        || left.lineId.localeCompare(right.lineId)
    ));
}

function toEntryKey(namespace: string | undefined, lineId: string): string {
    return JSON.stringify([namespace, lineId]);
}

function visitCommands(
    commands: BaseCommand[],
    basePath: (number | string)[],
    visitor: (command: BaseCommand, path: (number | string)[]) => void,
): void {
    for (const [index, command] of commands.entries()) {
        const path = [...basePath, index];
        visitor(command, path);

        const localizable = command as LocalizableCommand;
        if (command.type === 'block') visitNestedCommands(localizable.commands, [...path, 'commands'], visitor);
        if (command.type === 'if') {
            visitNestedCommands(localizable.onFalse, [...path, 'onFalse'], visitor);
            visitNestedCommands(localizable.onTrue, [...path, 'onTrue'], visitor);
        }
        if (command.type === 'for' || command.type === 'while') visitNestedCommands(localizable.body, [...path, 'body'], visitor);

        if (command.type === 'choice' && Array.isArray(localizable.options)) {
            for (const [optionIndex, option] of localizable.options.entries()) {
                visitNestedCommands(option.commands, [...path, 'options', optionIndex, 'commands'], visitor);
            }
        }
    }
}

function visitNestedCommands(
    commands: BaseCommand[] | undefined,
    path: (number | string)[],
    visitor: (command: BaseCommand, path: (number | string)[]) => void,
): void {
    if (!commands) return;
    visitCommands(commands, path, visitor);
}

export * from '../runtime/presentationLocalization';

export { localizationSourceHash, recognizedLocalizationSourceHash } from './localizationSourceHash';
