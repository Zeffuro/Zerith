import type { Script } from '@zeffuro/zerith-core';

import type { ProjectState } from '../store/project/types';
import type { WorkbenchTab } from '../store/workbench/types';
import type { ReadAnalyticsUnit } from './readProgressAnalytics';

import { canonicalPathForComparison } from '../utils/pathComparison';

export type ReadAnalyticsProject = Pick<ProjectState, 'activeFile' | 'macros' | 'manifest' | 'projectGeneration' | 'projectPath' | 'sceneDocuments' | 'scenePaths' | 'scenes' | 'treeRevision'>;
export type ReadAnalyticsSources = { current: () => boolean; issues: string[]; status: 'invalid' | 'pending' | 'ready' | 'unavailable'; units: ReadAnalyticsUnit[] };

export function captureReadAnalyticsSources(project: ReadAnalyticsProject, tabs: readonly WorkbenchTab[], schemaRevision: number): ReadAnalyticsSources {
    const active = new Set<object>(), guards: (() => boolean)[] = [], shaped = new WeakSet<object>();
    let commands = 0, fields = 0;
    const shape = (value: unknown): void => {
        if (!value || typeof value !== 'object') throw new TypeError('Read source data is unavailable.');
        if (shaped.has(value)) return;
        shaped.add(value);
        const prototype = Object.getPrototypeOf(value) as null | object;
        const keys = Reflect.ownKeys(value);
        if ((fields += keys.length) > 1_000_000) throw new Error('Read source ownership exceeds its field limit.');
        const entries = keys.map(key => [key, Object.getOwnPropertyDescriptor(value, key)!] as const);
        guards.push(() => { const current = Reflect.ownKeys(value); return Object.getPrototypeOf(value) === prototype && current.length === keys.length && current.every((key, index) => key === keys[index]) && entries.every(([key, before]) => sameDescriptor(Object.getOwnPropertyDescriptor(value, key), before)); });
    };
    const visit = (script: unknown, depth: number): void => {
        if (!Array.isArray(script) || active.has(script) || depth > 64) throw new TypeError('Known source command collection is unavailable.');
        active.add(script); shape(script);
        for (let index = 0; index < script.length; index++) {
            if (++commands > 200_000) throw new Error('Read source ownership exceeds its command limit.');
            const command = ownReadData(script, String(index)); shape(command); const type = ownReadData(command, 'type');
            if (typeof type !== 'string') throw new TypeError('Known source command type is unavailable.');
            if (type === 'dialogue') ownReadData(command, 'lineId');
            const childKeys: string[] = [];
            switch (type) { case 'block': { childKeys.push('commands'); break; } case 'if': { childKeys.push('onTrue', 'onFalse'); break; } case 'for': case 'while': { childKeys.push('body'); } }
            for (const key of childKeys) { const value = ownReadData(command, key); if (value !== undefined) visit(value, depth + 1); }
            if (type === 'choice') {
                const options = ownReadData(command, 'options');
                if (!Array.isArray(options)) throw new TypeError('Choice options are unavailable.');
                shape(options);
                for (let index = 0; index < options.length; index++) {
                    if (++commands > 200_000) throw new Error('Read source ownership exceeds its command limit.');
                    const option = ownReadData(options, String(index)); shape(option);
                    const value = ownReadData(option, 'commands'); if (value !== undefined) visit(value, depth + 1);
                }
            }
        }
        active.delete(script);
    };
    const issues: string[] = [], units: ReadAnalyticsUnit[] = [];
    let status: ReadAnalyticsSources['status'] = 'ready';
    const unavailable = (value: Exclude<ReadAnalyticsSources['status'], 'ready'>, issue: string) => {
        if (status === 'ready' || value === 'pending') status = value;
        issues.push(issue);
    };
    try {
        shape(project.sceneDocuments); shape(project.scenePaths); shape(project.scenes); shape(project.macros); shape(tabs);
        if (project.manifest) shape(project.manifest);
        const jsonPaths = new Set<string>();
        for (const name of Object.keys(project.scenePaths)) {
            const path = ownReadData(project.scenePaths, name);
            if (typeof path === 'string' && !/\.zerith$/iu.test(path)) jsonPaths.add(canonicalPathForComparison(path));
        }
        if (project.projectPath) {
            const file = (path: string) => /^(?:[a-z]+:)?\/\//iu.test(path) || path.startsWith('data:') ? path : `${project.projectPath!.replaceAll(/\/+$/gu, '')}/${path.replace(/^\//u, '')}`;
            jsonPaths.add(canonicalPathForComparison(file('game.json')));
            const macros = ownReadData(project.manifest, 'macros');
            if (typeof macros === 'string') jsonPaths.add(canonicalPathForComparison(file(macros)));
        }
        const tabSources = new Map<string, unknown[]>();
        for (let index = 0; index < tabs.length; index++) {
            const tab = ownReadData(tabs, String(index)); shape(tab); const path = ownReadData(tab, 'path');
            if (typeof path !== 'string') throw new TypeError('Read source tab path is unavailable.');
            const key = canonicalPathForComparison(path), text = ownReadData(tab, 'textContent'), texts = tabSources.get(key) ?? [];
            texts.push(text); tabSources.set(key, texts);
            const kind = ownReadData(tab, 'kind'), saved = ownReadData(tab, 'savedTextContent');
            const jsonSource = jsonPaths.has(key) || (/\.json$/iu.test(path) && typeof kind === 'string' && ['macros', 'manifest', 'script'].includes(kind));
            if (jsonSource) {
                const draft = ownReadData(tab, 'jsonEditorDraft');
                if (draft !== undefined) {
                    shape(draft);
                    const basis = ownReadData(draft, 'basis'), session = ownReadData(draft, 'session'), text = ownReadData(draft, 'text');
                    if ((basis !== 'file' && basis !== 'projection') || !session || typeof session !== 'object' || typeof text !== 'string') throw new TypeError('Raw JSON source draft is unavailable.');
                }
                const missingProjection = text === undefined && (kind === 'macros' || kind === 'script');
                if (draft !== undefined || ownReadData(tab, 'dirty') === true || (typeof saved === 'string' && text !== saved && !missingProjection)) unavailable('unavailable', `Raw JSON source draft is not validated by this reader: ${path}`);
            }
        }
        const paths = new Set<string>();
        for (const key of Object.keys(project.scenePaths)) { const path = ownReadData(project.scenePaths, key); if (typeof path === 'string' && /\.zerith$/iu.test(path)) paths.add(path); }
        if (project.activeFile && /\.zerith$/iu.test(project.activeFile)) paths.add(project.activeFile);
        for (const key of Object.keys(project.sceneDocuments)) {
            const record = ownReadData(project.sceneDocuments, key); shape(record); const result = ownReadData(record, 'result');
            if (result) { shape(result); const scene = ownReadData(result, 'scene'); if (scene) { shape(scene); const script = ownReadData(scene, 'commands'); if (script !== undefined) visit(script, 0); } }
        }
        for (const path of paths) {
            const key = canonicalPathForComparison(path), record = ownReadData(project.sceneDocuments, key);
            if (!record) { unavailable('unavailable', `Source is not loaded: ${path}`); continue; }
            const state = ownReadData(record, 'status');
            const texts = tabSources.get(key) ?? [];
            if (state === 'pending' || texts.some(text => text !== ownReadData(record, 'text'))) { unavailable('pending', `Source compilation is pending: ${path}`); continue; }
            if (state !== 'settled' || ownReadData(record, 'schemaRevision') !== schemaRevision) { unavailable('unavailable', `Source validation is unavailable: ${path}`); continue; }
            if (ownReadData(ownReadData(record, 'result'), 'success') !== true) unavailable('invalid', `Source is invalid: ${path}`);
        }
        for (const kind of ['scene', 'macro'] as const) {
            const scripts = kind === 'scene' ? project.scenes : project.macros;
            const names = new Set([...Object.keys(scripts), ...(kind === 'scene' ? Object.keys(project.scenePaths) : [])]);
            for (const name of names) {
                if (units.length >= 10_000) throw new Error('Read analytics exceeds its source unit limit.');
                if (!name || name.length > 4096) throw new TypeError('Read source unit name is unavailable.');
                let script = ownReadData(scripts, name);
                const path = kind === 'scene' ? ownReadData(project.scenePaths, name) : undefined;
                if (typeof path === 'string' && /\.zerith$/iu.test(path)) {
                    const record = ownReadData(project.sceneDocuments, canonicalPathForComparison(path)), result = ownReadData(record, 'result');
                    if (ownReadData(record, 'status') === 'settled' && ownReadData(result, 'success') === true) script = ownReadData(ownReadData(result, 'scene'), 'commands');
                }
                visit(script, 0);
                units.push({ commands: script as Script, kind, name });
            }
        }
    } catch (error) { unavailable('unavailable', error instanceof Error ? error.message : 'Read source data is unavailable.'); }
    return { current: () => { try { return guards.every(check => check()); } catch { return false; } }, issues, status, units };
}

export function captureReadFields(owner: object, keys: readonly string[]): (current: object) => boolean {
    const fields = keys.map(key => [key, Object.getOwnPropertyDescriptor(owner, key)] as const);
    if (fields.some(([, descriptor]) => descriptor && !Object.hasOwn(descriptor, 'value'))) throw new TypeError('Read analytics ownership requires data fields.');
    return current => fields.every(([key, before]) => { const after = Object.getOwnPropertyDescriptor(current, key); return before ? sameDescriptor(after, before) : !after; });
}

export function captureReadMethod(owner: object, key: string): { call: (current: () => boolean) => unknown; current: () => boolean } | undefined {
    const chain: { descriptor?: PropertyDescriptor; owner: object; prototype: null | object }[] = [];
    let target: null | object = owner;
    for (let depth = 0; target && depth < 16; depth++) {
        const prototype = Object.getPrototypeOf(target) as null | object;
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        chain.push({ descriptor, owner: target, prototype });
        if (descriptor) {
            if (!Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function') return;
            const method = descriptor.value as (...arguments_: unknown[]) => unknown;
            return { call: current => Reflect.apply(method, owner, [current]), current: () => chain.every(entry => Object.getPrototypeOf(entry.owner) === entry.prototype && (entry.descriptor
                ? sameDescriptor(Object.getOwnPropertyDescriptor(entry.owner, key), entry.descriptor) : !Object.getOwnPropertyDescriptor(entry.owner, key))) };
        }
        target = prototype;
    }
}

export function ownReadData(value: unknown, key: string): unknown {
    if (!value || typeof value !== 'object') return;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new TypeError('Read analytics cannot invoke source or progress accessors.');
    return descriptor?.value;
}
function sameDescriptor(after: PropertyDescriptor | undefined, before: PropertyDescriptor): boolean {
    return !!after && after.value === before.value && after.get === before.get && after.set === before.set && after.writable === before.writable && after.enumerable === before.enumerable && after.configurable === before.configurable;
}
