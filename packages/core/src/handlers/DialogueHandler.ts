import type { TextStyleOptions } from 'pixi.js';

import type { IAnimationManager, IAssetManager, IAudioManager, IDisplayManager, IEventBus, IFlowManager, IHistoryManager, IStateManager } from '../interfaces/managers';
import type { VoicePlayback } from '../interfaces/managers';
import type { IReadProgressManager } from '../managers/ReadProgressManager';
import type { PresentationAccessibility } from '../runtime/presentationAccessibility';
import type { PresentationResources, PresentationTextResolver } from '../runtime/presentationLocalization';
import type { DialogueAnnouncementHandler, ExecutionContext } from '../types';
import type { DialoguePresentation } from '../types';
import type { DialogueVoiceReference } from '../types';
import type { CharacterDefinition } from '../types';
import type { CommandHandler, SystemState } from '../types';
import type { BaseCommand } from '../types';
import type { Logger } from '../utils/Logger';
import type { TextMarkupMode } from '../utils/TextParser';
import type { ChoiceBounds } from './choice/ChoiceRenderer';
import type { DialogueReadSnapshot, DialogueSkipMode } from './dialogue/DialogueReadState';
import type { SpriteCommand } from './SpriteHandler';

import { captureAuthoredReadOwner, hasAuthoredReadFlow } from '../runtime/authoredReadIdentity';
import { runGeneratedCommand } from '../runtime/commandProvenance';
import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { consumeNativeDialogueExecution, registerNativeDialogueSettlement } from '../runtime/nativeDialogueSettlement';
import { presentationExecutionSignal } from '../runtime/presentationExecution';
import { isPresentationRestoreBindingCurrent, registerPresentationRestorer } from '../runtime/presentationRestore';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { ReducedMotionPreference } from '../runtime/reducedMotion';
import { takeReproducerRender } from '../runtime/reproducerRender';
import { DialoguePresentationSchema } from '../schemas';
import { waitForAbortableDelay, waitForEventsOrAbort } from '../utils/AsyncHelpers';
import { normalizeDialogueVoiceAttachment } from '../utils/DialogueVoice';
import { parseDisplayTextTags, resolveTemplateText } from '../utils/TextParser';
import { createDialogueAnnouncement, shouldAnnounceDialogue } from './dialogue/DialogueAnnouncement';
import { startDialogueCues } from './dialogue/DialogueCuePlayback';
import { DialogueReadState } from './dialogue/DialogueReadState';
import { DialogueRenderer } from './dialogue/DialogueRenderer';
import { DialogueVoiceController } from './dialogue/DialogueVoiceController';
import { TypewriterController } from './dialogue/TypewriterController';
import { SpriteHandler } from './SpriteHandler';

export interface DialogueCommand extends BaseCommand {
    backlogVisibility?: 'hide' | 'show';
    expressionRef?: string;
    instant?: boolean;
    lineId?: string;
    portraitSide?: 'left' | 'right';
    presentation?: DialoguePresentation;
    speaker: string;
    text: string;
    type: 'dialogue';
    voice?: DialogueVoiceReference;
}

export interface DialogueConfig {
    announceDialogue?: DialogueAnnouncementHandler;
    authoredRead?: boolean;
    authoredReadTracking?: boolean;
    backgroundAlpha?: number;
    backgroundColor?: number;
    borderColor?: number;
    borderWidth?: number;
    boxHeight?: number;
    boxWidth?: number;
    boxX?: number;
    boxY?: number;
    captions?: boolean;
    characters?: Record<string, CharacterDefinition>;
    defaultBlipUrl?: string;
    isDialogueActive?: () => boolean;
    localizeText?: PresentationTextResolver;
    markupMode?: TextMarkupMode;
    messageStyle?: Partial<TextStyleOptions>;
    motionPreference?: ReducedMotionPreference;
    nameStyle?: Partial<TextStyleOptions>;
    presentationAccessibility?: PresentationAccessibility;
    presentationResources?: PresentationResources;
    readNamespace?: () => string;
    readProgress?: IReadProgressManager;
    reducedMotion?: boolean;
    selfVoicing?: boolean;
    typewriterSpeed?: number;
    untrackedReadScenes?: readonly string[];
}

export const DEFAULT_TYPEWRITER_SPEED_MS = 30;
export const MAX_TYPEWRITER_SPEED_MS = 120;

interface TalkingSpriteSnapshot {
    animation?: string;
    animationFrame?: number;
    assetUrl?: string;
    id: string;
    pose?: string;
    talkAnimation: string;
}

export class DialogueHandler implements CommandHandler<DialogueCommand> {
    public type = 'dialogue' as const;
    public get autoNext(): boolean {
        return (this.completedDialogue && this.readState.canSkip()) || (this.autoAdvanceReady && this.autoAdvanceDelay !== undefined);
    }
    #epoch = 0;
    #settledContext: ExecutionContext | undefined;
    #settledEpoch: number | undefined;
    private activeAbortController: AbortController | undefined;
    private readonly assets: IAssetManager;
    private readonly audio: IAudioManager;
    private autoAdvanceDelay: number | undefined;
    private autoAdvanceReady = false;
    private autoAdvanceRevision = 0;
    private completedDialogue = false;
    private readonly config: DialogueConfig;
    private readonly events: IEventBus;
    private readonly flow: IFlowManager;
    private readonly history: IHistoryManager;
    private lineVoice: undefined | VoicePlayback;
    private readonly logger: Logger;
    private readonly motion: ReducedMotionPreference;
    private readonly readState: DialogueReadState;
    private readonly renderer: DialogueRenderer;
    private readonly state: IStateManager;
    private readonly typewriter: TypewriterController;
    private readonly voices: DialogueVoiceController;

    constructor(
        assets: IAssetManager,
        animations: IAnimationManager,
        audio: IAudioManager,
        display: IDisplayManager,
        events: IEventBus,
        flow: IFlowManager,
        history: IHistoryManager,
        logger: Logger,
        state: IStateManager,
        config: DialogueConfig,
    ) {
        this.assets = assets;
        this.audio = audio;
        this.events = events;
        this.flow = flow;
        this.history = history;
        this.logger = logger;
        this.state = state;
        this.motion = config.motionPreference ?? new ReducedMotionPreference(config.reducedMotion);
        this.config = {
            characters: {},
            markupMode: 'zerith',
            ...config,
            typewriterSpeed: normalizeTypewriterSpeed(config.typewriterSpeed),
        };
        this.renderer = new DialogueRenderer(this.config, animations, display, this.assets);
        this.typewriter = new TypewriterController();
        this.voices = new DialogueVoiceController(assets, audio, logger);
        this.readState = new DialogueReadState(config.readProgress, config.readNamespace, config.untrackedReadScenes, config.authoredReadTracking);
        if (new.target === DialogueHandler) registerNativeDialogueSettlement(this, context => !!context && this.#settledContext === context && this.#settledEpoch === this.#epoch);
        const execute = this.execute, renderer = this.renderer, typewriter = this.typewriter, voices = this.voices;
        const restore = this.restoreSystem.bind(this);
        const fields = [captureRestoreFields(this, ['assets', 'audio', 'config', 'events', 'flow', 'history', 'logger', 'readState', 'renderer', 'state', 'typewriter', 'voices']),
            captureRestoreFields(this.renderer, ['animations', 'assets', 'config', 'display']), captureRestoreFields(this.readState, ['namespace', 'progress'])];
        const bindings = () => fields.every(current => current());
        if (new.target === DialogueHandler) registerPresentationRestorer(this, { current: bindings, restore: (system, owns) => restore(system, owns) }, [this.renderer, this.readState, this.typewriter, this.voices]);
        if (new.target === DialogueHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const epoch = this.#epoch;
            const fields = captureRestoreFields(this, ['activeAbortController', 'autoAdvanceReady', 'completedDialogue', 'renderer', 'voices', 'typewriter']);
            return { current: () => fields() && this.#epoch === epoch && Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute,
                retire: () => {
                    this.#epoch++; this.autoAdvanceReady = false; this.completedDialogue = false;
                    retireRenderer.call(renderer); retireVoices.call(voices); retireTypewriter.call(typewriter);
                } };
        } });
    }

    public destroy(): void {
        this.reset();
    }

    execute = async (command: DialogueCommand, context?: ExecutionContext) => {
        const nativeContext = consumeNativeDialogueExecution(this, command, context);
        this.#settledContext = nativeContext;
        const render = takeReproducerRender(context);
        const authored = this.config.authoredRead !== false && (this.config.authoredRead === true || hasAuthoredReadFlow(this.flow));
        const owner = authored || nativeContext ? captureAuthoredReadOwner(this.flow, command, context) : undefined;
        const readOwner = authored ? owner ?? false : undefined;
        if (this.flow.isRestoringPresentation) {
            const epoch = this.#epoch;
            const current = () => isPresentationRestoreBindingCurrent(this) && this.#epoch === epoch && (!context || this.flow.currentPresentationContext === context) && (!readOwner || readOwner.current());
            if (!current()) return;
            this.readState.begin(command.lineId, readOwner);
            if (!current()) return;
            let dialogue = this.state.system.dialogue;
            if (render?.kind !== 'dialogue' || !dialogue) {
                const localized = this.config.localizeText?.({ kind: 'dialogue', lineId: command.lineId, source: command.text }, context) ?? command.text;
                if (!current()) return;
                const text = resolveTemplateText(localized, this.state);
                if (!current()) return;
                dialogue = { ...dialogue, speaker: command.speaker, text };
            }
            const system = { ...this.state.system, dialogue };
            await this.restoreSystem(system, current);
            if (current()) {
                this.state.system.dialogue = system.dialogue; this.readState.markRevealed(false);
                this.completedDialogue = true; this.#settledEpoch = this.#epoch;
                if (context) this.flow.markPresentationSettled?.(context);
            }
            return;
        }
        const epoch = ++this.#epoch;
        this.activeAbortController?.abort();
        this.autoAdvanceReady = false;
        this.completedDialogue = false;
        const abortController = new AbortController();
        this.activeAbortController = abortController;
        const executionSignal = presentationExecutionSignal(context);
        const signal = executionSignal ? AbortSignal.any([abortController.signal, executionSignal]) : abortController.signal;
        const current = () => !signal.aborted && this.#epoch === epoch && this.activeAbortController === abortController
            && (!owner || owner.current());
        if (!current()) return;
        this.readState.begin(command.lineId, readOwner);
        if (!current()) return;

        this.flow.consumeSkip();
        this.renderer.ensureUI();
        this.renderer.setFontFamily(this.config.presentationResources?.font()?.renderFamily);

        const localizedText = this.config.localizeText?.({ kind: 'dialogue', lineId: command.lineId, source: command.text }, context) ?? command.text;
        const resolvedText = resolveTemplateText(localizedText, this.state);

        const speaker = coerceSpeaker(command.speaker);
        const characterEntry = this.findCharacter(speaker);
        const charData = characterEntry?.[1];
        const voice = this.config.presentationResources?.voice({ lineId: command.lineId, source: command.text, voice: command.voice }, context, nativeContext ? owner : undefined)
            ?? normalizeDialogueVoiceAttachment(command.voice);
        const characterVolume = charData?.voiceVolume;
        if (!current()) return;
        const lineVoice = this.readState.canSkip() ? undefined : this.voices.start(voice, signal, characterVolume, current, characterEntry?.[0]);
        if (!current()) return;
        this.lineVoice = lineVoice;

        const displayName = charData?.displayName || (speaker || 'Narrator');

        if (!this.flow.isRestoringPresentation && command.backlogVisibility !== 'hide') {
            const read = this.readState.getSnapshot();
            const reference = read?.authoredReference ?? read?.reference;
            const readState = reference && read ? { ...reference, wasRead: read.wasRead } : undefined;
            if (voice) this.history.push(displayName, resolvedText, readState, { assetUrl: voice.assetUrl, characterId: characterEntry?.[0],
                cue: voice.cue, volume: (voice.volume ?? 1) * (characterVolume ?? 1) });
            else if (readState) this.history.push(displayName, resolvedText, readState);
            else this.history.push(displayName, resolvedText);
        }

        this.renderer.setSpeaker(displayName, charData?.nameColor || '#7A6EF6');

        const portraitSide = command.portraitSide ?? 'left';
        await this.renderer.syncPortrait(charData?.portraitUrl, portraitSide, current);
        if (!current()) return;

        const parsedPresentation = command.presentation === undefined ? undefined : DialoguePresentationSchema.safeParse(command.presentation);
        const presentation = parsedPresentation?.success ? parsedPresentation.data : undefined;
        await this.applyExpression(presentation?.startPose ?? command.expressionRef, signal, context, Boolean(presentation));
        if (!current()) return;

        this.state.system.dialogue = {
            portraitSide: charData?.portraitUrl ? portraitSide : undefined,
            portraitUrl: charData?.portraitUrl,
            speaker: speaker || displayName,
            text: resolvedText,
        };
        this.announceDialogueLine(command, displayName, resolvedText, current);
        if (!current()) return;

        let talkingSpriteSnapshot: TalkingSpriteSnapshot | undefined;
        const talkAnimation = presentation?.talkAnimation ?? charData?.talkAnimation;
        if (characterEntry && talkAnimation) {
            const spriteState = this.state.system.sprites;
            const spriteId = this.findSpriteId(characterEntry[0]);
            if (spriteId) {
                const currentSprite = Object.hasOwn(spriteState, spriteId) ? spriteState[spriteId] : undefined;
                talkingSpriteSnapshot = currentSprite
                    ? {
                        animation: currentSprite.animation,
                        animationFrame: currentSprite.animationFrame,
                        assetUrl: currentSprite.assetUrl,
                        id: spriteId,
                        pose: currentSprite.pose,
                        talkAnimation,
                    }
                    : undefined;
                const animCommand: SpriteCommand = {
                    action: 'animate',
                    animation: talkAnimation,
                    id: spriteId,
                    type: 'sprite',
                };
                await runGeneratedCommand(this.flow, animCommand, context, 'dialogue-talk-animation', presentation ? signal : undefined);
                if (!current()) return;
            }
        }

        const blipUrl = voice ? undefined : charData?.blipUrl || this.config.defaultBlipUrl;
        const resolvedBlipUrl = blipUrl ? await this.assets.resolve(blipUrl) : undefined;
        let playableBlipUrl = resolvedBlipUrl;
        if (playableBlipUrl) {
            try {
                if (!this.audio.audioExists(playableBlipUrl)) {
                    await this.audio.preloadAudio(playableBlipUrl);
                }
            } catch {
                this.logger.warn(`Blip failed to load: ${blipUrl}`);
                playableBlipUrl = undefined;
            }
            if (!current()) return;
        }

        this.renderer.clearMessage();

        const cues = presentation?.cues;
        const skipCues = Boolean(cues?.length && (this.readState.canSkip() || this.flow.consumeSkip()));
        const playback = !skipCues && presentation
            ? startDialogueCues(cues ?? [], { context, current, events: this.events, flow: this.flow, signal })
            : undefined;
        const effectsFinished = playback?.finished.catch((error: unknown) => {
            if (current()) this.logger.warn(`Dialogue cue failed: ${String(error)}`);
        });
        try {
            try {
                await this.revealText(resolvedText, playableBlipUrl, command.instant || skipCues, signal, current, () => {
                    const skip = this.flow.consumeSkip() || this.readState.canSkip();
                    if (skip) playback?.skip();
                    return skip || playback?.isSkipping() === true;
                }, playback?.signal);
            } finally {
                if (talkingSpriteSnapshot && current()) await this.restoreTalkingSprite(talkingSpriteSnapshot, context, presentation ? signal : undefined);
            }
            if (effectsFinished) await effectsFinished;
            if (current() && presentation?.endPose) await this.applyExpression(presentation.endPose, signal, context, true);
        } finally {
            playback?.dispose();
        }

        if (!current()) return;
        this.readState.markRevealed();
        if (!current()) return;
        this.#settledEpoch = this.#epoch;
        if (context && this.flow.markPresentationSettled?.(context)) this.events.emit('flow:presentation_settled', context);
        if (this.readState.canSkip()) await waitForAbortableDelay(30, signal);
        if (current() && !this.readState.canSkip() && this.autoAdvanceDelay !== undefined) {
            const revision = this.autoAdvanceRevision;
            if (this.lineVoice) {
                void this.completeVoicedAutoAdvance(abortController, revision, this.lineVoice).catch((error: unknown) => {
                    this.logger.warn(`Dialogue auto-advance failed: ${String(error)}`);
                });
                return;
            }
            await waitForAbortableDelay(this.autoAdvanceDelay, signal);
            if (current()) {
                this.autoAdvanceReady = !signal.aborted && revision === this.autoAdvanceRevision
                    && this.autoAdvanceDelay !== undefined;
            }
        }
        if (current()) this.completedDialogue = true;
    };


    public getAutoAdvanceDelay(): number | undefined {
        return this.autoAdvanceDelay;
    }

    public getCaptionsEnabled(): boolean {
        return this.config.captions === true;
    }

    public getMarkupMode(): TextMarkupMode {
        return this.config.markupMode ?? 'zerith';
    }

    public getReadSnapshot(): DialogueReadSnapshot | undefined {
        return this.readState.getSnapshot();
    }

    public getReducedMotion(): boolean {
        return this.motion.enabled;
    }

    public getSelfVoicingEnabled(): boolean {
        return this.config.selfVoicing === true;
    }

    public getSkipMode(): DialogueSkipMode | undefined {
        return this.readState.getMode();
    }

    public getTypewriterSpeed(): number {
        return normalizeTypewriterSpeed(this.config.typewriterSpeed);
    }

    public onAdvance(): void {
        this.voices.advance();
        this.activeAbortController?.abort();
        this.autoAdvanceReady = false;
    }

    public pauseVoice(): () => void { return this.voices.pause(); }

    public reset = () => {
        this.#epoch++;
        this.activeAbortController?.abort();
        this.voices.reset();
        this.lineVoice = undefined;
        this.activeAbortController = undefined;
        this.autoAdvanceReady = false;
        this.completedDialogue = false;
        this.readState.reset();
        this.renderer.reset();
    };

    public async restoreSystem(system: SystemState, owns: () => boolean = () => true): Promise<void> {
        const epoch = this.#epoch;
        const dialogue = system.dialogue;
        if (!dialogue || !owns()) return;
        this.renderer.ensureUI();
        if (!owns() || this.#epoch !== epoch) return;
        const family = this.config.presentationResources?.font()?.renderFamily;
        if (!owns() || this.#epoch !== epoch) return;
        this.renderer.setFontFamily(family);
        const speaker = coerceSpeaker(dialogue.speaker);
        const character = this.findCharacter(speaker)?.[1];
        this.renderer.setSpeaker(character?.displayName || speaker || 'Narrator', character?.nameColor || '#7A6EF6');
        await this.renderer.syncPortrait(dialogue.portraitUrl, dialogue.portraitSide ?? 'left', owns);
        if (!owns() || this.#epoch !== epoch) return;
        const text = parseDisplayTextTags(dialogue.text, this.config.markupMode).filter((token): token is { type: 'text'; val: string } => token.type === 'text').map(token => token.val).join('');
        this.renderer.setMessageText(text);
    }

    public scrollMessage(direction: 'down' | 'up'): boolean {
        return this.renderer.scrollMessage(direction);
    }

    public setAutoAdvanceDelay(delay: number | undefined) {
        const changed = delay !== this.autoAdvanceDelay;
        if (changed) {
            this.autoAdvanceRevision++;
            this.autoAdvanceReady = false;
        }
        this.autoAdvanceDelay = delay;
        if (changed && delay !== undefined && this.completedDialogue && this.activeAbortController) {
            void this.advanceCompletedDialogue(this.activeAbortController, this.autoAdvanceRevision).catch((error: unknown) => {
                this.logger.warn(`Dialogue auto-advance failed: ${String(error)}`);
            });
        }
    }

    public setCaptionsEnabled(captions: boolean) {
        this.config.captions = captions;
    }

    public setChoiceBounds(bounds?: ChoiceBounds): void {
        this.renderer.setChoiceBounds(bounds);
    }


    public setReducedMotion(reducedMotion: boolean) {
        this.motion.set(reducedMotion);
    }

    public setSelfVoicingEnabled(selfVoicing: boolean) {
        this.config.selfVoicing = selfVoicing;
    }

    public setSkipMode(mode: DialogueSkipMode | undefined): void {
        const controller = this.activeAbortController, epoch = this.#epoch;
        const current = () => this.#epoch === epoch && this.activeAbortController === controller && this.readState.canSkip();
        this.readState.setMode(this.flow.currentInteraction === 'choice' ? undefined : mode);
        if (!current() || !controller) return;
        this.flow.requestSkip();
        if (!current()) return;
        this.voices.reset();
        if (!current()) return;
        if (this.readState.getSnapshot()?.revealed) {
            this.completedDialogue = true;
        }
        if (this.completedDialogue) {
            void this.flow.requestAutomaticContinuation?.(this).catch((error: unknown) => {
                this.logger.warn(`Dialogue skip failed: ${String(error)}`);
            });
        }
        else {this.events.emit('input:confirm');}
    }

    public setTextSize(size: number): void {
        if (!Number.isFinite(size)) return;
        this.renderer.setTextSize(Math.max(10, Math.min(96, size)));
    }

    public setTypewriterSpeed(speedMs: number) {
        this.config.typewriterSpeed = normalizeTypewriterSpeed(speedMs);
    }

    public stopVoice(): void {
        this.activeAbortController?.abort();
        this.voices.reset();
        this.lineVoice = undefined;
    }

    private async advanceCompletedDialogue(controller: AbortController, revision: number, epoch = this.#epoch): Promise<void> {
        const delay = this.autoAdvanceDelay;
        if (delay === undefined) return;
        await this.lineVoice?.finished;
        if (epoch !== this.#epoch || controller.signal.aborted || revision !== this.autoAdvanceRevision) return;
        await waitForAbortableDelay(delay, controller.signal);
        if (epoch !== this.#epoch || controller.signal.aborted || this.activeAbortController !== controller
            || this.autoAdvanceRevision !== revision || this.autoAdvanceDelay === undefined) return;
        this.autoAdvanceReady = true;
        await this.flow.requestAutomaticContinuation?.(this);
    }

    private announceDialogueLine(command: DialogueCommand, displayName: string, resolvedText: string, current: () => boolean): void {
        const announcement = createDialogueAnnouncement({
            captions: this.getCaptionsEnabled(),
            lineId: command.lineId,
            markupMode: this.config.markupMode,
            selfVoicing: this.getSelfVoicingEnabled(),
            speaker: displayName,
            text: resolvedText,
        });

        try {
            this.events.emit('presentation:dialogue', announcement, current);
            if (!current() || !shouldAnnounceDialogue(this.config)) return;
            void Promise.resolve(this.config.announceDialogue?.(announcement)).catch((error: unknown) => {
                this.logger.warn(`Dialogue accessibility announcement failed: ${String(error)}`);
            });
        } catch (error) {
            this.logger.warn(`Dialogue accessibility announcement failed: ${String(error)}`);
        }
    }

    private async applyExpression(reference: string | undefined, signal: AbortSignal, context?: ExecutionContext, timed = false): Promise<void> {
        if (!reference) return;
        const entry = Object.entries(this.config.characters ?? {})
            .toSorted(([left], [right]) => right.length - left.length)
            .find(([id]) => reference.toLowerCase().startsWith(`${id.toLowerCase()}.`));
        const pose = entry ? reference.slice(entry[0].length + 1) : undefined;
        if (!entry || !pose || !entry[1].poses?.[pose]) {
            this.logger.warn(`Dialogue expression '${reference}' does not match a character pose.`);
            return;
        }
        const spriteId = this.findSpriteId(entry[0]);
        if (!spriteId || signal.aborted) return;
        await runGeneratedCommand(this.flow, { action: 'pose', id: spriteId, pose, type: 'sprite' }, context, 'dialogue-expression', timed ? signal : undefined);
    }

    private async completeVoicedAutoAdvance(controller: AbortController, revision: number, voice: VoicePlayback, epoch = this.#epoch): Promise<void> {
        await voice.finished;
        if (epoch !== this.#epoch || controller.signal.aborted || this.activeAbortController !== controller) return;
        await waitForAbortableDelay(this.autoAdvanceDelay ?? 0, controller.signal);
        if (epoch !== this.#epoch || controller.signal.aborted || this.activeAbortController !== controller) return;
        this.completedDialogue = true;
        this.autoAdvanceReady = revision === this.autoAdvanceRevision && this.autoAdvanceDelay !== undefined;
        if (this.autoAdvanceReady) await this.flow.requestAutomaticContinuation?.(this);
    }

    private findCharacter(speaker: string): [string, CharacterDefinition] | undefined {
        const speakerKey = normalizeLower(speaker);
        if (!speakerKey) return;
        const characters = Object.entries(this.config.characters ?? {});
        return characters.find(([key]) => key === speaker)
            ?? characters.find(([key]) => normalizeLower(key) === speakerKey)
            ?? characters.find(([, character]) => normalizeLower(character.name) === speakerKey || normalizeLower(character.displayName) === speakerKey);
    }

    private findSpriteId(characterId: string): string | undefined {
        return Object.keys(this.state.system.sprites).find(id => normalizeLower(id) === normalizeLower(characterId));
    }

    private async restoreTalkingSprite(snapshot: TalkingSpriteSnapshot, context?: ExecutionContext, signal?: AbortSignal): Promise<void> {
        const sprites = this.state.system.sprites;
        const currentSprite = Object.hasOwn(sprites, snapshot.id) ? sprites[snapshot.id] : undefined;
        if (!currentSprite || currentSprite.animation !== snapshot.talkAnimation) return;

        if (snapshot.animation && snapshot.animationFrame !== undefined && (!context || this.flow.currentPresentationContext === context)) {
            const handler = this.flow.getHandler('sprite');
            if (handler instanceof SpriteHandler) {
                await handler.restoreAnimationFrame(snapshot.id, snapshot.animation, snapshot.animationFrame, () => !signal?.aborted);
                return;
            }
        }

        await runGeneratedCommand(this.flow, {
            ...(snapshot.animation
                ? { action: 'animate', animation: snapshot.animation }
                : { action: 'pose', assetUrl: snapshot.assetUrl, pose: snapshot.pose }),
            id: snapshot.id,
            type: 'sprite',
        }, context, 'dialogue-restore-animation', signal);
    }

    private async revealText(
        text: string, blipUrl: string | undefined, instant: boolean | undefined, signal: AbortSignal,
        current: () => boolean, consumeSkip: () => boolean, skipSignal?: AbortSignal,
    ): Promise<void> {
        const tokens = parseDisplayTextTags(text, this.config.markupMode);
        if (instant || this.readState.canSkip()) {
            this.renderer.setMessageText(tokens.filter(token => token.type === 'text').map(token => token.val).join(''));
            return;
        }
        await this.typewriter.run({
            blipUrl,
            consumeSkip,
            createPromptBlinker: () => current() ? this.renderer.createPromptBlinker(this.motion) : { destroy: () => {} },
            getMessageText: () => current() ? this.renderer.getMessageText() : '',
            initialSpeed: this.config.typewriterSpeed!,
            motionPreference: this.motion,
            playVoice: url => current() ? this.audio.playVoice(url) : Promise.resolve(),
            setMessageText: value => { if (current()) this.renderer.setMessageText(value); },
            signal,
            skipSignal,
            tokens,
            waitForPromptInput: abortSignal => this.readState.canSkip()
                ? Promise.resolve() : this.waitForPromptInput(this.events, abortSignal),
        });
    }

    private async waitForPromptInput(events: IEventBus, signal: AbortSignal): Promise<void> {
        await waitForEventsOrAbort(events, ['input:confirm', 'input:next'], signal);
    }

}

const retireRenderer = Reflect.get(DialogueRenderer.prototype, 'retire');
const retireVoices = Reflect.get(DialogueVoiceController.prototype, 'retire');
const retireTypewriter = Reflect.get(TypewriterController.prototype, 'retire');


function coerceSpeaker(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizeLower(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const normalized = value.trim().toLowerCase();
    return normalized.length > 0 ? normalized : undefined;
}

function normalizeTypewriterSpeed(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return DEFAULT_TYPEWRITER_SPEED_MS;
    }
    return Math.round(Math.max(0, Math.min(MAX_TYPEWRITER_SPEED_MS, value)));
}

export { createDialogueAnnouncement, shouldAnnounceDialogue, toDialogueAnnouncementText } from './dialogue/DialogueAnnouncement';
