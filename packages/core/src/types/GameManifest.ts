import type { VoiceConvention } from '../source/voiceConvention';
import type { CharacterDefinition } from './Character';
import type { BaseCommand } from './Commands';
import type { ItemManifestEntry } from './Item';
import type { LocalizationConfig } from './Localization';
import type { ReadAnalyticsConfig } from './ReadAnalytics';

export type BackgroundAssetMove = ({ commandIndex: 0; version: 1 } | { commandIndex: number; version: 2 }) & {
    from: string;
    scene: string;
    sha256: string;
    to: string;
};

export interface GameManifest {
    $schema?: string;
    author?: string;
    backgroundAssetMove?: BackgroundAssetMove;
    characters?: Record<string, CharacterDefinition> | string;
    description?: string;
    id?: string;
    items?: Record<string, ItemManifestEntry> | string;
    license?: string;
    localization?: LocalizationConfig;
    macros?: Record<string, BaseCommand[]> | string;
    readAnalytics?: ReadAnalyticsConfig;
    scenes?: Record<string, BaseCommand[] | SceneFile | string>;
    schemaVersion?: 1 | 2;
    startScene?: string;
    title?: string;
    variables?: Record<string, unknown>;
    version?: string;
    voiceMatching?: VoiceConvention;
}

export interface SceneFile {
    $schema?: string;
    commands: BaseCommand[];
    graph?: Record<string, unknown>;
    id?: string;
    localeNamespace?: string;
    schemaVersion?: 1 | 2;
}
