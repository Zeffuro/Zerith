import type { Engine, ExecutionContext, IStorageProvider, NativeShownChoice, SaveState, Script, SystemState } from '@zeffuro/zerith-core';

import { bootstrapEngine, captureNativeShownChoice, chooseNativeShownChoiceOption } from '@zeffuro/zerith-core';
import { buildVoiceConventionIndex, voiceConventionSourceUnits } from '@zeffuro/zerith-core/source';

import type { PlaytestScenario } from './playtestModel';

import { loadProjectManifest, resolveProjectFilePath } from '../../store/project/projectPreparation';
import { isRecord } from '../../utils/typeGuards';
import { fsReadDirectory, fsReadTextFile } from '../fs';
import { createIsolatedProjectAssetResolver } from '../runtime/assetUrls';
import { readVoiceMatchingInventory } from '../voiceMatchingInventory';
import { validatePlaytestTarget } from './playtestModel';

type Presentation = ({ choice: NativeShownChoice; kind: 'choice' } | { kind: 'dialogue' }) & { context: ExecutionContext };
type SaveCheckResult = { presentation: Presentation['kind']; scene: string };

const slot = 1;
const maxCommands = 2000;
const timeoutMs = 15_000;

export async function checkPlaytestSave(projectPath: string, scenario: PlaytestScenario, signal: AbortSignal): Promise<SaveCheckResult> {
    const controller = new AbortController();
    const { signal: lifetime } = controller;
    const fail = (error: Error) => controller.abort(error);
    const cancel = () => fail(new Error('The check was cancelled.'));
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();

    const resolver = createIsolatedProjectAssetResolver(projectPath);
    const values = new Map<string, string>();
    const storage: IStorageProvider = {
        getItem: key => values.get(key),
        removeItem: key => { values.delete(key); },
        setItem: (key, value) => { values.set(key, value); },
    };
    const deadline = performance.now() + timeoutMs;
    const timeout = () => fail(new Error(`No result within ${timeoutMs / 1000} seconds.`));
    const timer = globalThis.setTimeout(timeout, timeoutMs);
    const owns = () => !lifetime.aborted;
    let engine: Engine | undefined;
    let stage = 'Read saved project';
    const { promise: cancelled, reject } = Promise.withResolvers<never>();
    const rejectCancelled = () => reject(lifetime.reason instanceof Error ? lifetime.reason : new Error('The check was cancelled.'));
    lifetime.addEventListener('abort', rejectCancelled, { once: true });
    if (lifetime.aborted) rejectCancelled();

    const run = async (): Promise<SaveCheckResult> => {
        lifetime.throwIfAborted();
        const manifestPath = `${projectPath.replace(/\/+$/u, '')}/game.json`;
        const rawManifest: unknown = JSON.parse(await fsReadTextFile(manifestPath));
        lifetime.throwIfAborted();
        const macros = await readSavedMacros(projectPath, checkManifestReferences(rawManifest).macros);
        lifetime.throwIfAborted();
        const project = await loadProjectManifest(projectPath);
        lifetime.throwIfAborted();
        checkManifestReferences(project.manifest);
        for (const name of Object.keys(project.manifest.scenes ?? {})) {
            if (!Object.hasOwn(project.scenes, name)) throw new Error(`Saved scene '${name}' could not be loaded.`);
        }
        validatePlaytestTarget(scenario, project.scenes, Object.keys(project.items), Object.keys(project.locales));

        stage = 'Start isolated runtime';
        const { localization, ...manifest } = project.manifest;
        const profile = scenario.locale && localization?.profiles?.[scenario.locale];
        const voiceUnits = manifest.voiceMatching && voiceConventionSourceUnits({
            macroNamespaces: localization?.macroNamespaces, macros, sceneNamespaces: project.sceneNamespaces, scenes: project.scenes,
        });
        const voiceInventory = manifest.voiceMatching && voiceUnits && await readVoiceMatchingInventory(projectPath, manifest.voiceMatching, voiceUnits, fsReadDirectory, owns);
        lifetime.throwIfAborted();
        const autoVoice = voiceInventory && { index: buildVoiceConventionIndex(manifest.voiceMatching, voiceUnits, voiceInventory) };
        const runtime = await bootstrapEngine({
            assetResolver: async url => {
                lifetime.throwIfAborted();
                try {
                    checkLocalPath(url);
                    return await resolver.resolve(url);
                } catch (error) {
                    fail(new Error(`Asset '${url}' could not be resolved: ${errorMessage(error)}`, { cause: error }));
                    throw error;
                }
            },
            authoredReadTracking: false,
            autoVoice,
            canvas: document.createElement('canvas'),
            characters: project.characters,
            config: {
                accessibility: { reducedMotion: true },
                audio: { muted: true },
                display: { scaleMode: 'fixed' },
                storage,
            },
            defaultBlipUrl: '',
            items: project.items,
            locales: project.locales,
            localeSelection: scenario.locale ? { kind: 'locale', locale: scenario.locale } : { kind: 'source' },
            macros,
            manifest: { ...manifest, localization: { ...localization, profiles: profile && scenario.locale ? { [scenario.locale]: profile } : {} } },
            sceneNamespaces: project.sceneNamespaces,
            scenes: project.scenes,
            signal: lifetime,
        });
        engine = runtime;
        if (lifetime.aborted) runtime.destroy();
        lifetime.throwIfAborted();
        runtime.input.detach();

        // Flow can run a loop entirely in microtasks, before the timeout can fire.
        let commands = 0;
        runtime.events.on('flow:execution', context => {
            if (++commands > maxCommands) fail(new Error(`The route exceeded ${maxCommands} commands.`));
            else if (performance.now() >= deadline) timeout();
            else if (!context.commandType || !runtime.getHandler(context.commandType)) fail(new Error(`Unsupported command '${context.commandType ?? 'unknown'}'.`));
            if (lifetime.aborted) runtime.flow.stop();
        });
        const logError = runtime.logger.error.bind(runtime.logger);
        runtime.logger.error = (message, ...details) => {
            logError(message, ...details);
            fail(new Error(message));
        };

        stage = 'Replay route';
        runtime.stateManager.replaceState(scenario.state);
        for (const id of scenario.inventory) {
            if (!runtime.items.add(id)) throw new Error(`Could not add inventory item '${id}'.`);
        }
        await runtime.scenes.jumpToScene(scenario.scene, scenario.index, owns);
        lifetime.throwIfAborted();
        runtime.start();
        const before = await replayRoute(runtime, scenario, lifetime);

        stage = 'Write save';
        const scene = runtime.currentSceneName;
        const state = canonicalJson(runtime.state);
        const dialogue = before.kind === 'dialogue' ? dialogueSignature(runtime.stateManager.system.dialogue) : undefined;
        const inventory = canonicalJson(runtime.items.getAll());
        const continuation = runtime.flow.captureSaveContinuation?.();
        if (!continuation || !matchesPresentation(continuation, before)) throw new Error('Exact authored save continuation is unavailable.');
        if (!runtime.saves.save(slot) || !runtime.saves.hasSlot(slot)) throw new Error('The isolated slot was not written.');

        stage = 'Read save';
        const save = await runtime.saves.load(slot);
        lifetime.throwIfAborted();
        if (!save || save.saveSchemaVersion !== 3 || save.meta.saveSchemaVersion !== 3 || save.meta.slot !== slot
            || save.sceneName !== scene || save.narrative?.version !== 1 || canonicalJson(save.narrative.items) !== inventory
            || canonicalJson(save.state) !== state || canonicalJson(save.continuation) !== canonicalJson(continuation)) {
            throw new Error('The written slot did not return the expected version 3 narrative state and continuation.');
        }

        stage = 'Restore save';
        let notification: SaveState | undefined;
        runtime.events.once('state:loaded', data => { notification = data; });
        runtime.state = {};
        runtime.items.clear();
        await runtime.applySaveState(save);
        lifetime.throwIfAborted();
        if (!notification || notification.sceneName !== scene || canonicalJson(notification.state) !== state) {
            throw new Error('The runtime did not report the expected restored state.');
        }

        stage = 'Verify restored presentation';
        const after = await nextPresentation(runtime, lifetime, before.context);
        if (runtime.currentSceneName !== scene || after.kind !== before.kind || after.context.generation === before.context.generation
            || canonicalJson(after.context.provenance) !== canonicalJson(before.context.provenance)) {
            throw new Error('Playback did not resume at the saved authored presentation.');
        }
        const restored = runtime.flow.captureSaveContinuation?.();
        if (!restored || !matchesPresentation(restored, after) || canonicalPrimary(restored) !== canonicalPrimary(continuation)) throw new Error('The saved continuation was not restored.');
        if (before.kind === 'dialogue' && (!dialogue || dialogueSignature(runtime.stateManager.system.dialogue) !== dialogue)) throw new Error('The restored dialogue differs from the saved presentation.');
        if (before.kind === 'choice' && after.kind === 'choice' && canonicalJson(after.choice.options) !== canonicalJson(before.choice.options)) {
            throw new Error('The restored choice options differ from the saved presentation.');
        }
        if (canonicalJson(runtime.state) !== state) throw new Error('The saved variables were not restored.');
        if (canonicalJson(runtime.items.getAll()) !== inventory) throw new Error('The saved inventory was not restored.');
        return { presentation: after.kind, scene };
    };

    try {
        return await Promise.race([run(), cancelled]);
    } catch (error) {
        throw new Error(`${stage}: ${errorMessage(error)}`, { cause: error });
    } finally {
        globalThis.clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        lifetime.removeEventListener('abort', rejectCancelled);
        engine?.destroy();
        resolver.dispose();
        values.clear();
    }
}

function canonicalJson(value: unknown): string | undefined {
    return JSON.stringify(value, (_, entry: unknown) => isRecord(entry)
        ? Object.fromEntries(Object.keys(entry).toSorted().map(key => [key, entry[key]]))
        : entry);
}

function canonicalPrimary({ injectedCommands, nextIndex, replay, runtimeScript, sourceFingerprint }: NonNullable<SaveState['continuation']>): string | undefined {
    return canonicalJson({ injectedCommands, nextIndex, replay, runtimeScript, sourceFingerprint });
}

function checkLocalPath(path: string): void {
    const decoded = decodeURIComponent(path);
    if (/[:\\]/u.test(decoded) || decoded.startsWith('//') || decoded.split('/').includes('..')
        || [...decoded].some(character => character.codePointAt(0)! < 32)) {
        throw new Error('Only paths inside the saved project are supported.');
    }
}

function checkManifestReferences(manifest: unknown): Record<string, unknown> {
    if (!isRecord(manifest)) throw new Error('The saved manifest must be an object.');
    if (['plugins', 'runtimePlugins'].some(key => {
        const reference = manifest[key];
        return typeof reference === 'object' && reference !== null ? Object.keys(reference).length > 0 : Boolean(reference);
    })) throw new Error('This check requires the built-in runtime without declared plugins.');
    const locales = isRecord(manifest.localization) ? manifest.localization.locales : undefined;
    const references = [manifest.characters, manifest.items, manifest.macros,
        ...(isRecord(manifest.scenes) ? Object.values(manifest.scenes) : []),
        ...(isRecord(locales) ? Object.values(locales) : [])];
    for (const reference of references) if (typeof reference === 'string') checkLocalPath(reference);
    return manifest;
}

function dialogueSignature(dialogue: SystemState['dialogue']): string | undefined {
    return dialogue && canonicalJson({ ...dialogue, speaker: dialogue.speaker.trim() || 'Narrator' });
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function matchesPresentation(continuation: NonNullable<SaveState['continuation']>, presentation: Presentation): boolean {
    const replay = continuation.provenance?.replay;
    return continuation.replay?.kind === presentation.kind && replay?.origin.kind === 'authored'
        && canonicalJson(replay) === canonicalJson(presentation.context.provenance);
}

async function nextPresentation(engine: Engine, signal: AbortSignal, previous?: ExecutionContext): Promise<Presentation> {
    const { flow } = engine;
    for (;;) {
        signal.throwIfAborted();
        const context = flow.currentPresentationContext;
        if (flow.currentPresentationSettled && context && context !== previous) {
            if (context.provenance.origin.kind !== 'authored') throw new Error('The settled presentation has no exact authored source.');
            if (flow.currentInteraction === 'choice') {
                const choice = captureNativeShownChoice(flow);
                if (choice?.execution !== context) throw new Error('The shown choice has no exact authored option indices.');
                return { choice, context, kind: 'choice' };
            }
            if (flow.currentInteraction === 'dialogue' && !flow.isBusy) return { context, kind: 'dialogue' };
        }
        if (!flow.isBusy) throw new Error('The route ended before reaching the next settled dialogue or choice.');
        if (flow.currentInteraction === 'dialogue') engine.events.emit('input:confirm');
        await new Promise<void>(resolve => { globalThis.setTimeout(resolve, 16); });
    }
}

async function readSavedMacros(projectPath: string, source: unknown): Promise<Record<string, Script>> {
    if (source === undefined) return {};
    const candidate: unknown = typeof source === 'string'
        ? JSON.parse(await fsReadTextFile(resolveProjectFilePath(projectPath, source))) : source;
    if (!isRecord(candidate)) throw new Error('Saved macros must be an object of command arrays.');
    for (const [name, commands] of Object.entries(candidate)) {
        if (!Array.isArray(commands)) throw new TypeError(`Saved macro '${name}' must be a command array.`);
    }
    return candidate as Record<string, Script>;
}

async function replayRoute(engine: Engine, scenario: PlaytestScenario, signal: AbortSignal): Promise<Presentation> {
    let previous: ExecutionContext | undefined;
    let selected = 0;
    for (;;) {
        const presentation = await nextPresentation(engine, signal, previous);
        if (selected === scenario.choices.length) return presentation;
        previous = presentation.context;
        if (presentation.kind === 'dialogue') {
            engine.events.emit('input:next');
            continue;
        }
        const index = scenario.choices[selected];
        const option = presentation.choice.options.find(candidate => candidate.index === index);
        if (!option) throw new Error(`Recorded choice ${selected + 1} has no option ${index}.`);
        const result = chooseNativeShownChoiceOption(option, engine.flow, () => !signal.aborted);
        if (result?.outcome !== 'selected') throw new Error(`Recorded choice ${selected + 1}, option ${index}, could not be selected.`);
        selected++;
    }
}
