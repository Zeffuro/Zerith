import type { AuthoredReadReference, ReadAnalyticsConfig } from '@zeffuro/zerith-core';
import type { ReadAnalyticsConfigParseResult } from '@zeffuro/zerith-core/schemas';

import type { ReadAnalyticsGroup, ReadAnalyticsReport, ReadAnalyticsSite } from './readProgressAnalytics';

export type DeclaredReadObservation = 'ambiguous' | 'not-observed' | 'observed' | 'unavailable' | 'unknown';
export type DeclaredReadRoutesReport = Readonly<{
    configuration: 'absent' | 'invalid' | 'ready'; declaredCount?: number; issues: readonly string[]; routes: readonly DeclaredReadRouteSummary[]; semantics: 'cumulative-global-read-markers';
}>;
export type DeclaredReadRouteSummary = Readonly<{
    ending: AuthoredReadReference; endingObservation: DeclaredReadObservation; id: string; label: string;
    requirements: Readonly<{ ambiguous: number; notObserved: number; observed: number; status: DeclaredReadObservation; total: number; unavailable: number; unknown: number }>;
}>;


export function declaredRouteReadGroups(config: ReadAnalyticsConfig): ReadAnalyticsGroup[] {
    return config.routes.map((route, index) => ({ id: `declared-route:${index}`, label: route.label, required: [route.ending, ...route.required ?? []] }));
}

export function summarizeDeclaredReadRoutes(parsed: ReadAnalyticsConfigParseResult, report?: ReadAnalyticsReport): DeclaredReadRoutesReport {
    if (parsed.status !== 'ready') return Object.freeze({ configuration: parsed.status, issues: parsed.issues, routes: Object.freeze([]), semantics: 'cumulative-global-read-markers' });
    const sites = new Map<string, ReadAnalyticsSite[]>();
    for (const site of report?.sites ?? []) {
        const unit = report!.units[site.unit];
        if (!site.lineId || !unit) continue;
        const id = key({ lineId: site.lineId, unit }), found = sites.get(id) ?? []; found.push(site); sites.set(id, found);
    }
    const observation = (reference: AuthoredReadReference): DeclaredReadObservation => {
        if (!report) return 'unavailable';
        const found = sites.get(key(reference)) ?? [];
        if (found.length === 0) return 'unknown';
        if (found.length > 1 || found[0].read === 'ambiguous') return 'ambiguous';
        const site = found[0], unit = report.units[site.unit];
        if (!unit.sourceAvailable || unit.tracking !== 'authored' || !report.authored.available) return 'unavailable';
        if (site.read === 'marked') return 'observed';
        return site.read === 'not-marked' ? 'not-observed' : 'unavailable';
    };
    const routes = parsed.value.routes.map((route): DeclaredReadRouteSummary => {
        const references = new Map<string, AuthoredReadReference>();
        for (const reference of [route.ending, ...route.required ?? []]) references.set(key(reference), reference);
        let ambiguous = 0, notObserved = 0, observed = 0, unavailable = 0, unknown = 0;
        for (const reference of references.values()) {
            switch (observation(reference)) {
                case 'ambiguous': { ambiguous++; break; }
                case 'not-observed': { notObserved++; break; }
                case 'observed': { observed++; break; }
                case 'unavailable': { unavailable++; break; }
                case 'unknown': { unknown++; break; }
            }
        }
        let status: DeclaredReadObservation;
        if (unknown > 0) status = 'unknown'; else if (ambiguous > 0) status = 'ambiguous'; else if (unavailable > 0) status = 'unavailable'; else if (notObserved > 0) status = 'not-observed'; else status = 'observed';
        return Object.freeze({ ending: route.ending, endingObservation: observation(route.ending), id: route.id, label: route.label,
            requirements: Object.freeze({ ambiguous, notObserved, observed, status, total: references.size, unavailable, unknown }) });
    });
    return Object.freeze({ configuration: 'ready', declaredCount: routes.length, issues: Object.freeze([]), routes: Object.freeze(routes), semantics: 'cumulative-global-read-markers' });
}

function key(reference: AuthoredReadReference): string { return `[${JSON.stringify(reference.unit.kind)},${JSON.stringify(reference.unit.name)},${JSON.stringify(reference.lineId)}]`; }
