import type { Engine, GameManifest } from '@zeffuro/zerith-core';

import { normalizePathForComparison } from '../utils/pathComparison';

export type PreviewReadScope = Readonly<{ current: () => boolean; options: ReadOptions }>;
export type PreviewReadStatus = Readonly<{ enabled: boolean; key?: string }>;
type ReadOptions = Readonly<{ authoredReadStorageKey?: string; authoredReadTracking: boolean; untrackedReadScenes: readonly string[] }>;
const syntheticScenes = Object.freeze(['preview']);
const disabled: ReadOptions = Object.freeze({ authoredReadTracking: false, untrackedReadScenes: syntheticScenes });
const bindings = new WeakMap<Engine, { current: () => boolean; status: PreviewReadStatus }>();

export function bindPreviewReadScope(engine: Engine, scope: PreviewReadScope): () => void {
    const manager = Object.getOwnPropertyDescriptor(engine, 'readProgress');
    let retired = false;
    const managerCurrent = () => {
        const current = Object.getOwnPropertyDescriptor(engine, 'readProgress');
        return !!manager && Object.hasOwn(manager, 'value') && manager.value !== null && typeof manager.value === 'object' && !!current && Object.hasOwn(current, 'value')
            && current.value === manager.value && current.writable === manager.writable && current.enumerable === manager.enumerable && current.configurable === manager.configurable;
    };
    const current = () => {
        if (retired) return false;
        // A nested proof can retire this binding before its caller resumes.
        try { if (!managerCurrent() || !scope.current() || !managerCurrent()) retired = true; } catch { retired = true; }
        return !retired;
    };
    const status = Object.freeze({ enabled: scope.options.authoredReadTracking, ...(scope.options.authoredReadStorageKey ? { key: scope.options.authoredReadStorageKey } : {}) });
    const binding = { current, status };
    bindings.set(engine, binding);
    return () => { if (bindings.get(engine) === binding) bindings.delete(engine); };
}

export async function createPreviewReadScope(projectPath: string | undefined, manifest: GameManifest, owns: () => boolean): Promise<PreviewReadScope | undefined> {
    const live = () => { try { return owns(); } catch { return false; } };
    if (!live()) return;
    let current = live;
    try {
        const slashed = typeof projectPath === 'string' ? projectPath.replaceAll('\\', '/') : '';
        const root = normalizePathForComparison(slashed, false);
        if (!root || /^\/{2,}$/u.test(slashed) || root.length > 32_768 || root === '.' || root.split('/').includes('..') || [...root].some(character => character.codePointAt(0)! < 32) || /^[a-z]:(?!\/)/iu.test(root)) return Object.freeze({ current, options: disabled });
        const id = data(manifest, 'id'), title = data(manifest, 'title');
        if ((id !== undefined && typeof id !== 'string') || (title !== undefined && typeof title !== 'string')) return Object.freeze({ current, options: disabled });
        const identity = (typeof id === 'string' ? id.trim() : '') || (typeof title === 'string' ? title.trim() : '') || 'Game';
        current = () => { try { return live() && data(manifest, 'id') === id && data(manifest, 'title') === title; } catch { return false; } };
        if (identity.length > 8192 || !root.isWellFormed() || !identity.isWellFormed() || !globalThis.crypto?.subtle) return current() ? Object.freeze({ current, options: disabled }) : undefined;
        const bytes = new TextEncoder().encode(`${root.length}:${root}${identity.length}:${identity}`);
        const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
        if (!current()) return;
        if (digest.byteLength !== 32) return Object.freeze({ current, options: disabled });
        const key = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        return Object.freeze({ current, options: Object.freeze({ authoredReadStorageKey: `zerith:editor:authored-v2:sha256:${key}`, authoredReadTracking: true, untrackedReadScenes: syntheticScenes }) });
    } catch { return current() ? Object.freeze({ current, options: disabled }) : undefined; }
}

export function getPreviewReadStatus(engine: Engine): PreviewReadStatus | undefined {
    const binding = bindings.get(engine);
    return binding?.current() ? binding.status : undefined;
}

function data(value: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new Error('Read scope requires manifest data fields.');
    return descriptor?.value;
}
