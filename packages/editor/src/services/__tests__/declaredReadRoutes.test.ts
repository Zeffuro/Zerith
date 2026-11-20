import type { AuthoredReadReference } from '@zeffuro/zerith-core';
import type { BaseCommand } from '@zeffuro/zerith-core/types';

import { parseReadAnalyticsConfig } from '@zeffuro/zerith-core/schemas';
import { describe, expect, it } from 'vitest';

import { declaredRouteReadGroups, summarizeDeclaredReadRoutes } from '../declaredReadRoutes';
import { analyzeReadProgress, type ReadAnalyticsEvidence, type ReadAnalyticsUnit } from '../readProgressAnalytics';

const reference = (lineId = 'end', name = 'A', kind: 'macro' | 'scene' = 'scene'): AuthoredReadReference => ({ lineId, unit: { kind, name } });
const line = (lineId: string): BaseCommand => ({ lineId, speaker: '', text: lineId, type: 'dialogue' });
const unit = (commands: BaseCommand[] = [line('end'), line('required')], name = 'A', kind: 'macro' | 'scene' = 'scene'): ReadAnalyticsUnit => ({ commands, kind, name });
function analyze(value: unknown, evidence?: ReadAnalyticsEvidence, units = [unit()]) {
    const parsed = parseReadAnalyticsConfig(value), groups = parsed.status === 'ready' ? declaredRouteReadGroups(parsed.value) : [];
    return summarizeDeclaredReadRoutes(parsed, analyzeReadProgress(units, evidence ?? { authored: [] }, groups));
}
const config = (required: AuthoredReadReference[] = []) => ({ routes: [{ ending: reference(), id: 'declared', label: 'Ending', required }] });

describe('declared ending and requirement observations', () => {
    it('never invents route definitions from scene names, graph structure or read IDs', () => {
        const absent = analyze(undefined, { authored: [reference()] }); expect(absent.configuration).toBe('absent'); expect(absent.declaredCount).toBeUndefined(); expect(absent.routes).toEqual([]);
        expect(analyze({ routes: [{}] }).configuration).toBe('invalid'); expect(analyze({ routes: [] }).declaredCount).toBe(0);
    });
    it('requires the ending itself even with no additional requirements', () => {
        expect(analyze(config()).routes[0]).toMatchObject({ endingObservation: 'not-observed', requirements: { observed: 0, status: 'not-observed', total: 1 } });
        expect(analyze(config(), { authored: [reference()] }).routes[0]).toMatchObject({ endingObservation: 'observed', requirements: { observed: 1, status: 'observed', total: 1 } });
    });
    it('reports an observed ending separately from unobserved declared requirements', () => {
        const summary = analyze(config([reference('required')]), { authored: [reference()] });
        expect(summary.routes[0]).toMatchObject({ endingObservation: 'observed', requirements: { notObserved: 1, observed: 1, status: 'not-observed', total: 2 } });
    });
    it('uses cumulative global markers across incompatible branches without claiming coherent path completion', () => {
        const source = [unit([{ onFalse: [line('right')], onTrue: [line('left')], type: 'if' }, line('end')])];
        const summary = analyze(config([reference('left'), reference('right')]), { authored: [reference(), reference('left'), reference('right')] }, source);
        expect(summary.semantics).toBe('cumulative-global-read-markers'); expect(summary.routes[0].requirements.status).toBe('observed'); expect(summary.routes[0]).not.toHaveProperty('complete');
    });
    it('deduplicates identical ending/requirement refs without vacuous or weighted successes', () => {
        expect(analyze(config([reference(), reference()]), { authored: [reference()] }).routes[0].requirements).toMatchObject({ observed: 1, total: 1 });
    });
    it('keeps current duplicate IDs ambiguous despite preexisting canonical marks', () => {
        const row = analyze(config(), { authored: [reference()] }, [unit([line('end'), line('end')])]).routes[0]; expect(row.endingObservation).toBe('ambiguous'); expect(row.requirements).toMatchObject({ ambiguous: 1, observed: 0, status: 'ambiguous' });
    });
    it('distinguishes missing current sources, unavailable canonical evidence and malformed declarations', () => {
        const orphan = analyze({ routes: [{ ending: reference('end', 'gone'), id: 'gone', label: 'Gone' }] }, { authored: [reference('end', 'gone')] });
        expect(orphan.routes[0].endingObservation).toBe('unknown'); expect(orphan.routes[0].requirements.unknown).toBe(1);
        const legacy = analyze(config(), { legacy: [{ lineId: 'end', namespace: 'A' }] }); expect(legacy.routes[0].endingObservation).toBe('unavailable');
        const parsed = parseReadAnalyticsConfig(config()); expect(summarizeDeclaredReadRoutes(parsed).routes[0].endingObservation).toBe('unavailable');
        expect(analyze({ routes: [{ ...config().routes[0], ending: { lineId: 'end', namespace: 'A' } }] }).configuration).toBe('invalid');
    });
    it('separates scene/macro same-name markers and retains exact long unit identities', () => {
        const value = { routes: [{ ending: reference('end', 'A', 'macro'), id: '__proto__', label: 'Macro', required: [reference()] }] };
        expect(analyze(value, { authored: [reference()] }, [unit(), unit([line('end')], 'A', 'macro')]).routes[0]).toMatchObject({ endingObservation: 'not-observed', requirements: { observed: 1, total: 2 } });
        const name = '雪'.repeat(4096); const long = { routes: [{ ending: reference('end', name), id: 'long', label: 'Long' }] };
        expect(analyze(long, { authored: [reference('end', name)] }, [unit([line('end')], name)]).routes[0].endingObservation).toBe('observed');
    });
    it('counts real authored preview and ignores opaque fake duplicate payloads', () => {
        const value = { routes: [{ ending: reference('end', 'preview'), id: 'preview', label: 'Authored' }] };
        const source = unit([line('end'), { commands: [line('end')], type: 'plugin.payload' }], 'preview');
        expect(analyze(value, { authored: [reference('end', 'preview')] }, [source]).routes[0].endingObservation).toBe('observed');
        expect(analyze(value, { authored: [reference('end', 'preview')] }, [{ ...source, tracking: 'untracked-preview' }]).routes[0].endingObservation).toBe('unavailable');
    });
    it('derives observations from unique current sites, never fabricated group labels or summary counts', () => {
        const parsed = parseReadAnalyticsConfig(config()), report = analyzeReadProgress([unit()], { authored: [] });
        report.groups.push({ ambiguous: 0, criterion: 'all-required-marked', evidence: 'authored', id: 'declared-route:0', invalid: 0, label: 'Ending', marked: 1, notMarked: 0, required: 1, unavailable: 0, unknown: 0 });
        expect(summarizeDeclaredReadRoutes(parsed, report).routes[0].endingObservation).toBe('not-observed'); expect(summarizeDeclaredReadRoutes(parsed, report).routes[0].requirements.status).toBe('not-observed');
    });
});
