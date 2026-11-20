import type { ExecutionContext, GameManifest } from '@zeffuro/zerith-core';

import { canonicalPathForComparison } from '../utils/pathComparison';

export type NarrativeBackingProject = { manifest: GameManifest | undefined; projectPath: string | undefined; scenePaths: Record<string, string | undefined> };
export type NarrativeSourceBinding = Readonly<{
    current: () => boolean;
    descriptor: NarrativeSourceDescriptor;
    dispose: () => void;
}>;
export type NarrativeSourceDescriptor = Readonly<{
    container: 'external-macro' | 'external-scene' | 'inline-macro' | 'inline-scene';
    file: string;
    format: 'json' | 'zerith';
    prefix: readonly string[];
    unit: Readonly<NarrativeUnit>;
}>;
export type NarrativeUnit = { kind: 'macro' | 'scene'; name: string };

export function describeNarrativeBacking(execution: ExecutionContext, project: NarrativeBackingProject, previewFile?: string): NarrativeSourceDescriptor | undefined {
    const origin = execution.provenance.origin;
    if (origin.kind !== 'authored' || !project.projectPath || !project.manifest) return;
    const unit = Object.freeze({ ...origin.address.unit });
    const scene = unit.kind === 'scene';
    const scenes = own(project.manifest, 'scenes');
    const macros = own(project.manifest, 'macros');
    const value = scene ? own(scenes, unit.name) : macros;
    let file: string;
    let container: NarrativeSourceDescriptor['container'];
    let prefix: string[] = [];
    if (scene && unit.name === 'preview' && previewFile) {
        file = previewFile;
        container = 'external-scene';
    } else if (typeof value === 'string') {
        file = projectFile(project.projectPath, value);
        container = scene ? 'external-scene' : 'external-macro';
        if (scene) {
            const loaded = own(project.scenePaths, unit.name);
            if (typeof loaded !== 'string' || canonicalPathForComparison(loaded) !== canonicalPathForComparison(file)) return;
            file = loaded;
        } else prefix = [unit.name];
    } else {
        if (scene ? value === undefined : own(macros, unit.name) === undefined) return;
        file = projectFile(project.projectPath, 'game.json');
        container = scene ? 'inline-scene' : 'inline-macro';
        prefix = [scene ? 'scenes' : 'macros', unit.name];
    }
    const format = /\.zerith$/iu.test(file) ? 'zerith' : 'json';
    if (format === 'zerith' && container !== 'external-scene') return;
    return Object.freeze({ container, file, format, prefix: Object.freeze(prefix), unit });
}

export function sameNarrativeBacking(left: NarrativeSourceDescriptor | undefined, right: NarrativeSourceDescriptor): boolean {
    return !!left && left.file === right.file && left.container === right.container && left.format === right.format
        && left.unit.kind === right.unit.kind && left.unit.name === right.unit.name && left.prefix.length === right.prefix.length && left.prefix.every((segment, index) => segment === right.prefix[index]);
}

function own(record: unknown, key: string): unknown {
    return record && typeof record === 'object' ? Object.getOwnPropertyDescriptor(record, key)?.value : undefined;
}

function projectFile(project: string, path: string): string {
    if (/^(?:[a-z]+:)?\/\//iu.test(path) || path.startsWith('data:')) return path;
    return `${project.replaceAll(/\/+$/gu, '')}/${path.replace(/^\//u, '')}`;
}
