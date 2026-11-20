import type { AccessibilityConfig } from '../EngineConfig';
import type { TextConfig } from '../EngineConfig';
import type {
    IAnimationManager,
    IAssetManager,
    IAudioManager,
    IDisplayManager,
    IEventBus,
    IEvidenceManager,
    IFlowManager,
    IHistoryManager,
    ISceneManager,
    ISpritesheetManager,
    IStateManager,
} from '../interfaces/managers';
import type { IReadProgressManager } from '../managers/ReadProgressManager';
import type { PresentationResources, PresentationTextResolver } from '../runtime/presentationLocalization';
import type { CharacterDefinition, DialogueAnnouncement, GameManifest } from '../types';
import type { Logger } from '../utils/Logger';
import type { Theme } from '../utils/Theme';

import {
    BackgroundHandler,
    BgmHandler,
    BlockHandler,
    CallHandler,
    CameraHandler,
    ChoiceHandler,
    DialogueHandler,
    FlashHandler,
    ForHandler,
    GotoHandler,
    IfHandler,
    ItemHandler,
    JumpHandler,
    LabelHandler,
    SceneChangeHandler,
    ScreenTextHandler,
    SetHandler,
    SfxHandler,
    ShakeHandler,
    SpriteHandler,
    TransitionHandler,
    WaitHandler,
    WeatherHandler,
    WhileHandler,
} from '../handlers';
import { registerBuiltinCheckpointHandlers } from '../runtime/builtinCheckpointSupport';
import { PresentationAccessibility } from '../runtime/presentationAccessibility';
import { resolveTemplateText } from '../utils/TextParser';

export interface RegisterHandlersOptions {
    accessibility?: AccessibilityConfig;
    animations: IAnimationManager;
    assets: IAssetManager;
    audio: IAudioManager;
    authoredReadTracking?: boolean;
    characters: Record<string, CharacterDefinition>;
    defaultBlipUrl?: string;
    display: IDisplayManager;
    events: IEventBus;
    evidence: IEvidenceManager;
    flow: IFlowManager;
    history: IHistoryManager;
    localization?: PresentationTextResolver;
    logger: Logger;
    manifestData: GameManifest;
    presentationAccessibility?: PresentationAccessibility;
    presentationResources?: PresentationResources;
    readProgress?: IReadProgressManager;
    sceneManager: ISceneManager;
    spritesheets: ISpritesheetManager;
    state: IStateManager;
    text?: TextConfig;
    theme: Theme;
    untrackedReadScenes?: readonly string[];
}

export interface RegisterHandlersResult {
    dialogueHandler: DialogueHandler;
}

export function registerHandlers(options: RegisterHandlersOptions): RegisterHandlersResult {
    const {
        accessibility,
        animations,
        assets,
        audio,
        authoredReadTracking,
        characters,
        defaultBlipUrl,
        display,
        events,
        evidence,
        flow,
        history,
        localization,
        logger,
        manifestData,
        presentationAccessibility = new PresentationAccessibility(accessibility),
        presentationResources,
        readProgress,
        sceneManager,
        spritesheets,
        state,
        text,
        theme,
        untrackedReadScenes,
    } = options;

    const dialogueHandler = new DialogueHandler(
        assets,
        animations,
        audio,
        display,
        events,
        flow,
        history,
        logger,
        state,
        {
            announceDialogue: accessibility?.announceDialogue,
            authoredReadTracking,
            backgroundAlpha: theme.boxAlpha,
            backgroundColor: theme.boxColor,
            borderColor: theme.borderColor,
            borderWidth: theme.borderWidth,
            captions: accessibility?.captions,
            characters,
            defaultBlipUrl,
            isDialogueActive: () => flow.currentInteraction === 'dialogue',
            localizeText: localization,
            markupMode: text?.markupMode,
            messageStyle: {
                fontFamily: theme.fontFamily,
                fontSize: theme.fontSize,
            },
            motionPreference: presentationAccessibility.motion,
            nameStyle: {
                fontFamily: theme.fontFamily,
                fontSize: Math.max(theme.fontSize + 4, theme.fontSize * 1.2),
                fontWeight: 'bold',
            },
            presentationAccessibility,
            presentationResources,
            readNamespace: () => sceneManager.currentSceneName,
            readProgress,
            reducedMotion: accessibility?.reducedMotion,
            selfVoicing: accessibility?.selfVoicing,
            typewriterSpeed: Math.round(30 * (accessibility?.typewriterSpeedMultiplier ?? 1)),
            untrackedReadScenes,
        },
    );
    const reportAnnouncementError = (error: unknown) => logger.warn(`Presentation accessibility announcement failed: ${String(error)}`);
    const announcePresentation = (value: string, kind?: DialogueAnnouncement['kind']) => {
        const captions = dialogueHandler.getCaptionsEnabled();
        const selfVoicing = dialogueHandler.getSelfVoicingEnabled();
        const announce = accessibility?.announceDialogue;
        if (!(captions || selfVoicing) || !announce) return;
        try {
            void Promise.resolve(announce({ captions, ...(kind ? { kind } : {}), selfVoicing, speaker: '', text: value })).catch(reportAnnouncementError);
        } catch (error) { reportAnnouncementError(error); }
    };
    events.on('presentation:description', (value, current) => {
        if (current()) announcePresentation(value, 'visual-description');
    });
    events.on('choice:shown', () => dialogueHandler.setSkipMode(undefined));
    events.on('flow:paused', () => dialogueHandler.setSkipMode(undefined));

    const handlers = [
        new BackgroundHandler(assets, display, state, events),
        new TransitionHandler(animations, display, state, events, presentationAccessibility.motion),
        new JumpHandler(sceneManager),
        new SceneChangeHandler(flow),
        new BlockHandler(flow),
        new CallHandler(logger, sceneManager, flow),
        new BgmHandler(assets, audio, logger, state, events),
        new SfxHandler(assets, audio, logger),
        new SetHandler(state),
        new IfHandler(flow, evidence, state),
        new WhileHandler(flow, logger, evidence, state),
        new ForHandler(flow),
        new ShakeHandler(animations, display, presentationAccessibility.motion),
        new CameraHandler(animations, display, presentationAccessibility.motion),
        new ScreenTextHandler(display, {
            accessibility: presentationAccessibility,
            announce: announcePresentation,
            font: () => presentationResources?.font()?.renderFamily,
            interpolate: value => resolveTemplateText(value, state),
            theme,
        }),
        new WaitHandler(),
        new LabelHandler(),
        new GotoHandler(logger, sceneManager),
        new SpriteHandler(assets, display, events, logger, spritesheets, state, () => manifestData, presentationAccessibility.motion),
        new FlashHandler(animations, display, presentationAccessibility.motion),
        new WeatherHandler(display, state, events, presentationAccessibility.motion),
        new ItemHandler(evidence),
        dialogueHandler,
        new ChoiceHandler(display, events, flow, {
            ...theme,
            selectedBackgroundColor: theme.hoverColor,
            selectedBorderColor: theme.accentColor,
            textStyle: { fontFamily: theme.fontFamily, fontSize: theme.fontSize + 4 },
        }, { accessibility: presentationAccessibility, interpolate: value => resolveTemplateText(value, state), localizeText: localization,
            onBounds: bounds => dialogueHandler.setChoiceBounds(bounds), resources: presentationResources }),
    ];
    registerBuiltinCheckpointHandlers(handlers);
    flow.registerHandlers(handlers);

    return { dialogueHandler };
}
