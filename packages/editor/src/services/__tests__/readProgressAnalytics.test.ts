import type { AuthoredReadReference } from '@zeffuro/zerith-core';
import type { BaseCommand } from '@zeffuro/zerith-core/types';

import { describe, expect, it, vi } from 'vitest';

import { analyzeReadProgress, type ReadAnalyticsUnit } from '../readProgressAnalytics';

const line = (lineId?: string): BaseCommand => ({ ...(lineId === undefined ? {} : { lineId }), speaker: '', text: 'Shown', type: 'dialogue' });
const reference = (name = 'A', kind: 'macro' | 'scene' = 'scene', lineId = 'shared'): AuthoredReadReference => ({ lineId, unit: { kind, name } });
const unit = (commands: BaseCommand[] = [line('shared')], name = 'A', kind: 'macro' | 'scene' = 'scene'): ReadAnalyticsUnit => ({ commands, kind, name });

describe('canonical source read analytics', () => {
    it('separates exact scene/macro identities, missing IDs, legacy observations and unavailable procedural history', () => {
        const report = analyzeReadProgress([unit([line('shared'), line()]), unit([line('shared')], 'A', 'macro')], { authored: [reference()], legacy: [{ lineId: 'shared', namespace: 'A' }, { lineId: 'shared', namespace: 'preview' }] }, [], ['preview']);
        expect(report.units.map(value => value.markedIds)).toEqual([1, 0]); expect(report.units[0]).toMatchObject({ dialogueSites: 2, missingIds: 1, trackableIds: 1 });
        expect(report.legacy.observations).toHaveLength(2); expect(report.legacy.unattributed).toEqual([{ lineId: 'shared', namespace: 'preview' }]);
        expect(report.unknown).toEqual({ available: false }); expect(report.routeCompletion).toBe('unavailable');
        expect(report.units[0]).not.toHaveProperty('legacyMarkedIds');
    });
    it('never promotes legacy or preview markers when canonical marks are unavailable or empty', () => {
        const legacy = [{ lineId: 'shared', namespace: 'A' }];
        const unavailable = analyzeReadProgress([unit()], { legacy }); const empty = analyzeReadProgress([unit()], { authored: [], legacy });
        expect(unavailable.authored.available).toBe(false); expect(unavailable.units[0].markedIds).toBeUndefined(); expect(unavailable.sites[0].read).toBe('unavailable');
        expect(empty.authored.available).toBe(true); expect(empty.units[0]).toMatchObject({ markedIds: 0, notMarkedIds: 1 }); expect(empty.sites[0].read).toBe('not-marked');
    });
    it('requires unit-unique IDs even when a canonical marker already exists', () => {
        const report = analyzeReadProgress([unit([line(' shared '), { commands: [line('shared')], type: 'block' }])], { authored: [reference()] });
        expect(report.units[0]).toMatchObject({ identifiedIds: 1, markedIds: 0, reusedIds: 1, trackableIds: 0 }); expect(report.sites.map(site => site.read)).toEqual(['ambiguous', 'ambiguous']); expect(report.authored.ambiguous).toEqual([reference()]);
    });
    it('does not resolve duplicate source-unit entries by guessing one authored address', () => {
        const report = analyzeReadProgress([unit(), unit()], { authored: [reference()] }); expect(report.units.map(value => value.markedIds)).toEqual([0, 0]); expect(report.authored.ambiguous).toHaveLength(1);
    });
    it.each([' A ', '__proto__', '雪'.repeat(4096)].flatMap(name => (['macro', 'scene'] as const).map(kind => ({ kind, name }))))('preserves exact bounded $kind unit name $name', ({ kind, name }) => {
        const report = analyzeReadProgress([unit(undefined, name, kind), unit()], { authored: [reference(name, kind)] }); expect(report.units.map(value => value.markedIds)).toEqual([1, 0]); expect(report.units[0].name).toBe(name);
    });
    it('keeps a legitimate preview scene authored unless explicit host policy marks it untracked', () => {
        const marker = reference('preview'), regular = unit(undefined, 'preview');
        expect(analyzeReadProgress([regular], { authored: [marker] }).units[0].markedIds).toBe(1);
        const report = analyzeReadProgress([{ ...regular, tracking: 'untracked-preview' }], { authored: [marker] });
        expect(report.units[0]).toMatchObject({ markedIds: 0, trackableIds: 0, tracking: 'untracked-preview' }); expect(report.authored.unavailable).toEqual([marker]);
    });
    it('visits known choice/loop/branch paths once without expanding macro calls or procedural payload', () => {
        const get = vi.fn(), opaque: BaseCommand = { type: 'plugin.payload' }; Object.defineProperty(opaque, 'commands', { get });
        const report = analyzeReadProgress([unit([{ name: 'm', type: 'call' }, { options: [{ commands: [{ body: [line('shared')], type: 'for' }], label: 'Choice', labelId: 'not-read' }], type: 'choice' }, opaque])], { authored: [reference()] });
        expect(report.sites).toHaveLength(1); expect(report.sites[0].path).toEqual([1, 'options', 0, 'commands', 0, 'body', 0]); expect(report.opaqueCommands).toBe(1); expect(get).not.toHaveBeenCalled();
    });
    it('ignores opaque fake duplicate IDs and includes hidden/missing/invalid authored IDs', () => {
        const report = analyzeReadProgress([unit([{ ...line('shared'), backlogVisibility: 'hide' }, line(), line('x'.repeat(513)), { commands: [line('shared')], payload: { step: 0, type: 'for' }, type: 'plugin.payload' }])], { authored: [reference()] });
        expect(report.units[0]).toMatchObject({ dialogueSites: 3, invalidIds: 1, markedIds: 1, missingIds: 1, trackableIds: 1 });
    });
    it('makes the whole malformed known unit unavailable rather than counting partial unique matches', () => {
        const cycle: BaseCommand[] = []; cycle.push({ commands: cycle, type: 'block' });
        const report = analyzeReadProgress([unit([line('shared'), ...cycle])], { authored: [reference()] }); expect(report.scanComplete).toBe(false); expect(report.units[0]).toMatchObject({ markedIds: 0, sourceAvailable: false, trackableIds: 0 }); expect(report.sites[0].read).toBe('unavailable');
    });
    it('counts malformed marker data and refuses known accessors without invoking them', () => {
        const command = line('shared'), get = vi.fn(), marker = {}; Object.defineProperty(marker, 'lineId', { get }); Object.defineProperty(command, 'lineId', { get });
        const report = analyzeReadProgress([unit([command])], { authored: [marker as AuthoredReadReference] }); expect(report.invalidMarkers).toBe(1); expect(report.scanComplete).toBe(false); expect(get).not.toHaveBeenCalled();
    });
    it('reports strict explicit group outcomes without treating unknown, ambiguous or malformed as unseen', () => {
        const source = [unit([line('shared'), line('shared')]), unit([line('one'), line('two')], 'B')];
        const report = analyzeReadProgress(source, { authored: [reference(), reference('B', 'scene', 'one')] }, [
            { id: 'ok', label: 'Marked set', required: [reference('B', 'scene', 'one'), reference('B', 'scene', 'one')] },
            { id: 'new', label: 'Not marked', required: [reference('B', 'scene', 'two')] }, { id: 'dup', label: 'Ambiguous', required: [reference()] },
            { id: 'unknown', label: 'Unknown', required: [reference('gone')] }, { id: 'bad', label: 'Invalid', required: [{ ...reference(), lineId: '' }] }, { id: 'empty', label: 'Empty', required: [] },
        ]);
        expect(report.groups.map(group => group.criterion)).toEqual(['all-required-marked', 'incomplete', 'ambiguous', 'unavailable', 'invalid', 'empty']);
        expect(report.groups[0]).toMatchObject({ evidence: 'authored', marked: 1, required: 1 }); expect(report.groups[1].notMarked).toBe(1); expect(report.groups[3].unknown).toBe(1); expect(report.groups[4].invalid).toBe(1);
    });
    it('labels explicit legacy groups as observations without changing canonical coverage or implying routes', () => {
        const legacy = { lineId: 'shared', namespace: 'A' };
        const report = analyzeReadProgress([unit()], { authored: [], legacy: [legacy] }, [{ id: 'old', label: 'Old observation set', required: [legacy] }]);
        expect(report.groups[0]).toMatchObject({ criterion: 'all-required-marked', evidence: 'legacy-observations' }); expect(report.units[0].markedIds).toBe(0); expect(report.routeCompletion).toBe('unavailable');
        expect(analyzeReadProgress([unit()], {}, [{ id: 'old', label: 'Old', required: [legacy] }]).groups[0].criterion).toBe('unavailable');
    });
    it('detaches markers, paths and summaries and keeps orphaned canonical records explicit', () => {
        const commands = [line('shared')], marker = reference('gone'), report = analyzeReadProgress([unit(commands)], { authored: [marker] });
        report.sites[0].path.push('edit'); report.units[0].name = 'Edited'; expect(marker.unit.name).toBe('gone'); expect(commands[0].lineId).toBe('shared'); expect(report.authored.unmatched).toEqual([marker]);
    });
    it('bounds repeated raw identity work before trimming oversized aliased IDs', () => {
        const command = line(' '.repeat(1_000_000) + 'shared');
        expect(() => analyzeReadProgress([unit(Array.from({ length: 10 }, () => command))], {})).toThrow('identity text inspection limit');
    });
    it('does not normalize ambiguous extra group fields into a canonical requirement', () => {
        const report = analyzeReadProgress([unit()], { authored: [reference()] }, [{ id: 'bad', label: 'Malformed', required: [{ ...reference(), namespace: 'A' }] }]);
        expect(report.groups[0]).toMatchObject({ criterion: 'invalid', invalid: 1, marked: 0 });
    });
    it('enforces source, marker, group and known-work limits explicitly', () => {
        expect(() => analyzeReadProgress([unit()], { authored: Array.from({ length: 100_001 }, () => reference()) })).toThrow('limits');
        expect(() => analyzeReadProgress([unit(Array.from({ length: 100_001 }, () => line('x')))], {})).toThrow('inspection limit');
        expect(() => analyzeReadProgress([unit()], {}, [{ id: 'g', label: 'One', required: [] }, { id: ' g ', label: 'Two', required: [] }])).toThrow('distinct');
        expect(() => analyzeReadProgress([unit()], { unknownObservations: -1 })).toThrow('invalid');
    });
});
