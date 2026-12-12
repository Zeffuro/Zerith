import type { BaseCommand, Script } from '../types';
import type { ProvenanceUnit } from './provenancePacket';

import { sourceFingerprint } from '../managers/flowContinuation';
import { SchemaRegistry, StockCommandSchema } from '../schemas';
import { snapshotBoundedJsonData } from '../utils/boundedJsonData';
import { validateCommandBudgets } from './commandBudgets';
import { registerExecutionEntryCatalog, retireExecutionEntryCatalog } from './executionEntryHold';
import { unitKey } from './provenancePacket';

export type OwnedResource = { readonly bytes: number; readonly token: OwnedVersion };
export type OwnedVersion = Readonly<object>;
type ScopeRecord = { extra: OwnedVersion[]; owner: OwnedContentCatalog; scene: OwnedVersion; templates: OwnedVersion };
type UnitRecord = { bytes: number; owner: OwnedContentCatalog; script: Script; unit: ProvenanceUnit };
const units = new WeakMap<OwnedVersion, UnitRecord>();
const scopes = new WeakMap<OwnedVersion, ScopeRecord>();
const templateGroups = new WeakMap<OwnedVersion, { bytes: number; resources: OwnedVersion[] }>();
const catalogLimits = { bytes: 64 * 1024 * 1024, depth: 68, nodes: 1_000_000, omitUndefined: true };
const unitLimits = { bytes: 4 * 1024 * 1024, nodes: 200_000, omitUndefined: true };
const stockSchemas = Object.entries(SchemaRegistry.schemas);

export class OwnedContentCatalog {
    get epoch(): number { return this.#epoch; }
    #active = true;
    #epoch = 0;
    #scenes = new Map<string, OwnedVersion>();
    #templates = new Map<string, OwnedVersion>();

    #templateVersion: OwnedVersion = Object.freeze({});

    constructor(scenes: Record<string, Script>, templates: Record<string, Script> = {}) {
        const copy = snapshotBoundedJsonData({ scenes, templates }, catalogLimits).data as unknown as { scenes: Record<string, Script>; templates: Record<string, Script> };
        const revision = SchemaRegistry.revision;
        for (const [kind, records] of [['scene', copy.scenes], ['macro', copy.templates]] as const) {
            for (const [name, script] of Object.entries(records)) {
                const version = this.#admit({ kind, name }, script);
                (kind === 'scene' ? this.#scenes : this.#templates).set(name, version);
            }
        }
        if (revision !== SchemaRegistry.revision) throw new Error('Schemas changed during owned catalog admission.');
        this.#rebuildTemplates();
        if (new.target === OwnedContentCatalog) registerExecutionEntryCatalog(this, () => {
            const epoch = this.#epoch;
            return () => this.#active && epoch === this.#epoch && Object.getPrototypeOf(this) === OwnedContentCatalog.prototype;
        });
    }

    captureRestoreSources(scene?: string): { current: () => boolean; read: (unit: ProvenanceUnit) => Script | undefined; root?: Script; templates: [string, Script][] } {
        this.#assertActive();
        const root = scene === undefined ? undefined : this.#scenes.get(scene);
        if (scene !== undefined && !root) throw new Error('Owned restore scene is unavailable.');
        const epoch = this.#epoch;
        const bindingsCurrent = () => Reflect.ownKeys(this).length === 0 && Object.getPrototypeOf(this) === OwnedContentCatalog.prototype;
        if (!bindingsCurrent()) throw new Error('Owned restore catalog implementation changed.');
        return { current: () => this.#active && epoch === this.#epoch && bindingsCurrent(),
            read: unit => { const token = (unit.kind === 'scene' ? this.#scenes : this.#templates).get(unit.name); return token ? units.get(token)!.script : undefined; },
            ...(root ? { root: units.get(root)!.script } : {}), templates: [...this.#templates].map(([name, token]) => [name, units.get(token)!.script]) };
    }

    captureScope(scene: string, dependencies: readonly OwnedVersion[]): OwnedVersion {
        this.#assertActive();
        const root = this.#scenes.get(scene);
        if (!root) throw new Error('Owned scene is unavailable.');
        const extra = new Set<OwnedVersion>();
        for (const version of dependencies) {
            const record = units.get(version);
            if (!record || record.owner !== this || this.version(record.unit) !== version) throw new Error('Owned dependency is foreign or was replaced.');
            if (record.unit.kind === 'scene' && version !== root) extra.add(version);
        }
        const token = Object.freeze({});
        scopes.set(token, { extra: [...extra], owner: this, scene: root, templates: this.#templateVersion });
        return token;
    }

    close(): void { retireExecutionEntryCatalog(this); this.#active = false; this.#epoch++; }

    entries(kind: 'macro' | 'scene'): [string, Script][] {
        this.#assertActive();
        return [...(kind === 'scene' ? this.#scenes : this.#templates)].map(([name, version]) => [name, units.get(version)!.script]);
    }

    fingerprint(scene: string): string {
        this.#assertActive();
        const version = this.#scenes.get(scene);
        if (!version) throw new Error('Owned scene is unavailable.');
        return sourceFingerprint(units.get(version)!.script, [...this.#templates].map(([name, token]) => [name, units.get(token)!.script]));
    }

    isCurrent(scope: OwnedVersion): boolean {
        const record = scopes.get(scope);
        return this.#active && record?.owner === this && record.templates === this.#templateVersion
            && [record.scene, ...record.extra].every(version => { const unit = units.get(version)!; return (unit.unit.kind === 'scene' ? this.#scenes : this.#templates).get(unit.unit.name) === version; });
    }

    ownsCurrent(version: OwnedVersion): boolean {
        const record = units.get(version);
        return this.#active && record?.owner === this && this.version(record.unit) === version;
    }

    read(unit: ProvenanceUnit): Script | undefined {
        const version = this.version(unit);
        return version ? units.get(version)!.script : undefined;
    }

    readVersion(version: OwnedVersion): Script {
        const record = units.get(version);
        if (record?.owner !== this) throw new Error('Owned unit version is foreign.');
        return record.script;
    }

    replace(unit: ProvenanceUnit, input: Script, owns?: () => boolean): boolean {
        this.#assertActive();
        const epoch = this.#epoch, revision = SchemaRegistry.revision;
        const current = () => epoch === this.#epoch && this.#active && revision === SchemaRegistry.revision && (!owns || owns())
            && epoch === this.#epoch && this.#active && revision === SchemaRegistry.revision;
        const admit = () => {
            if (current()) return true;
            if (!owns) throw new Error('Owned content changed during admission.');
            return false;
        };
        if (!admit()) return false;
        retireExecutionEntryCatalog(this);
        const kind = unit.kind, name = unit.name;
        const version = this.#admit({ kind, name }, input);
        if (!admit()) return false;
        const scenes = new Map(this.#scenes);
        const templates = new Map(this.#templates);
        (kind === 'scene' ? scenes : templates).set(name, version);
        snapshotBoundedJsonData({ scenes: Object.fromEntries([...scenes].map(([name, value]) => [name, units.get(value)!.script])),
            templates: Object.fromEntries([...templates].map(([name, value]) => [name, units.get(value)!.script])) }, catalogLimits);
        if (!admit()) return false;
        retireExecutionEntryCatalog(this);
        this.#scenes = scenes; this.#templates = templates;
        this.#epoch++;
        if (kind === 'macro') this.#rebuildTemplates();
        return true;
    }

    resources(scope: OwnedVersion): readonly OwnedResource[] {
        const record = scopes.get(scope);
        if (record?.owner !== this) throw new Error('Owned content scope is foreign.');
        return [{ bytes: units.get(record.scene)!.bytes, token: record.scene },
            { bytes: templateGroups.get(record.templates)!.bytes, token: record.templates },
            ...record.extra.map(token => ({ bytes: units.get(token)!.bytes, token }))];
    }

    unit(version: OwnedVersion): ProvenanceUnit {
        const record = units.get(version);
        if (record?.owner !== this) throw new Error('Owned unit version is foreign.');
        return { ...record.unit };
    }

    version(unit: ProvenanceUnit): OwnedVersion | undefined {
        this.#assertActive();
        return (unit.kind === 'scene' ? this.#scenes : this.#templates).get(unit.name);
    }

    versionKey(version: OwnedVersion): string {
        const record = units.get(version);
        if (record?.owner !== this) throw new Error('Owned unit version is foreign.');
        return unitKey(record.unit);
    }

    #admit(unit: ProvenanceUnit, input: Script): OwnedVersion {
        if (!['macro', 'scene'].includes(unit.kind) || typeof unit.name !== 'string' || unit.name.length > 4096) throw new Error('Invalid owned unit.');
        const script = snapshotOwnedCommands(input);
        const token = Object.freeze({});
        units.set(token, { bytes: snapshotBoundedJsonData(script, unitLimits).logicalBytes, owner: this, script, unit: { ...unit } });
        return token;
    }

    #assertActive(): void { if (!this.#active) throw new Error('Owned content catalog is closed.'); }

    #rebuildTemplates(): void {
        this.#templateVersion = Object.freeze({});
        let bytes = 2, count = 0;
        for (const [name, token] of this.#templates) {
            bytes += units.get(token)!.bytes + snapshotBoundedJsonData(name, { bytes: 32_768, nodes: 1 }).logicalBytes + 3 + (count++ > 0 ? 1 : 0);
        }
        templateGroups.set(this.#templateVersion, { bytes, resources: [...this.#templates.values()] });
    }
}

export function admitSavedCatalog(
    scenes: Record<string, Script>,
    macros: Record<string, Script>,
): Readonly<Record<string, readonly BaseCommand[]>> {
    if (SchemaRegistry.getTypes().length !== stockSchemas.length
        || stockSchemas.some(([type, schema]) => SchemaRegistry.get(type) !== schema)) {
        throw new Error('Stock Player command schemas are unavailable.');
    }
    const catalog = new OwnedContentCatalog(scenes, macros);
    try {
        return Object.freeze(Object.fromEntries(catalog.entries('scene')));
    } finally {
        catalog.close();
    }
}

export function admitStockInspectionCatalog(scenes: Record<string, Script>, templates: Record<string, Script>): Record<string, Script> {
    const copy = snapshotBoundedJsonData({ scenes, templates }, catalogLimits).data as unknown as { scenes: Record<string, Script>; templates: Record<string, Script> };
    for (const [name, script] of [...Object.entries(copy.scenes), ...Object.entries(copy.templates)]) {
        if (name.length > 4096) throw new Error('Invalid owned unit.');
        const measured = snapshotBoundedJsonData(script, unitLimits);
        if (!validateCommandBudgets(script, { spent: measured.nodes })) throw new Error('Owned command admission exceeds control limits.');
        validateCommandShapes(script, StockCommandSchema, () => true);
    }
    return copy.scenes;
}

export function freezeOwned<T>(value: T): T {
    if (value !== null && typeof value === 'object') {
        for (const child of Object.values(value)) freezeOwned(child);
        Object.freeze(value);
    }
    return value;
}

export function snapshotOwnedCommands(input: readonly BaseCommand[]): Script {
    const measured = snapshotBoundedJsonData(input, unitLimits);
    const copy = freezeOwned(measured.data as Script);
    const work = { spent: measured.nodes };
    if (!validateCommandBudgets(copy, work)) throw new Error('Owned command admission exceeds control limits.');
    validateOwnedCommandSchemas(copy);
    return copy;
}

export function validateOwnedCommandSchemas(commands: readonly BaseCommand[]): void {
    if (commands.length === 0) return;
    const revision = SchemaRegistry.revision;
    const schema = SchemaRegistry.getCommandSchema();
    validateCommandShapes(commands, schema, () => revision === SchemaRegistry.revision);
}

function validateCommandShapes(commands: readonly BaseCommand[], schema: typeof StockCommandSchema, isCurrent: () => boolean): void {
    for (const command of commands) {
        if (typeof command.type !== 'string' || command.type.trim().length === 0 || command.type.length > 128
            || !schema.safeParse(command).success || !isCurrent()) throw new Error('Owned command admission failed fresh validation or schemas changed.');
    }
}
