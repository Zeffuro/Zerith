import type { AssetResolver } from '../../Engine';
import type { CharacterDefinition, Script } from '../../types';
import type { IBaseManager } from './IBaseManager';

export interface IAssetManager extends IBaseManager {
    extractAssetUrls(script: Script): { audio: Set<string>; textures: Set<string> };
    load<T = unknown>(url: string): Promise<T>;
    loadTexture?<T = unknown>(url: string): Promise<T>;
    preloadCharacterAssets(characters: Record<string, CharacterDefinition>): Promise<void>;
    preloadSceneAssets(script: Script, options?: { strict?: boolean; validatePath?: (path: string) => void }): Promise<void>;
    resolve(url: string): Promise<string>;
    setImageResolver?(resolver: (url: string) => string, scope?: () => string): void;
    setResolver(resolver: AssetResolver): void;
}

