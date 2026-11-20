import type { VoiceConventionIndex } from '../source/voiceConvention';
import type { BaseCommand, DialogueVoiceAttachment, DialogueVoiceReference, ExecutionContext, LocaleBundle, LocaleResourceProfile, Script } from '../types';
import type { AuthoredVoiceOwner } from './authoredVoiceOwner';

import { LocaleBundleSchema, LocaleResourceProfilesSchema, LocalizationConfigSchema } from '../schemas/localizationSchemas';
import { normalizeDialogueVoiceAttachment } from '../utils/DialogueVoice';
import { authoredVoiceAddress } from './authoredVoiceOwner';

export type LocaleSelection = { readonly kind: 'locale'; readonly locale: string } | { readonly kind: 'source' };
export interface PresentationResources {
    captureImages(): (url: string) => string;
    font(): Readonly<{ assetUrl: string; family: string; renderFamily?: string }> | undefined;
    image(url: string): string;
    key(): string;
    voice(text: PresentationVoice, context?: ExecutionContext, owner?: AuthoredVoiceOwner): DialogueVoiceAttachment | undefined;
}
export type PresentationText = { kind: 'choice-option' | 'dialogue'; lineId?: string; optionIndex?: number; source: string };
export type PresentationTextResolver = (text: PresentationText, context?: ExecutionContext) => string;
export type PresentationVoice = { lineId?: string; source: string; voice?: DialogueVoiceReference };
export interface RuntimeLocalization {
    readonly availableLocales: readonly string[];
    getSelection(): LocaleSelection;
    resolve: PresentationTextResolver;
    resolveSelection(selection?: LocaleSelection): LocaleSelection;
    readonly resources: PresentationResources;
    setSelection(selection?: LocaleSelection): LocaleSelection;
    stageResources?(selection?: LocaleSelection): () => void;
}
export type RuntimeLocalizationCatalog = {
    autoVoice?: Readonly<{ index: VoiceConventionIndex; previewScene?: string }>;
    defaultLocale?: string;
    fontFamilies?: Readonly<Record<string, string>>;
    locales?: Readonly<Record<string, LocaleBundle>>;
    macroNamespaces?: Readonly<Record<string, string | undefined>>;
    macros?: Readonly<Record<string, Script>>;
    profiles?: Readonly<Record<string, LocaleResourceProfile>>;
    sceneNamespaces?: Readonly<Record<string, string | undefined>>;
    scenes?: Readonly<Record<string, Script>>;
};
type SourceEntry = { lineId: string; source: string };
type SourceUnit = { entries: ReadonlyMap<string, SourceEntry>; namespace: string };

export function createRuntimeLocalization(input: RuntimeLocalizationCatalog, selected?: LocaleSelection): RuntimeLocalization {
    const autoVoice = input.autoVoice;
    const bundles = new Map<string, LocaleBundle>();
    for (const name of Object.keys(input.locales ?? {})) {
        const parsed = LocaleBundleSchema.safeParse(own(input.locales, name));
        if (parsed.success) bundles.set(name, parsed.data);
    }
    const metadata = LocalizationConfigSchema.safeParse({ ...(input.defaultLocale === undefined ? {} : { defaultLocale: input.defaultLocale }),
        ...(input.macroNamespaces === undefined ? {} : { macroNamespaces: input.macroNamespaces }) });
    const defaultLocale = metadata.success ? metadata.data.defaultLocale : undefined;
    const units = new Map<string, SourceUnit>();
    for (const kind of ['scene', 'macro'] as const) {
        const scripts = kind === 'scene' ? input.scenes : input.macros;
        const namespaces = kind === 'scene' ? input.sceneNamespaces : (metadata.success ? metadata.data.macroNamespaces : undefined);
        for (const name of Object.keys(scripts ?? {})) {
            const script = own(scripts, name);
            if (!Array.isArray(script)) continue;
            const namespace = own(namespaces, name);
            units.set(JSON.stringify([kind, name]), { entries: indexSource(script), namespace: typeof namespace === 'string' && namespace.trim() ? namespace.trim() : `${kind}.${name}` });
        }
    }
    const fallback: LocaleSelection = defaultLocale !== undefined && bundles.has(defaultLocale)
        ? Object.freeze({ kind: 'locale', locale: defaultLocale }) : Object.freeze({ kind: 'source' });
    const resolveSelection = (value?: LocaleSelection): LocaleSelection => {
        const candidate = parseLocaleSelection(value);
        return candidate?.kind === 'source' || candidate?.kind === 'locale' && bundles.has(candidate.locale) ? candidate : fallback;
    };
    let selection = resolveSelection(selected);
    const parsedProfiles = LocaleResourceProfilesSchema.safeParse(Object.getOwnPropertyDescriptor(input, 'profiles')?.value ?? {});
    const profiles = parsedProfiles.success ? parsedProfiles.data : {};
    const families = Object.getOwnPropertyDescriptor(input, 'fontFamilies')?.value as Readonly<Record<string, string>> | undefined;
    const fontFamilies = new Map(Object.keys(families ?? {}).flatMap(locale => { const family = own(families, locale); return typeof family === 'string' ? [[locale, family] as const] : []; }));
    let staged: { selection: LocaleSelection } | undefined;
    const resourceSelection = () => staged?.selection ?? selection;
    const profile = () => { const selected = resourceSelection(); return selected.kind === 'locale' ? own(profiles, selected.locale) : undefined; };
    const sourceUnit = (text: PresentationText, context?: ExecutionContext) => {
        if (!text.lineId || context?.provenance.origin.kind !== 'authored') return;
        const address = context.provenance.origin.address;
        const unit = units.get(JSON.stringify([address.unit.kind, address.unit.name]));
        const expected = unit?.entries.get(entryKey(address.path, text.kind, text.optionIndex));
        return unit && expected?.lineId === text.lineId && expected.source === text.source ? unit : undefined;
    };
    return {
        availableLocales: Object.freeze([...bundles.keys()].toSorted()),
        getSelection: () => selection,
        resolve: (text, context) => {
            if (selection.kind === 'source') return text.source;
            const unit = sourceUnit(text, context);
            return unit && text.lineId ? own(own(bundles.get(selection.locale)?.namespaces, unit.namespace), text.lineId) ?? text.source : text.source;
        },
        resolveSelection,
        resources: {
            captureImages: () => { const images = profile()?.images; return url => own(images, url) ?? url; },
            font: () => {
                const font = profile()?.font;
                const selected = resourceSelection();
                const renderFamily = selected.kind === 'locale' ? fontFamilies.get(selected.locale) : undefined;
                return font ? { ...font, ...(renderFamily ? { renderFamily } : {}) } : undefined;
            },
            image: url => own(profile()?.images, url) ?? url,
            key: () => profile() ? JSON.stringify(resourceSelection()) : 'source',
            voice: (text, context, owner) => {
                const unit = sourceUnit({ ...text, kind: 'dialogue' }, context);
                const reference = unit && text.lineId ? own(own(profile()?.voices, unit.namespace), text.lineId) : undefined;
                if (reference !== undefined || text.voice !== undefined) return normalizeDialogueVoiceAttachment(reference ?? text.voice);
                if (!unit || !text.lineId || !owner || autoVoice?.index.status !== 'ready') return;
                const address = authoredVoiceAddress(owner, context, text.lineId, text.source);
                if (!address) return;
                const canonical = autoVoice.previewScene !== undefined && address.unit.kind === 'scene' && address.unit.name === 'preview'
                    ? { path: address.path, unit: { kind: 'scene', name: autoVoice.previewScene } } : address;
                const match = autoVoice.index.lookup(canonical, text.lineId);
                if (match.status === 'matched' && owner.current()) return { assetUrl: match.assetUrl };
            },
        },
        setSelection: value => { selection = resolveSelection(value); staged = undefined; return selection; },
        stageResources: value => {
            const stage = { selection: resolveSelection(value) };
            staged = stage;
            return () => { if (staged === stage) staged = undefined; };
        },
    };
}

export function parseLocaleSelection(value: unknown): LocaleSelection | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    const kind = own(record, 'kind');
    if (kind === 'source' && Object.keys(record).length === 1) return Object.freeze({ kind });
    const locale = own(record, 'locale');
    if (kind === 'locale' && typeof locale === 'string' && locale.length > 0 && Object.keys(record).length === 2) return Object.freeze({ kind, locale });
}

function entryKey(path: readonly (number | string)[], kind: PresentationText['kind'], optionIndex?: number): string {
    return JSON.stringify([path, kind, optionIndex]);
}

function indexSource(script: Script): ReadonlyMap<string, SourceEntry> {
    const entries = new Map<string, SourceEntry>();
    const visit = (commands: BaseCommand[], parent: (number | string)[]) => {
        for (const [index, command] of commands.entries()) {
            if (!command || typeof command !== 'object') continue;
            const path = [...parent, index];
            if (path.length > 256) continue;
            if (command.type === 'dialogue' && typeof command.lineId === 'string' && typeof command.text === 'string') entries.set(entryKey(path, 'dialogue'), { lineId: command.lineId, source: command.text });
            if (command.type === 'choice' && Array.isArray(command.options)) {
                for (const [optionIndex, candidate] of (command.options as unknown[]).entries()) {
                    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
                    const option = candidate as Record<string, unknown>;
                    if (typeof option.labelId === 'string' && typeof option.label === 'string') entries.set(entryKey(path, 'choice-option', optionIndex), { lineId: option.labelId, source: option.label });
                    if (Array.isArray(option.commands)) visit(option.commands as BaseCommand[], [...path, 'options', optionIndex, 'commands']);
                }
            }
            if (command.type === 'block' && Array.isArray(command.commands)) visit(command.commands as BaseCommand[], [...path, 'commands']);
            if (command.type === 'if') {
                if (Array.isArray(command.onTrue)) visit(command.onTrue as BaseCommand[], [...path, 'onTrue']);
                if (Array.isArray(command.onFalse)) visit(command.onFalse as BaseCommand[], [...path, 'onFalse']);
            }
            if ((command.type === 'for' || command.type === 'while') && Array.isArray(command.body)) visit(command.body as BaseCommand[], [...path, 'body']);
        }
    };
    visit(script, []);
    return entries;
}

function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
    return record ? Object.getOwnPropertyDescriptor(record, key)?.value as T | undefined : undefined;
}
