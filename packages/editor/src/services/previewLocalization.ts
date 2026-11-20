import type { Engine, LocaleSelection, PresentationResources, PresentationText, PresentationTextResolver, RuntimeLocalizationCatalog, Script } from '@zeffuro/zerith-core';
import type { VoiceConvention } from '@zeffuro/zerith-core/source';

import { buildVoiceConventionIndex, voiceConventionSourceUnits } from '@zeffuro/zerith-core/source';
import { createRuntimeLocalization } from '@zeffuro/zerith-core/utils/Localization';

import { SOURCE_PREVIEW_LOCALE } from './localizationPreview';
import { ownLocalizationValue } from './localizationRecords';
import { narrativeDataSignature } from './narrativeDebugModel';

export type PreviewLocalizationGateway = { capture?(): LocalizationProof | undefined; refresh(script?: Script): boolean; resolve: PresentationTextResolver; resources: PresentationResources; };
type LocalizationProof = Readonly<{ current: () => boolean; signature: string }>;
type Snapshot = { catalog: RuntimeLocalizationCatalog; selection?: LocaleSelection };
const bindings = new WeakMap<Engine, { gateway: Pick<PreviewLocalizationGateway, 'capture' | 'refresh'> }>();

export function bindPreviewLocalization(engine: Engine, gateway: Pick<PreviewLocalizationGateway, 'capture' | 'refresh'>): () => void {
    const binding = { gateway };
    bindings.set(engine, binding);
    return () => { if (bindings.get(engine) === binding) bindings.delete(engine); };
}

export function capturePreviewLocalization(engine: Engine): LocalizationProof | undefined {
    const binding = bindings.get(engine);
    const proof = binding?.gateway.capture?.();
    if (proof?.current() && bindings.get(engine) === binding) return { current: () => bindings.get(engine) === binding && proof.current(), signature: proof.signature };
}

export function createPreviewLocalizationGateway(read: (script?: Script) => Snapshot, owns: () => boolean): PreviewLocalizationGateway {
    let resolve: PresentationTextResolver = sourceText;
    let resources: PresentationResources | undefined;
    let proof: LocalizationProof | undefined;
    let generation = 0;
    return { capture: () => proof?.current() ? proof : undefined, refresh: script => {
        const request = ++generation;
        if (!owns()) return false;
        const snapshot = read(script);
        const next = createRuntimeLocalization(snapshot.catalog, snapshot.selection);
        if (!owns() || generation !== request) return false;
        resolve = next.resolve;
        resources = next.resources;
        proof = undefined;
        try {
            const selection = next.getSelection();
            const { catalog } = snapshot;
            const font = next.resources.font();
            const autoVoice = catalog.autoVoice && {
                entries: catalog.autoVoice.index.status === 'ready' ? catalog.autoVoice.index.entries : undefined,
                previewScene: catalog.autoVoice.previewScene,
                status: catalog.autoVoice.index.status,
            };
            const signature = narrativeDataSignature(selection.kind === 'source' ? { autoVoice, selection } : {
                autoVoice,
                bundle: ownLocalizationValue(catalog.locales, selection.locale), fontLoaded: !!font?.renderFamily,
                macroNamespaces: catalog.macroNamespaces, macros: catalog.macros, profile: ownLocalizationValue(catalog.profiles, selection.locale),
                sceneNamespaces: catalog.sceneNamespaces, scenes: catalog.scenes, selection,
            }, 400_000);
            if (signature.length <= 16 * 1024 * 1024 && owns() && generation === request) {
                const witness: LocalizationProof = Object.freeze({ current: () => proof === witness && owns() && proof === witness, signature });
                proof = witness;
            }
        } catch { /* Large locale catalogs remain available for ordinary preview. */ }
        return true;
    }, resolve: (text, context) => owns() ? resolve(text, context) : text.source, resources: {
        captureImages: () => { const image = owns() ? resources?.captureImages() : undefined; return url => owns() ? image?.(url) ?? url : url; },
        font: () => owns() ? resources?.font() : undefined,
        image: url => owns() ? resources?.image(url) ?? url : url,
        key: () => owns() ? resources?.key() ?? 'source' : 'source',
        voice: (text, context, owner) => owns() ? resources?.voice(text, context, owner) : undefined,
    } };
}

export function previewLocalizationSnapshot(input: {
    activeFile?: string;
    previewLocale?: string;
    scenePaths: Record<string, string | undefined>;
    voiceInventory?: readonly string[];
    voiceMatching?: VoiceConvention;
} & RuntimeLocalizationCatalog, script?: Script): Snapshot {
    const active = input.activeFile === undefined ? undefined : pathKey(input.activeFile);
    const matches = Object.entries(input.scenePaths).filter(([, path]) => path !== undefined && pathKey(path) === active);
    const match = matches.length === 1 ? matches[0][0] : undefined;
    const namespace = match === undefined ? undefined : ownLocalizationValue(input.sceneNamespaces, match) ?? `scene.${match}`;
    const scenes = script && namespace !== undefined ? { ...input.scenes, preview: script } : input.scenes;
    const sceneNamespaces = script && namespace !== undefined ? { ...input.sceneNamespaces, preview: namespace } : input.sceneNamespaces;
    const selection: LocaleSelection | undefined = input.previewLocale === SOURCE_PREVIEW_LOCALE ? { kind: 'source' }
        : (input.previewLocale === undefined ? undefined : { kind: 'locale', locale: input.previewLocale });
    const catalog: RuntimeLocalizationCatalog = { ...input, sceneNamespaces, scenes };
    if (input.voiceMatching && input.voiceInventory) {
        const canonicalScenes = script && match !== undefined ? { ...input.scenes, [match]: script } : input.scenes;
        const units = voiceConventionSourceUnits({ ...input, scenes: canonicalScenes });
        catalog.autoVoice = { index: buildVoiceConventionIndex(input.voiceMatching, units, input.voiceInventory), previewScene: script ? match : undefined };
    }
    if (script && namespace === undefined) {
        catalog.scenes = Object.fromEntries(Object.entries(catalog.scenes ?? {}).filter(([name]) => name !== 'preview'));
    }
    return { catalog, selection };
}

export function refreshStoppedPreviewLocalization(engine: Engine, script?: Script): boolean {
    const binding = bindings.get(engine);
    if (!binding) return true;
    if (engine.flow.isStarted || engine.flow.isBusy) return false;
    return binding.gateway.refresh(script);
}

function pathKey(path: string): string {
    return path.replaceAll('\\', '/').replaceAll(/\/+/gu, '/');
}

function sourceText(text: PresentationText): string { return text.source; }
