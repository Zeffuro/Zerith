import { Assets } from 'pixi.js';

import type { AssetResolver } from '../Engine';
import type { BackgroundCommand } from '../handlers/BackgroundHandler';
import type { BgmCommand } from '../handlers/BgmHandler';
import type { BlockCommand } from '../handlers/BlockHandler';
import type { ChoiceCommand } from '../handlers/ChoiceHandler';
import type { ForCommand } from '../handlers/ForHandler';
import type { IfCommand } from '../handlers/IfHandler';
import type { SfxCommand } from '../handlers/SfxHandler';
import type { SpriteCommand } from '../handlers/SpriteHandler';
import type { WhileCommand } from '../handlers/WhileHandler';
import type { IAudioManager } from '../interfaces/managers';
import type { BaseCommand, CharacterDefinition, Script, SpritesheetConfig } from '../types';
import type { SpritesheetManager } from './SpritesheetManager';

import { captureResourceFields, nativeResourceMethods, registerAssetResourceBindings } from '../runtime/assetResourceBindings';
import { parseAudiosheetDescriptor } from '../schemas';
import { Logger } from '../utils/Logger';

export class AssetManager {
    #resolverRevision = 0;
    private readonly audio: IAudioManager;
    private destroyed = false;
    private readonly loadedUrls: Set<string> = new Set();
    private readonly logger = new Logger('[AssetManager]');
    private resolver: AssetResolver;
    private readonly spritesheets: SpritesheetManager;

    constructor(audio: IAudioManager, spritesheets: SpritesheetManager, resolver: AssetResolver = (url) => url) {
        this.audio = audio;
        this.spritesheets = spritesheets;
        this.resolver = resolver;
        if (new.target === AssetManager) registerAssetResourceBindings(this, () => {
            const revision = this.#resolverRevision;
            const fields = captureResourceFields(this, ['resolver', 'imageResolver', 'imageScope']);
            return () => assetMethods(this) && fields() && revision === this.#resolverRevision;
        });
    }

    public static extractAssetUrls(script: Script, includeAudioCues = false): { audio: Set<string>; textures: Set<string>; } {
        const textures = new Set<string>();
        const audio = new Set<string>();

        const walk = (cmds: BaseCommand[]) => {
            for (const cmd of cmds) {
                if (cmd.type === 'background') {
                    const bgCmd = cmd as BackgroundCommand;
                    if (bgCmd.assetUrl) textures.add(bgCmd.assetUrl);
                }
                if (cmd.type === 'sfx') {
                    const sfxCmd = cmd as SfxCommand;
                    if (sfxCmd.assetUrl && (includeAudioCues || !isCueReference(sfxCmd.assetUrl))) audio.add(sfxCmd.assetUrl);
                }
                if (cmd.type === 'bgm') {
                    const bgmCmd = cmd as BgmCommand;
                    if (bgmCmd.assetUrl && (includeAudioCues || !isCueReference(bgmCmd.assetUrl))) audio.add(bgmCmd.assetUrl);
                }
                if (cmd.type === 'sprite') {
                    const spriteCmd = cmd as SpriteCommand;
                    if (spriteCmd.assetUrl) textures.add(spriteCmd.assetUrl);
                }

                if (cmd.type === 'block') {
                    const blockCmd = cmd as BlockCommand;
                    if (Array.isArray(blockCmd.commands)) {
                        walk(blockCmd.commands);
                    }
                }
                if (cmd.type === 'choice') {
                    const choiceCmd = cmd as ChoiceCommand;
                    for (const option of choiceCmd.options) {
                        if (Array.isArray(option.commands)) walk(option.commands);
                    }
                }
                if (cmd.type === 'if') {
                    const ifCmd = cmd as IfCommand;
                    if (Array.isArray(ifCmd.onTrue)) walk(ifCmd.onTrue);
                    if (Array.isArray(ifCmd.onFalse)) walk(ifCmd.onFalse);
                }
                if (cmd.type === 'while') {
                    const whileCmd = cmd as WhileCommand;
                    if (Array.isArray(whileCmd.body)) walk(whileCmd.body);
                }
                if (cmd.type === 'for') {
                    const forCmd = cmd as ForCommand;
                    if (Array.isArray(forCmd.body)) {
                        walk(forCmd.body);
                    }
                }
            }
        };

        walk(script);
        return { audio, textures };
    }

    public destroy() {
        // Assets is shared across engines; this manager cannot evict another engine's textures.
        this.destroyed = true;
        this.loadedUrls.clear();
    }

    public extractAssetUrls(script: Script, includeAudioCues = false): { audio: Set<string>; textures: Set<string>; } {
        return AssetManager.extractAssetUrls(script, includeAudioCues);
    }

    public async load<T = unknown>(url: string): Promise<T> {
        return await Assets.load<T>(await this.resolve(url));
    }

    public async loadTexture<T = unknown>(url: string): Promise<T> {
        if (this.destroyed) throw new Error('The texture owner has been destroyed.');
        const bindings = captureResourceFields(this, ['resolver', 'imageResolver', 'imageScope']);
        const revision = this.#resolverRevision;
        if (!bindings()) throw new Error('The texture locale or owner changed while loading.');
        const scope = this.imageScope();
        if (!bindings() || revision !== this.#resolverRevision) throw new Error('The texture locale or owner changed while loading.');
        const mapped = this.imageResolver(url);
        if (!bindings() || revision !== this.#resolverRevision) throw new Error('The texture locale or owner changed while loading.');
        const result = await this.load<T>(mapped);
        if (!bindings() || revision !== this.#resolverRevision || scope !== this.imageScope() || !bindings() || revision !== this.#resolverRevision) throw new Error('The texture locale or owner changed while loading.');
        return result;
    }

    public async preloadCharacterAssets(characters: Record<string, CharacterDefinition>): Promise<void> {
        if (Object.keys(characters).length === 0) return;

        const tasks: Promise<void>[] = [];

        for (const char of Object.values(characters)) {
            if (!char || typeof char !== 'object') continue;

            if (char.portraitUrl) {
                tasks.push(this.preloadTexture(char.portraitUrl));
            }

            if (char.blipUrl) {
                tasks.push(this.preloadAudio(char.blipUrl));
            }

            if (char.spritesheet) {
                tasks.push(this.preloadSpritesheet(char.spritesheet));
            }
        }

        await Promise.all(tasks);
    }

    public async preloadSceneAssets(script: Script, options?: { strict?: boolean; validatePath?: (path: string) => void }): Promise<void> {
        const strict = options?.strict ?? false;
        const validatePath = options?.validatePath;
        const { audio, textures } = this.extractAssetUrls(script, strict);

        const texturePromises = [...textures].map((url) => this.preloadTexture(url, strict, validatePath));
        const audioPromises = [...audio].map((url) => strict && isCueReference(url) ? this.preloadAudioCue(url, validatePath) : this.preloadAudio(url, strict, validatePath));

        await Promise.all([...texturePromises, ...audioPromises]);
        this.logger.info(`Preloaded ${textures.size} textures, ${audio.size} audio files.`);
    }

    public async resolve(url: string): Promise<string> {
        return this.resolver(url);
    }

    public setImageResolver(resolver: (url: string) => string, scope: () => string = () => 'source'): void { this.#resolverRevision++; this.imageResolver = resolver; this.imageScope = scope; }

    public setResolver(resolver: AssetResolver) {
        this.#resolverRevision++; this.resolver = resolver;
    }

    private imageResolver = (url: string) => url;
    private imageScope = () => 'source';

    private async preloadAudio(url: string, strict = false, validatePath?: (path: string) => void): Promise<void> {
        validatePath?.(url);
        const resolvedUrl = await this.resolve(url);
        const key = `audio:${resolvedUrl}`;
        if (this.loadedUrls.has(key) || this.audio.audioExists(resolvedUrl)) {
            this.loadedUrls.add(key);
            return;
        }

        try {
            await this.audio.preloadAudio(resolvedUrl);
            this.loadedUrls.add(key);
        } catch (error) {
            if (strict) throw error;
            this.logger.warn(`Failed to preload audio: ${url}`, error);
        }
    }

    private async preloadAudioCue(url: string, validatePath?: (path: string) => void): Promise<void> {
        const separator = url.lastIndexOf(':');
        if (separator <= 0 || separator === url.length - 1) throw new Error(`Invalid audio cue '${url}'.`);
        const sheetUrl = url.slice(0, separator);
        const cueName = url.slice(separator + 1);
        validatePath?.(sheetUrl);
        const descriptor = parseAudiosheetDescriptor(await this.load<unknown>(sheetUrl));
        if (!descriptor.success) throw new Error(`Invalid audiosheet '${sheetUrl}': ${descriptor.error}`);
        if (!Object.hasOwn(descriptor.data.cues, cueName)) throw new Error(`Audio cue '${cueName}' is missing from '${sheetUrl}'.`);
        const source = descriptor.data.source;
        const directory = sheetUrl.slice(0, Math.max(0, sheetUrl.lastIndexOf('/') + 1));
        const sourceUrl = source.startsWith('/') || /^[a-z][a-z+.-]*:\/\//i.test(source) ? source : `${directory}${source}`;
        await (validatePath ? this.preloadAudio(sourceUrl, true, validatePath) : this.audio.loadAudiosheet(sheetUrl, { ...descriptor.data, source: await this.resolve(sourceUrl) }));
    }

    private async preloadSpritesheet(config: SpritesheetConfig): Promise<void> {
        const resolvedAtlasUrl = await this.resolve(config.atlasUrl);
        const key = `sheet:${resolvedAtlasUrl}`;
        if (this.loadedUrls.has(key)) return;

        try {
            await this.spritesheets.load(config);
            this.loadedUrls.add(key);
        } catch (error) {
            this.logger.warn(`Failed to preload spritesheet: ${config.atlasUrl}`, error);
        }
    }

    private async preloadTexture(url: string, strict = false, validatePath?: (path: string) => void): Promise<void> {
        validatePath?.(url);
        const bindings = captureResourceFields(this, ['resolver', 'imageResolver', 'imageScope']);
        const revision = this.#resolverRevision, scope = this.imageScope();
        const mapped = this.imageResolver(url);
        const current = () => bindings() && revision === this.#resolverRevision && scope === this.imageScope() && bindings() && revision === this.#resolverRevision;
        validatePath?.(mapped);
        if (validatePath && !current()) throw new Error('The texture locale or owner changed while loading.');
        const resolvedUrl = await this.resolve(mapped);
        if (!current()) throw new Error('The texture locale or owner changed while loading.');
        const key = `texture:${resolvedUrl}`;
        if (this.loadedUrls.has(key)) return;

        try {
            const texture = await Assets.load<unknown>(resolvedUrl);
            if (!current()) throw new Error('The texture locale or owner changed while loading.');
            if (strict && !texture) throw new Error(`Texture '${url}' could not be loaded.`);
            this.loadedUrls.add(key);
        } catch (error) {
            if (strict) throw error;
            this.logger.warn(`Failed to preload texture: ${url}`, error);
        }
    }
}

function isCueReference(assetUrl: string): boolean {
    return assetUrl.includes(':') && !/^[a-z][a-z+.-]*:\/\//i.test(assetUrl);
}

const assetMethods = nativeResourceMethods(AssetManager.prototype);
