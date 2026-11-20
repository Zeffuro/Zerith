import type { AuthoredReadReference } from '@zeffuro/zerith-core';
import type { BaseCommand } from '@zeffuro/zerith-core/types';

import { BuiltInCommandTypes } from '@zeffuro/zerith-core/types';

export type ReadAnalyticsEvidence = { authored?: readonly AuthoredReadReference[]; legacy?: readonly ReadAnalyticsReference[]; unknownObservations?: number };
export type ReadAnalyticsGroup = { id: string; label: string; required: readonly (AuthoredReadReference | ReadAnalyticsReference)[] };
export type ReadAnalyticsGroupSummary = {
    ambiguous: number; criterion: 'all-required-marked' | 'ambiguous' | 'empty' | 'incomplete' | 'invalid' | 'unavailable'; evidence: 'authored' | 'legacy-observations' | 'mixed';
    id: string; invalid: number; label: string; marked: number; notMarked: number; required: number; unavailable: number; unknown: number;
};
export type ReadAnalyticsIdentityBudget = { characters: number; properties: number };
export type ReadAnalyticsReference = { lineId: string; namespace: string };
export type ReadAnalyticsReport = {
    authored: { ambiguous: AuthoredReadReference[]; available: boolean; markerCount?: number; unavailable: AuthoredReadReference[]; unmatched: AuthoredReadReference[] };
    groups: ReadAnalyticsGroupSummary[]; invalidMarkers: number; issues: string[];
    legacy: { available: boolean; observations: ReadAnalyticsReference[]; unattributed: ReadAnalyticsReference[] };
    opaqueCommands: number; routeCompletion: 'unavailable'; scanComplete: boolean; sites: ReadAnalyticsSite[];
    units: ReadAnalyticsUnitSummary[]; unknown: { available: boolean; observations?: number };
};
export type ReadAnalyticsSite = { idIssue?: 'invalid' | 'missing'; lineId?: string; path: (number | string)[]; read: 'ambiguous' | 'marked' | 'not-marked' | 'unavailable' | 'untracked'; unit: number };
export type ReadAnalyticsUnit = { commands: readonly BaseCommand[]; kind: 'macro' | 'scene'; name: string; sourceIdentity?: string; tracking?: 'authored' | 'untracked-preview' };
export type ReadAnalyticsUnitSummary = {
    dialogueSites: number; identifiedIds: number; invalidIds: number; kind: 'macro' | 'scene'; markedIds?: number; missingIds: number; name: string; notMarkedIds?: number;
    reusedIds: number; sourceAvailable: boolean; sourceIdentity?: string; trackableIds: number; tracking: 'authored' | 'untracked-preview';
};
const builtins = new Set<string>(BuiltInCommandTypes);

export function analyzeReadProgress(input: readonly ReadAnalyticsUnit[], evidence: ReadAnalyticsEvidence, groups: readonly ReadAnalyticsGroup[] = [], unattributedNamespaces: readonly string[] = []): ReadAnalyticsReport {
    const identityBudget: ReadAnalyticsIdentityBudget = { characters: 0, properties: 0 };
    const authoredInput = own(evidence, 'authored'), legacyInput = own(evidence, 'legacy'), unknown = own(evidence, 'unknownObservations');
    if ((authoredInput !== undefined && !Array.isArray(authoredInput)) || (legacyInput !== undefined && !Array.isArray(legacyInput))) throw new TypeError('Read evidence must be reference arrays.');
    if (input.length > 10_000 || (authoredInput?.length ?? 0) + (legacyInput?.length ?? 0) > 100_000 || groups.length > 256) throw new Error('Read analytics exceeds inspection limits.');
    if (unknown !== undefined && (typeof unknown !== 'number' || !Number.isSafeInteger(unknown) || unknown < 0 || unknown > 100_000)) throw new TypeError('Unknown observation count is invalid.');
    const units = Array.from({ length: input.length }, (_, index) => {
        const unit = own(input, String(index));
        const kind = own(unit, 'kind'), name = own(unit, 'name'), sourceIdentity = own(unit, 'sourceIdentity'), tracking = own(unit, 'tracking');
        chargeIdentity(name, identityBudget); chargeIdentity(sourceIdentity, identityBudget);
        if ((kind !== 'scene' && kind !== 'macro') || typeof name !== 'string' || !name || name.length > 4096 || (sourceIdentity !== undefined && (typeof sourceIdentity !== 'string' || sourceIdentity.length > 512))
            || (tracking !== undefined && tracking !== 'authored' && tracking !== 'untracked-preview')) throw new TypeError('Read source identity is invalid.');
        return { commands: own(unit, 'commands'), kind, name, sourceIdentity, tracking: tracking ?? 'authored' } as const;
    });
    const active = new Set<object>(), issues: string[] = [], sites: ReadAnalyticsSite[] = [], sourceAvailable = units.map(() => true);
    let opaqueCommands = 0, work = 0;
    const spend = () => { if (++work > 100_000) throw new Error('Read analytics exceeds the command inspection limit.'); };
    const visit = (script: unknown, unit: number, path: (number | string)[], depth: number): void => {
        if (!Array.isArray(script) || active.has(script) || depth > 64) { sourceAvailable[unit] = false; issues.push(`Unavailable command collection in ${units[unit].name}.`); return; }
        active.add(script);
        for (let index = 0; index < script.length; index++) {
            spend(); const location = [...path, index];
            try {
                const command = own(script, String(index)), type = own(command, 'type');
                if (typeof type !== 'string') throw new TypeError('Command type is unavailable.');
                if (!builtins.has(type)) opaqueCommands++;
                if (type === 'dialogue') {
                    const raw = own(command, 'lineId'), lineId = identifier(raw, identityBudget);
                    sites.push({ ...(lineId ? { lineId } : { idIssue: raw === undefined || (typeof raw === 'string' && !raw.trim()) ? 'missing' as const : 'invalid' as const }), path: location, read: 'untracked', unit });
                }
                const add = (key: string) => { const children = own(command, key); if (children !== undefined) visit(children, unit, [...location, key], depth + 1); };
                if (type === 'block') add('commands');
                if (type === 'if') { add('onTrue'); add('onFalse'); }
                if (type === 'for' || type === 'while') add('body');
                if (type === 'choice') {
                    const options = own(command, 'options');
                    if (options !== undefined && !Array.isArray(options)) throw new TypeError('Choice options are unavailable.');
                    if (Array.isArray(options)) for (let option = 0; option < options.length; option++) {
                        spend(); const children = own(own(options, String(option)), 'commands');
                        if (children !== undefined) visit(children, unit, [...location, 'options', option, 'commands'], depth + 1);
                    }
                }
            } catch (error) {
                if (error instanceof Error && error.message.includes('inspection limit')) throw error;
                sourceAvailable[unit] = false; issues.push(`Unavailable command ${location.join('/')} in ${units[unit].name}.`);
            }
        }
        active.delete(script);
    };
    for (const [index, unit] of units.entries()) visit(unit.commands, index, [], 0);
    let invalidMarkers = 0;
    const authored = authoredInput === undefined ? undefined : new Map<string, AuthoredReadReference>();
    const legacy = legacyInput === undefined ? undefined : new Map<string, ReadAnalyticsReference>();
    for (let index = 0; index < (authoredInput?.length ?? 0); index++) { const item = authoredReference(own(authoredInput, String(index)), identityBudget); if (item) authored!.set(authoredKey(item), item); else invalidMarkers++; }
    for (let index = 0; index < (legacyInput?.length ?? 0); index++) { const item = legacyReference(own(legacyInput, String(index)), identityBudget); if (item) legacy!.set(legacyKey(item), item); else invalidMarkers++; }
    const byReference = new Map<string, ReadAnalyticsSite[]>();
    for (const site of sites) if (site.lineId) { const key = authoredKey({ lineId: site.lineId, unit: units[site.unit] }); const found = byReference.get(key) ?? []; found.push(site); byReference.set(key, found); }
    const state = (reference: AuthoredReadReference): 'ambiguous' | 'marked' | 'not-marked' | 'unavailable' | 'unknown' => {
        const candidates = byReference.get(authoredKey(reference)) ?? [];
        if (candidates.length === 0) return 'unknown';
        if (candidates.length !== 1) return 'ambiguous';
        const unit = candidates[0].unit;
        if (!sourceAvailable[unit] || units[unit].tracking !== 'authored' || !authored) return 'unavailable';
        return authored.has(authoredKey(reference)) ? 'marked' : 'not-marked';
    };
    for (const site of sites) if (site.lineId) { const value = state({ lineId: site.lineId, unit: units[site.unit] }); site.read = value === 'unknown' ? 'unavailable' : value; }
    const ambiguous: AuthoredReadReference[] = [], unavailable: AuthoredReadReference[] = [], unmatched: AuthoredReadReference[] = [];
    for (const marker of authored?.values() ?? []) {
        switch (state(marker)) { case 'ambiguous': { ambiguous.push(marker); break; } case 'unavailable': { unavailable.push(marker); break; } case 'unknown': { unmatched.push(marker); break; } }
    }
    const unitSites: ReadAnalyticsSite[][] = units.map(() => []);
    for (const site of sites) unitSites[site.unit].push(site);
    const summaries = units.map((unit, index): ReadAnalyticsUnitSummary => {
        const current = unitSites[index], occurrences = new Map<string, number>();
        for (const site of current) if (site.lineId) occurrences.set(site.lineId, (occurrences.get(site.lineId) ?? 0) + 1);
        const trackable = new Set(current.filter(site => site.lineId && (site.read === 'marked' || site.read === 'not-marked' || (site.read === 'unavailable' && sourceAvailable[index] && unit.tracking === 'authored' && byReference.get(authoredKey({ lineId: site.lineId, unit }))?.length === 1))).map(site => site.lineId));
        const marked = current.filter(site => site.read === 'marked').length;
        return { dialogueSites: current.length, identifiedIds: occurrences.size, invalidIds: current.filter(site => site.idIssue === 'invalid').length, kind: unit.kind,
            ...(authored ? { markedIds: marked, notMarkedIds: trackable.size - marked } : {}), missingIds: current.filter(site => site.idIssue === 'missing').length, name: unit.name,
            reusedIds: [...occurrences.values()].filter(count => count > 1).length, sourceAvailable: sourceAvailable[index], ...(unit.sourceIdentity === undefined ? {} : { sourceIdentity: unit.sourceIdentity }), trackableIds: trackable.size, tracking: unit.tracking };
    });
    let requirements = 0; const groupIds = new Set<string>();
    const groupSummaries = Array.from({ length: groups.length }, (_, groupIndex) => {
        const group = own(groups, String(groupIndex));
        const id = identifier(own(group, 'id'), identityBudget), input = own(group, 'required'), label = own(group, 'label');
        chargeIdentity(label, identityBudget);
        if (!id || groupIds.has(id) || typeof label !== 'string' || label.length > 4096 || !Array.isArray(input)) throw new TypeError('Read groups require distinct IDs, labels and requirements.');
        groupIds.add(id);
        let ambiguous = 0, authoredRequirements = 0, invalid = 0, legacyRequirements = 0, marked = 0, notMarked = 0, unavailable = 0, unknown = 0;
        const seen = new Set<string>();
        for (let index = 0; index < input.length; index++) {
            if (++requirements > 100_000) throw new Error('Read groups exceed the requirement inspection limit.');
            let normalized: ReturnType<typeof cloneReadAnalyticsRequirement>;
            try { normalized = cloneReadAnalyticsRequirement(own(input, String(index)), identityBudget); } catch (error) { if (error instanceof RangeError) throw error; invalid++; continue; }
            const canonical = normalized && 'unit' in normalized ? normalized : undefined;
            const observation = normalized && 'namespace' in normalized ? normalized : undefined;
            if (!canonical && !observation) { invalid++; continue; }
            const key = canonical ? 'authored:' + authoredKey(canonical) : 'legacy:' + legacyKey(observation!);
            if (seen.has(key)) continue; seen.add(key);
            if (canonical) {
                authoredRequirements++; const value = state(canonical);
                switch (value) { case 'ambiguous': { ambiguous++; break; } case 'marked': { marked++; break; } case 'not-marked': { notMarked++; break; } case 'unknown': { unknown++; break; } default: { unavailable++; } }
            } else { legacyRequirements++; if (!legacy) unavailable++; else if (legacy.has(legacyKey(observation!))) marked++; else notMarked++; }
        }
        const required = seen.size + invalid;
        let criterion: ReadAnalyticsGroupSummary['criterion'];
        if (invalid > 0) criterion = 'invalid'; else if (unknown + unavailable > 0) criterion = 'unavailable'; else if (ambiguous > 0) criterion = 'ambiguous';
        else if (required === 0) criterion = 'empty'; else if (marked === required) criterion = 'all-required-marked'; else criterion = 'incomplete';
        return { ambiguous, criterion, evidence: authoredRequirements > 0 ? (legacyRequirements > 0 ? 'mixed' as const : 'authored' as const) : 'legacy-observations' as const,
            id, invalid, label, marked, notMarked, required, unavailable, unknown };
    });
    const observations = [...legacy?.values() ?? []], unattributed = new Set(unattributedNamespaces.map(value => value.trim()));
    return { authored: { ambiguous, available: authored !== undefined, ...(authored ? { markerCount: authored.size } : {}), unavailable, unmatched }, groups: groupSummaries,
        invalidMarkers, issues, legacy: { available: legacy !== undefined, observations, unattributed: observations.filter(item => !item.namespace || unattributed.has(item.namespace)) }, opaqueCommands,
        routeCompletion: 'unavailable', scanComplete: issues.length === 0, sites, units: summaries, unknown: { available: unknown !== undefined, ...(typeof unknown === 'number' ? { observations: unknown } : {}) } };
}

export function cloneReadAnalyticsRequirement(value: unknown, budget?: ReadAnalyticsIdentityBudget): AuthoredReadReference | ReadAnalyticsReference | undefined {
    const phase = budget ?? { characters: 0, properties: 0 };
    try { return own(value, 'unit') === undefined ? legacyReference(value, phase) : authoredReference(value, phase); } catch (error) { if (error instanceof RangeError) throw error; return; }
}

function authoredKey(value: AuthoredReadReference): string { return `[${JSON.stringify(value.unit.kind)},${JSON.stringify(value.unit.name)},${JSON.stringify(value.lineId)}]`; }
function authoredReference(value: unknown, budget: ReadAnalyticsIdentityBudget): AuthoredReadReference | undefined {
    try {
        const unit = own(value, 'unit'), kind = own(unit, 'kind'), lineId = identifier(own(value, 'lineId'), budget), name = own(unit, 'name');
        chargeIdentity(kind, budget); chargeIdentity(name, budget);
        if (!exactKeys(value, ['lineId', 'unit'], budget) || !exactKeys(unit, ['kind', 'name'], budget)) return;
        return lineId && (kind === 'macro' || kind === 'scene') && typeof name === 'string' && name.length > 0 && name.length <= 4096 ? { lineId, unit: { kind, name } } : undefined;
    } catch (error) { if (error instanceof RangeError) throw error; return; }
}
function chargeIdentity(value: unknown, budget: ReadAnalyticsIdentityBudget): void {
    if (typeof value === 'string' && (budget.characters += value.length) > 8_388_608) throw new RangeError('Read analytics exceeds its identity text inspection limit.');
}
function exactKeys(value: unknown, expected: string[], budget: ReadAnalyticsIdentityBudget): boolean {
    if (!value || typeof value !== 'object' || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return false;
    const keys = Reflect.ownKeys(value);
    if ((budget.properties += keys.length) > 1_000_000) throw new RangeError('Read analytics exceeds its identity property inspection limit.');
    if (keys.length !== expected.length) return false;
    return expected.every(key => { const descriptor = Object.getOwnPropertyDescriptor(value, key); return !!descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value'); });
}
function identifier(value: unknown, budget: ReadAnalyticsIdentityBudget): string | undefined {
    chargeIdentity(value, budget); if (typeof value !== 'string') return;
    const normalized = value.trim(); return normalized.length > 0 && normalized.length <= 512 ? normalized : undefined;
}
function legacyKey(value: ReadAnalyticsReference): string { return `[${JSON.stringify(value.namespace)},${JSON.stringify(value.lineId)}]`; }
function legacyReference(value: unknown, budget: ReadAnalyticsIdentityBudget): ReadAnalyticsReference | undefined {
    try { const lineId = identifier(own(value, 'lineId'), budget), namespace = own(value, 'namespace'); chargeIdentity(namespace, budget); return lineId && typeof namespace === 'string' && namespace.trim().length <= 512 && exactKeys(value, ['lineId', 'namespace'], budget) ? { lineId, namespace: namespace.trim() } : undefined; } catch (error) { if (error instanceof RangeError) throw error; return; }
}
function own(value: unknown, property: string): unknown {
    if (!value || typeof value !== 'object') return;
    const descriptor = Object.getOwnPropertyDescriptor(value, property);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new TypeError('Read analytics cannot inspect accessors.');
    return descriptor?.value;
}
