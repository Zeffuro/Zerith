import { dialogueCueAssets } from '@zeffuro/zerith-core/utils/ContentCompiler';

import type { ScriptPath } from '../utils/scriptPathUtilities';

import { detectDescriptorType } from '../utils/assetDescriptorUtilities';
import { isRecord } from '../utils/typeGuards';
import { localeResourceReferences } from './referenceScanner/localeResources';

export const assetRefactorPathKey = (path: ScriptPath) => JSON.stringify(path);

type AssetPathOwner = {
    kind: 'characters' | 'items' | 'macros' | 'scene';
    root: ScriptPath;
};

const stockAssetCommands = new Set(['background', 'bgm', 'scene_change', 'sfx', 'sprite']);

export function collectOwnedAssetPaths(path: string, document: unknown, owners: readonly AssetPathOwner[]): Set<string> {
    const supported = new Set<string>();
    const add = (leaf: ScriptPath) => { supported.add(assetRefactorPathKey(leaf)); };

    if (path === 'game.json') {
        for (const resource of localeResourceReferences(document)) add(resource.path);
    }
    if (path === 'engine.config.json') {
        for (const role of ['back', 'menu', 'settings']) add(['player', 'buttonArt', role]);
    }
    if (path.startsWith('assets/') && path.endsWith('.sheet.json') && detectDescriptorType(document) !== 'unknown') add(['source']);

    for (const { kind, root } of owners) {
        const data = own(document, root);
        if (kind === 'scene') {
            if (Array.isArray(data)) collectCommands(data, root, add);
            else if (isRecord(data) && Array.isArray(data.commands)) collectCommands(data.commands, [...root, 'commands'], add);
            else throw new Error(`Saved scene is not a command array or scene object. ${path}`);
            continue;
        }
        if (!isRecord(data)) throw new Error(`Saved ${kind} must be an object. ${path}`);
        for (const [name, entry] of Object.entries(data)) {
            if (kind === 'macros') {
                if (Array.isArray(entry)) collectCommands(entry, [...root, name], add);
            } else if (isRecord(entry)) {
                if (kind === 'items') add([...root, name, 'imageUrl']);
                if (kind === 'characters') {
                    add([...root, name, 'portraitUrl']);
                    add([...root, name, 'blipUrl']);
                    add([...root, name, 'spritesheet', 'atlasUrl']);
                    if (isRecord(entry.poses)) for (const pose of Object.keys(entry.poses)) add([...root, name, 'poses', pose]);
                }
            }
        }
    }
    return supported;
}

export function createAssetPathOwners(manifest: Record<string, unknown>): Map<string, AssetPathOwner[]> {
    const owners = new Map<string, AssetPathOwner[]>();
    const register = (source: unknown, kind: AssetPathOwner['kind'], root: ScriptPath) => {
        const path = typeof source === 'string' ? toSavedSourcePath(source) : 'game.json';
        const list = owners.get(path) ?? [];
        list.push({ kind, root: typeof source === 'string' ? [] : root });
        owners.set(path, list);
    };

    for (const kind of ['characters', 'items', 'macros'] as const) {
        const value = manifest[kind];
        if (typeof value === 'string' || isRecord(value)) register(value, kind, [kind]);
    }
    if (isRecord(manifest.scenes)) {
        for (const [name, source] of Object.entries(manifest.scenes)) register(source, 'scene', ['scenes', name]);
    }
    return owners;
}

export function toSavedSourcePath(path: string): string {
    const relative = path.replaceAll('\\', '/').replace(/^\//u, '');
    if (!relative || relative.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
        throw new Error(`Cannot verify project source path ${path}.`);
    }
    return relative;
}

function collectCommands(commands: unknown[], root: ScriptPath, add: (leaf: ScriptPath) => void): void {
    if (root.length > 256) throw new Error('A saved scene is nested too deeply to inspect safely.');
    for (const [index, command] of commands.entries()) {
        if (!isRecord(command)) continue;
        const path = [...root, index];
        const type = command.type;
        if (typeof type === 'string' && stockAssetCommands.has(type)) add([...path, 'assetUrl']);
        if (type === 'dialogue') {
            add([...path, 'portraitUrl']);
            add([...path, 'voice']);
            add([...path, 'voice', 'assetUrl']);
            for (const { index } of dialogueCueAssets(command.presentation)) add([...path, 'presentation', 'cues', index, 'effect', 'assetUrl']);
        }
        if (type === 'choice' && Array.isArray(command.options)) {
            for (const [optionIndex, option] of command.options.entries()) {
                if (isRecord(option) && Array.isArray(option.commands)) collectCommands(option.commands, [...path, 'options', optionIndex, 'commands'], add);
            }
        }
        for (const field of commandBranches(type)) {
            const child = command[field];
            if (Array.isArray(child)) collectCommands(child, [...path, field], add);
        }
    }
}

function commandBranches(type: unknown): readonly string[] {
    if (type === 'block') return ['commands'];
    if (type === 'if') return ['onTrue', 'onFalse'];
    if (type === 'while' || type === 'for') return ['body'];
    return [];
}

function own(value: unknown, path: ScriptPath): unknown {
    for (const key of path) {
        value = value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
    }
    return value;
}
