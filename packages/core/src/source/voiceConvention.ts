import type { AuthoredAddress } from '../types/ExecutionContext';

import { commandChildKeys } from './commandStructure';

export type VoiceConvention = Readonly<{ directory: string; extension: string }>;
export type VoiceConventionEntry = Location & Outcome;
export type VoiceConventionIndex =
    | Readonly<{
        entries: readonly VoiceConventionEntry[];
        lookup: (address: unknown, lineId: unknown) => Outcome;
        status: 'ready';
    }>
    | Readonly<{ reason: 'invalid-config' | 'invalid-inventory' | 'invalid-source' | 'work-limit'; status: 'unavailable' }>
    | Readonly<{ status: 'disabled' }>;

export type VoiceSourceUnit = Readonly<{
    commands: readonly unknown[];
    kind: 'macro' | 'scene';
    name: string;
    namespace?: string;
}>;
type Candidate = { candidate: string; location: Location; validDialogue: boolean };
type Location = AuthoredAddress & Readonly<{ lineId?: string }>;
type NoMatch = Readonly<{ status: 'absent' }>;
type Outcome = NoMatch
    | Readonly<{ assetUrl: string; status: 'matched' }>
    | Readonly<{ candidate: string; status: 'collision' | 'missing' }>
    | Readonly<{ reason: 'invalid-dialogue' | 'invalid-path'; status: 'invalid' }>;

type Planned = { entry: VoiceConventionEntry } | Candidate;
type Spelling = { collision: boolean; value: string; };
type VoiceSourceCatalog = {
    macroNamespaces?: Readonly<Record<string, string | undefined>>;
    macros?: Readonly<Record<string, readonly unknown[] | undefined>>;
    sceneNamespaces?: Readonly<Record<string, string | undefined>>;
    scenes?: Readonly<Record<string, readonly unknown[] | undefined>>;
};
const absent: NoMatch = Object.freeze({ status: 'absent' });
const workLimit = new RangeError('Voice convention exceeds its work limit.');
const maxWork = 100_000;
const maxUnits = 10_000;
const maxDialogues = 20_000;
const maxDepth = 64;
const maxPathParts = 256;
const maxAssetBytes = 240;
const maxSegmentBytes = 255;
const maxNameLength = 4096;
const maxIdLength = 512;
const utf8 = new TextEncoder();
const segmentPattern = /^[\p{L}\p{M}\p{N}_. -]+$/u;
const invisibleCharacter = /\p{Default_Ignorable_Code_Point}/u;
const deviceName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/iu;
const extensionPattern = /^[A-Za-z][A-Za-z0-9]{0,9}$/u;

export function buildVoiceConventionIndex(config: unknown, units: unknown, inventory: unknown): VoiceConventionIndex {
    if (config === undefined) return Object.freeze({ status: 'disabled' });
    const convention = readVoiceConvention(config);
    if (!convention) return unavailable('invalid-config');

    let planned: Planned[];
    try {
        planned = planLocations(units, convention);
    } catch (error) {
        return unavailable(error === workLimit ? 'work-limit' : 'invalid-source');
    }

    const fileClaims = new Map<string, number>();
    const claimedFolders = new Map<string, Spelling>();
    for (const plan of planned) {
        if ('entry' in plan) continue;
        const key = portableKey(plan.candidate);
        fileClaims.set(key, (fileClaims.get(key) ?? 0) + 1);
        for (const folder of parentFolders(plan.candidate)) observeSpelling(claimedFolders, portableKey(folder), folder);
    }
    let files: Map<string, Spelling>, inventoryFolders: Map<string, Spelling>, mixedClaims: Set<string>;
    try {
        ({ files, folders: inventoryFolders, mixedClaims } = inspectInventory(inventory, fileClaims, claimedFolders));
    } catch (error) {
        return unavailable(error === workLimit ? 'work-limit' : 'invalid-inventory');
    }

    const entries = Object.freeze(planned.map((plan): VoiceConventionEntry => {
        if ('entry' in plan) return plan.entry;
        const { candidate, location, validDialogue } = plan;
        const key = portableKey(candidate);
        const file = files.get(key);
        const folderCollision = parentFolders(candidate).some(folder => {
            const folded = portableKey(folder);
            return claimedFolders.get(folded)?.collision || inventoryFolders.get(folded)?.collision || mixedClaims.has(folded);
        });
        if (fileClaims.get(key)! > 1 || file?.collision || folderCollision || mixedClaims.has(key)) return Object.freeze({ ...location, candidate, status: 'collision' });
        if (!validDialogue) return Object.freeze({ ...location, reason: 'invalid-dialogue', status: 'invalid' });
        return file?.value === candidate
            ? Object.freeze({ ...location, assetUrl: candidate, status: 'matched' })
            : Object.freeze({ ...location, candidate, status: 'missing' });
    }));
    const byUnit = { macro: new Map<string, Map<string, VoiceConventionEntry>>(), scene: new Map<string, Map<string, VoiceConventionEntry>>() };
    for (const entry of entries) {
        const names = byUnit[entry.unit.kind];
        let paths = names.get(entry.unit.name);
        if (!paths) {
            paths = new Map();
            names.set(entry.unit.name, paths);
        }
        paths.set(JSON.stringify(entry.path), entry);
    }
    const lookup = (address: unknown, lineId: unknown): Outcome => {
        if (lineId !== undefined && typeof lineId !== 'string') return absent;
        try {
            const key = readAddressKey(address);
            const entry = key && byUnit[key.kind].get(key.name)?.get(key.path);
            return entry && entry.lineId === lineId ? entry : absent;
        } catch {
            return absent;
        }
    };
    return Object.freeze({ entries, lookup, status: 'ready' });
}

export function readVoiceConvention(value: unknown): undefined | VoiceConvention {
    try {
        if (!record(value) || Reflect.ownKeys(value).length !== 2) return;
        const directory = own(value, 'directory'), extension = own(value, 'extension');
        if (!portablePath(directory) || directory.split('/').some(part => privateDirectory(part)) || typeof extension !== 'string' || !extensionPattern.test(extension)
            || !Object.prototype.propertyIsEnumerable.call(value, 'directory')
            || !Object.prototype.propertyIsEnumerable.call(value, 'extension')) return;
        return { directory, extension };
    } catch {
        return;
    }
}

export function voiceConventionSourceUnits(input: VoiceSourceCatalog): VoiceSourceUnit[] {
    const units: VoiceSourceUnit[] = [];
    for (const kind of ['scene', 'macro'] as const) {
        const scripts = kind === 'scene' ? input.scenes : input.macros;
        const namespaces = kind === 'scene' ? input.sceneNamespaces : input.macroNamespaces;
        for (const name of Object.keys(scripts ?? {})) {
            const commands = own(scripts, name) as readonly unknown[] | undefined;
            if (commands === undefined) continue;
            const override = own(namespaces, name);
            const namespace = typeof override === 'string' ? override.trim() : '';
            units.push({ commands, kind, name, ...(namespace ? { namespace } : {}) });
        }
    }
    return units;
}

function arrayLength(value: unknown, limit: number): number {
    if (!Array.isArray(value)) throw new TypeError('Expected an array.');
    const length = own(value, 'length');
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) throw new TypeError('Invalid array length.');
    if (length > limit) throw workLimit;
    return length;
}

function boundedName(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= maxNameLength;
}

function compare(left: string, right: string): number {
    return left < right ? -1 : (left > right ? 1 : 0);
}

function inspectInventory(value: unknown, fileClaims: ReadonlyMap<string, number>, folderClaims: ReadonlyMap<string, Spelling>) {
    const files = new Map<string, Spelling>(), folders = new Map<string, Spelling>();
    const mixedClaims = new Set<string>();
    const claimedFiles = [...fileClaims.keys()];
    const namespaces = new Set(claimedFiles.map(path => path.slice(0, path.lastIndexOf('/'))));
    let lastRelevantSlash = 0;

    for (const path of claimedFiles) {
        lastRelevantSlash = Math.max(lastRelevantSlash, path.length);
    }
    const count = arrayLength(value, maxWork);
    let characters = 0;
    for (let index = 0; index < count; index++) {
        const entry = own(value, index);
        if (typeof entry !== 'string' || entry.length === 0) throw new TypeError('Expected a file path.');
        if ((characters += entry.length) > 8_000_000) throw workLimit;
        const key = portableKey(entry);
        let relevant = fileClaims.has(key) || folderClaims.has(key);
        if (fileClaims.has(key)) observeSpelling(files, key, entry);
        if (folderClaims.has(key)) mixedClaims.add(key);
        const observations: [string, string][] = [];
        let spellingSlash = entry.indexOf('/');
        for (let end = key.indexOf('/'); end >= 0 && end <= lastRelevantSlash && spellingSlash >= 0; end = key.indexOf('/', end + 1)) {
            const prefix = key.slice(0, end);
            if (namespaces.has(prefix)) relevant = true;
            if (fileClaims.has(prefix)) { mixedClaims.add(prefix); relevant = true; }
            if (folderClaims.has(prefix)) observations.push([prefix, entry.slice(0, spellingSlash)]);
            spellingSlash = entry.indexOf('/', spellingSlash + 1);
        }
        if (relevant) for (const [prefix, spelling] of observations) observeSpelling(folders, prefix, spelling);
    }
    return { files, folders, mixedClaims };
}

function observeSpelling(map: Map<string, Spelling>, key: string, value: string): void {
    const previous = map.get(key);
    if (previous) previous.collision ||= previous.value !== value;
    else map.set(key, { collision: false, value });
}

function own(value: unknown, key: number | string): unknown {
    if (!value || typeof value !== 'object') return;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new TypeError('Expected an own data property.');
    return descriptor?.value;
}

function parentFolders(path: string): string[] {
    const folders: string[] = [];
    for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) folders.push(path.slice(0, end));
    return folders;
}

function planLocations(units: unknown, convention: VoiceConvention): Planned[] {
    const sourceUnits: VoiceSourceUnit[] = [];
    const unitKeys = new Set<string>();
    let nameLength = 0;
    const length = arrayLength(units, maxUnits);
    for (let index = 0; index < length; index++) {
        const unit = own(units, index);
        const kind = own(unit, 'kind'), name = own(unit, 'name'), namespace = own(unit, 'namespace');
        if (!record(unit) || (kind !== 'scene' && kind !== 'macro') || !boundedName(name)) throw new TypeError('Invalid authored unit.');
        const key = JSON.stringify([kind, name]);
        if (unitKeys.has(key)) throw new TypeError('Duplicate authored unit.');
        unitKeys.add(key);
        if ((nameLength += name.length) > 1_000_000) throw workLimit;
        const commands = own(unit, 'commands');
        if (!Array.isArray(commands)) throw new TypeError('Expected authored commands.');
        const effectiveNamespace = namespace === undefined ? `${kind}.${name}` : namespace;
        sourceUnits.push({ commands, kind, name, namespace: portableSegment(effectiveNamespace) ? effectiveNamespace : '' });
    }
    sourceUnits.sort((left, right) => compare(left.kind, right.kind) || compare(left.name, right.name));
    const planned: Planned[] = [];
    let idCharacters = 0, pathParts = 0, work = 0;
    const active = new Set<unknown>();
    const visit = (collection: unknown, prefix: readonly (number | string)[], depth: number, dialogue: (command: object, path: (number | string)[]) => void): void => {
        if (depth > maxDepth || prefix.length >= maxPathParts) throw workLimit;
        const count = arrayLength(collection, maxWork - work);
        if (active.has(collection)) throw new TypeError('Cyclic authored commands.');
        active.add(collection);
        work += count;
        for (let index = 0; index < count; index++) {
            const command = own(collection, index), type = own(command, 'type');
            if (!record(command) || typeof type !== 'string' || type.length === 0 || type.length > maxNameLength) throw new TypeError('Invalid authored command.');
            const path = [...prefix, index];
            if (type === 'dialogue') dialogue(command, path);
            for (const key of commandChildKeys(type)) {
                const children = own(command, key);
                if (children !== undefined) visit(children, [...path, key], depth + 1, dialogue);
            }
            if (type !== 'choice') continue;
            const options = own(command, 'options');
            if (options === undefined) continue;
            const choices = arrayLength(options, maxWork - work);
            work += choices;
            for (let option = 0; option < choices; option++) {
                const choice = own(options, option);
                if (!record(choice)) throw new TypeError('Invalid authored choice option.');
                const children = own(choice, 'commands');
                if (children !== undefined) visit(children, [...path, 'options', option, 'commands'], depth + 1, dialogue);
            }
        }
        active.delete(collection);
    };
    for (const { commands, kind, name, namespace } of sourceUnits) {
        const unit = Object.freeze({ kind, name });
        const dialogue = (command: object, path: (number | string)[]): void => {
            if (planned.length >= maxDialogues || (pathParts += path.length) > 1_000_000) throw workLimit;
            const raw = own(command, 'lineId');
            const lineId = typeof raw === 'string' ? raw : undefined;
            if ((idCharacters += lineId?.length ?? 0) > 8_000_000) throw workLimit;
            const location: Location = Object.freeze({ path: Object.freeze(path), unit, ...(lineId === undefined ? {} : { lineId }) });
            const validDialogue = typeof own(command, 'text') === 'string';
            if (raw === undefined && validDialogue) {
                planned.push({ entry: Object.freeze({ ...location, ...absent }) });
                return;
            }
            const effectiveLineId = lineId?.trim();
            const file = effectiveLineId && effectiveLineId.length <= maxIdLength && portableSegment(effectiveLineId) ? `${effectiveLineId}.${convention.extension}` : undefined;
            const candidate = namespace && file ? `${convention.directory}/${namespace}/${file}` : undefined;
            if (!portablePath(candidate) || (namespace !== undefined && privateDirectory(namespace))) {
                const reason = (raw !== undefined && typeof raw !== 'string') || !validDialogue ? 'invalid-dialogue' : 'invalid-path';
                planned.push({ entry: Object.freeze({ ...location, reason, status: 'invalid' }) });
                return;
            }
            planned.push({ candidate, location, validDialogue });
        };
        visit(commands, [], 0, dialogue);
    }
    return planned;
}

function portableKey(value: string): string {
    return value.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC');
}

function portablePath(value: unknown): value is string {
    return typeof value === 'string' && value.length <= maxAssetBytes
        && utf8.encode(value).length <= maxAssetBytes
        && value.split('/').every(portableSegment);
}

function portableSegment(value: unknown): value is string {
    return typeof value === 'string'
        && value.length > 0 && value.length <= maxSegmentBytes
        && !value.startsWith(' ') && !value.endsWith(' ') && !value.endsWith('.')
        && segmentPattern.test(value) && !invisibleCharacter.test(value)
        && !deviceName.test(value.split('.', 1)[0].trimEnd())
        && utf8.encode(value).length <= maxSegmentBytes;
}

function privateDirectory(value: string): boolean {
    return /^(?:\.dev_docs|\.git|node_modules)$/iu.test(value);
}

function readAddressKey(address: unknown): { kind: AuthoredAddress['unit']['kind']; name: string; path: string } | undefined {
    const path = own(address, 'path'), unit = own(address, 'unit');
    const kind = own(unit, 'kind'), name = own(unit, 'name');
    if (!record(address) || !record(unit) || (kind !== 'scene' && kind !== 'macro') || !boundedName(name)) return;
    const length = arrayLength(path, maxPathParts);
    if (length === 0) return;
    const parts: (number | string)[] = [];
    for (let index = 0; index < length; index++) {
        const part = own(path, index);
        if (typeof part === 'number') {
            if (!Number.isSafeInteger(part) || part < 0 || Object.is(part, -0)) return;
        } else if (typeof part !== 'string' || part.length > 8) return;
        parts.push(part);
    }
    return { kind, name, path: JSON.stringify(parts) };
}

function record(value: unknown): value is object {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function unavailable(reason: Extract<VoiceConventionIndex, { status: 'unavailable' }>['reason']): VoiceConventionIndex {
    return Object.freeze({ reason, status: 'unavailable' });
}
