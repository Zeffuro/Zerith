import { describe, expect, it } from 'vitest';

import type { SaveState } from '../../managers/SaveManager';
import type { BackgroundAssetMove, Script } from '../../types';
import type { MaterializedRollbackFrame } from '../portableRollbackSuffix';

import { canonicalContinuationJson, sourceFingerprint } from '../../managers/flowContinuation';
import { createDefaultSystemState } from '../../types';
import { migrateBackgroundSave, saveUsesMovedBackground } from '../backgroundSaveMigration';
import { authoredProvenance, unknownProvenance } from '../commandProvenance';
import { markDiscardedRollbackHistory } from '../discardedRollbackHistory';
import { packPortableRollbackSuffix } from '../portableRollbackSuffix';
import { primaryIdentity } from '../provenanceCatalog';

const from = '/assets/bg/cafe-night.webp';
const to = '/assets/bg/cafe-after-hours.webp';
const oldAlias = 'assets/bg/../bg/CAFE-NIGHT.webp?source=old';
const scene = 'closing';
const move: BackgroundAssetMove = { commandIndex: 0, from, scene, sha256: 'a'.repeat(64), to, version: 1 };
const dialogue = { lineId: 'closing-1', speaker: 'Narrator', text: 'Last call', type: 'dialogue' };
const call = { name: 'pause', type: 'call' };
const wait = { duration: 1, type: 'wait' };
const current: Script = [{ altText: 'An empty cafe', assetUrl: to, type: 'background' }, call, dialogue];
const historical: Script = [{ ...current[0], assetUrl: from }, call, dialogue];
const macros: [string, Script][] = [['pause', [wait]]];

function fixture(tail = true): SaveState {
    const primary = frame(2);
    return structuredClone({
        continuation: primary.continuation,
        index: 2,
        meta: { previewText: from, savedAt: 1, sceneName: scene, slot: 1 },
        narrative: { audio: primary.resources.audio, items: [], version: 1 },
        ...(tail && { rollback: packPortableRollbackSuffix([frame(0, '/assets/bg/other.webp', true), frame(1), primary])! }),
        saveSchemaVersion: 3,
        sceneName: scene,
        state: primary.payload.state,
        system: { ...primary.payload.system, history: primary.payload.history },
    });
}

function frame(ordinal: number, background = from, inserted = false): MaterializedRollbackFrame {
    const runtimeScript = historical.map((command, originalIndex) => ({ command, kind: 'original' as const, originalIndex }));
    return {
        continuation: {
            injectedCommands: [wait],
            nextIndex: runtimeScript.length,
            provenance: {
                injected: [{ ...authoredProvenance('macro', 'pause', [0]), frames: [{ callsite: { path: [1], unit: { kind: 'scene', name: scene } }, id: 1, macro: 'pause' }] }],
                occurrence: ordinal + 1,
                replay: authoredProvenance('scene', scene, [2]),
                runtime: ['original', 'original', 'original', ...(inserted ? [unknownProvenance('runtime-insertion')] : [])],
                units: [{ identity: primaryIdentity, unit: { kind: 'scene', name: scene } },
                    { identity: canonicalContinuationJson(macros[0][1]), unit: { kind: 'macro', name: 'pause' } }],
                version: 1,
            },
            replay: { command: dialogue, kind: 'dialogue' },
            runtimeScript: [...runtimeScript, ...(inserted ? [{ command: wait, kind: 'injected' as const }] : [])],
            sourceFingerprint: sourceFingerprint(historical, macros),
        },
        metadata: { lineId: dialogue.lineId, scene, text: dialogue.text },
        payload: {
            history: [{ speaker: 'Narrator', text: from, timestamp: ordinal }],
            items: [],
            state: { nested: { [from]: [from] }, ordinal, path: from },
            system: { ...createDefaultSystemState(), background, bgm: '/assets/audio/cafe.ogg' },
            version: 1,
        },
        resources: { audio: { bgm: { gain: 1, loop: true, paused: false, source: { kind: 'url', url: '/assets/audio/cafe.ogg' }, start: 0 }, sfx: [], version: 1 } },
        scene,
    };
}

function savePoints(primary: MaterializedRollbackFrame, earlierPoints: MaterializedRollbackFrame[] = []): SaveState {
    return {
        ...fixture(false), continuation: primary.continuation, index: primary.continuation.nextIndex,
        rollback: packPortableRollbackSuffix([...earlierPoints, primary])!,
        state: primary.payload.state, system: { ...primary.payload.system, history: primary.payload.history },
    };
}

function update(save: SaveState, commands = current, templates = macros): SaveState | undefined {
    return migrateBackgroundSave(save, move, new Map([[scene, commands]]), templates);
}

describe('later background save migration', () => {
    const laterMove: BackgroundAssetMove = { ...move, commandIndex: 2, version: 2 };
    const earlier = '/assets/bg/earlier.webp';
    const firstLine = { ...dialogue, lineId: 'earlier', text: 'Before the move' };
    const oldScript: Script = [{ assetUrl: earlier, type: 'background' }, firstLine, historical[0], dialogue];
    const newScript: Script = [{ assetUrl: earlier, type: 'background' }, firstLine, current[0], dialogue];

    function point(index: number, background: string, script = oldScript, ordinal = index): MaterializedRollbackFrame {
        const replay = script[index];
        const result = frame(ordinal, background);
        result.continuation = {
            injectedCommands: [], nextIndex: index + 1,
            provenance: {
                injected: [], occurrence: ordinal + 1, replay: authoredProvenance('scene', scene, [index]),
                runtime: script.map(() => 'original'), units: [{ identity: primaryIdentity, unit: { kind: 'scene', name: scene } }],
                version: 1,
            },
            replay: { command: replay, kind: 'dialogue' },
            runtimeScript: script.map((command, originalIndex) => ({ command, kind: 'original', originalIndex })),
            sourceFingerprint: sourceFingerprint(script, []),
        };
        result.metadata = { lineId: String(replay.lineId), scene, text: String(replay.text) };
        return result;
    }

    function laterSave(after: boolean): SaveState {
        const early = point(1, earlier);
        return after ? savePoints(point(3, from), [early]) : savePoints(early);
    }

    it.each([{ after: false, when: 'before' }, { after: true, when: 'after' }])('migrates a slot saved $when the moved command', ({ after }) => {
        const save = laterSave(after);
        const before = structuredClone(save);
        const migrated = migrateBackgroundSave(save, laterMove, new Map([[scene, newScript]]), [])!;
        const expected = structuredClone(save);
        const fingerprint = sourceFingerprint(newScript, []);
        expected.continuation!.runtimeScript[2].command.assetUrl = to;
        expected.continuation!.sourceFingerprint = fingerprint;
        for (const source of expected.rollback!.sources) {
            source.runtimeScript[2].command.assetUrl = to;
            source.sourceFingerprint = fingerprint;
        }
        if (after) {
            expected.system.background = to;
            expected.rollback!.frames[1].payload.system.background = to;
        }
        expect(save).toEqual(before);
        expect(migrated).toEqual(expected);
        expect(migrateBackgroundSave(migrated, laterMove, new Map([[scene, newScript]]), [])).toBeUndefined();
    });

    it('refuses the old background in an earlier rollback frame before the command ran', () => {
        const save = laterSave(true);
        save.rollback!.frames[0].payload.system.background = from;
        expect(() => migrateBackgroundSave(save, laterMove, new Map([[scene, newScript]]), [])).toThrow(/historical cursor has not passed/u);
    });

    it.each([
        { lead: { name: 'again', type: 'label' }, nav: { label: 'again', type: 'goto' }, target: 1 },
        { lead: { ...firstLine, lineId: 'entry', text: 'At the entrance' }, nav: { to: scene, type: 'jump' }, target: 0 },
    ])('migrates carryover after $nav.type while preserving rollback order', ({ lead, nav, target }) => {
        const old = [lead, firstLine, historical[0], dialogue, nav];
        const updated = [lead, firstLine, current[0], dialogue, nav];
        const save = savePoints(point(target, from, old, 6), [point(target, earlier, old), point(3, from, old)]);
        const before = structuredClone(save);
        const migrated = migrateBackgroundSave(save, laterMove, new Map([[scene, updated]]), [])!;
        expect(migrated.system.background).toBe(to);
        expect(migrated.continuation).toMatchObject({ nextIndex: target + 1, sourceFingerprint: sourceFingerprint(updated, []) });
        expect(migrated.rollback!.frames.map(frame => frame.payload.system.background)).toEqual([earlier, to, to]);
        expect(migrated.rollback!.frames.map(frame => frame.metadata)).toEqual(save.rollback!.frames.map(frame => frame.metadata));
        expect(save).toEqual(before);

        delete save.rollback;
        expect(migrateBackgroundSave(save, laterMove, new Map([[scene, updated]]), [])?.system.background).toBe(to);
    });

    it('rejects a carryover when the route replaces the moved background before going back', () => {
        const lead = { name: 'again', type: 'label' }, nav = { label: 'again', type: 'goto' };
        const replacement = { assetUrl: earlier, type: 'background' };
        const old = [lead, firstLine, historical[0], replacement, nav];
        const updated = [lead, firstLine, current[0], replacement, nav];
        const save = savePoints(point(1, from, old, 6));
        expect(() => migrateBackgroundSave(save, laterMove, new Map([[scene, updated]]), [])).toThrow(/no authored carryover route/u);
    });
});

describe('cross-scene background save migration', () => {
    const station = 'station';
    const laterMove: BackgroundAssetMove = { ...move, commandIndex: 2, version: 2 };
    const earlier = '/assets/bg/earlier.webp';
    const queued = { ...dialogue, lineId: 'queued', text: 'The train is here' };
    const set = { key: 'aboard', type: 'set', value: true };
    const route = { commands: [{ to: station, type: 'jump' }, queued, set], type: 'block' };
    const oldRoom = [dialogue, wait, historical[0], dialogue, route];
    const newRoom = [dialogue, wait, current[0], dialogue, route];
    const stationScript = [dialogue, { to: scene, type: 'jump' }];
    const project = new Map([[scene, newRoom], [station, stationScript]]);

    function atRoom(index: number): MaterializedRollbackFrame {
        const point = frame(index);
        point.continuation = {
            injectedCommands: [], nextIndex: index + 1,
            provenance: {
                injected: [], occurrence: index + 1, replay: authoredProvenance('scene', scene, [index]),
                runtime: oldRoom.map(() => 'original'), units: [{ identity: primaryIdentity, unit: { kind: 'scene', name: scene } }],
                version: 1,
            },
            replay: { command: dialogue, kind: 'dialogue' },
            runtimeScript: oldRoom.map((command, originalIndex) => ({ command, kind: 'original', originalIndex })),
            sourceFingerprint: sourceFingerprint(oldRoom, []),
        };
        return point;
    }

    function atStation(): MaterializedRollbackFrame {
        const point = atRoom(0);
        point.scene = station;
        point.metadata = { lineId: queued.lineId, scene: station, text: queued.text };
        point.continuation = {
            injectedCommands: [set], nextIndex: 0,
            provenance: {
                injected: [authoredProvenance('scene', scene, [4, 'commands', 2])], occurrence: 5,
                replay: authoredProvenance('scene', scene, [4, 'commands', 1]), runtime: stationScript.map(() => 'original'),
                units: [
                    { identity: primaryIdentity, unit: { kind: 'scene', name: station } },
                    { identity: canonicalContinuationJson(oldRoom), unit: { kind: 'scene', name: scene } },
                ],
                version: 1,
            },
            replay: { command: queued, kind: 'dialogue' },
            runtimeScript: stationScript.map((command, originalIndex) => ({ command, kind: 'original', originalIndex })),
            sourceFingerprint: sourceFingerprint(stationScript, []),
        };
        return point;
    }

    const migrate = (save: SaveState, scenes = project) => migrateBackgroundSave(save, laterMove, scenes, []);
    const foreignSave = (tail: boolean) => {
        const save = { ...savePoints(atStation(), [atRoom(3)]), sceneName: station };
        if (!tail) delete save.rollback;
        return save;
    };

    it('updates both identities of the moved scene in the rollback pool', () => {
        const save = foreignSave(true);
        const before = structuredClone(save);
        const migrated = migrate(save)!;
        const identity = canonicalContinuationJson(newRoom);
        expect(migrated.sceneName).toBe(station);
        expect(migrated.system.background).toBe(to);
        expect(migrated.continuation).toMatchObject({
            injectedCommands: [set], runtimeScript: save.continuation!.runtimeScript, sourceFingerprint: save.continuation!.sourceFingerprint,
        });
        expect(migrated.continuation!.provenance!.units[1].identity).toBe(identity);
        expect(migrated.rollback!.units.filter(entry => entry.unit.name === scene).map(entry => entry.identity)).toEqual([primaryIdentity, identity]);
        expect(migrated.rollback!.frames.map(frame => frame.payload.system.background)).toEqual([to, to]);
        expect(migrated.rollback!.sources[1]).toEqual(save.rollback!.sources[1]);
        expect(migrate(migrated)).toBeUndefined();
        expect(save).toEqual(before);
    });

    it('migrates only the dependency when a foreign save has a different background and no rollback', () => {
        const save = foreignSave(false);
        save.system.background = earlier;
        const migrated = migrate(save)!;
        expect(migrated.system.background).toBe(earlier);
        expect(migrated.continuation!.provenance!.units[1].identity).toBe(canonicalContinuationJson(newRoom));
    });

    it('rejects incorrect foreign scene content and a detached queued route', () => {
        const save = foreignSave(false);
        const edited = new Map(project).set(station, [...stationScript, wait]);
        expect(() => migrate(save, edited)).toThrow(/historical scene or macro content/u);
        save.continuation!.injectedCommands = [];
        save.continuation!.provenance!.injected = [];
        expect(() => migrate(save)).toThrow(/no authored carryover route/u);
    });

    it('refuses to carry the old image past an intervening replacement on a return route', () => {
        const save = savePoints(atRoom(0));
        expect(migrate(save)?.system.background).toBe(to);
        const overwritten = new Map(project).set(station, [{ assetUrl: earlier, type: 'background' }, ...stationScript]);
        expect(() => migrate(save, overwritten)).toThrow(/no authored carryover route/u);
    });
});

describe('historical background save migration', () => {
    it('updates only proven background fields and preserves ordered, pooled history and provenance', () => {
        const save = fixture(), before = structuredClone(save);
        const migrated = update(save)!;

        const expected = structuredClone(before);
        const newFingerprint = sourceFingerprint(current, macros);
        expected.continuation!.runtimeScript[0].command.assetUrl = to;
        expected.continuation!.sourceFingerprint = newFingerprint;
        expected.system.background = to;
        for (const source of expected.rollback!.sources) {
            source.runtimeScript[0].command.assetUrl = to;
            source.sourceFingerprint = newFingerprint;
        }
        for (const point of expected.rollback!.frames.slice(1)) point.payload.system.background = to;
        expect(migrated).toEqual(expected);
        expect(migrated.rollback?.frames.map(point => point.payload.state.ordinal)).toEqual([0, 1, 2]);
        expect(migrated.rollback?.sources).toHaveLength(2);
        expect(migrated.rollback?.units[0].identity).toBe(primaryIdentity);
        expect(save).toEqual(before);
        migrated.state.path = 'changed';
        migrated.rollback!.frames[0].payload.state.path = 'changed';
        expect(save).toEqual(before);
        expect(update(expected)).toBeUndefined();
    });

    it('migrates an otherwise proved primary save that had no rollback suffix', () => {
        const save = fixture(false);
        expect(update(save)).toMatchObject({ system: { background: to } });
        expect(update(save)).not.toHaveProperty('rollback');
    });

    it('leaves older saves without evidence of the move to normal restore', () => {
        const save = fixture(false);
        delete save.continuation;
        delete save.system.background;
        save.saveSchemaVersion = 2;
        expect(update(save)).toBeUndefined();
        expect(update({ ...save, sceneName: 'station' })).toBeUndefined();
    });

    it('refuses an affected legacy packet and a carried background in another scene', () => {
        const save = fixture(false);
        expect(() => update({ ...save, saveSchemaVersion: 2 })).toThrow(/schema 3/u);
        expect(() => update({ ...save, sceneName: 'station' })).toThrow(/outside its original scene/u);
    });

    it('refuses unrelated scene and macro edits', () => {
        const save = fixture(false);
        expect(() => update(save, [...current.slice(0, 2), { ...dialogue, text: 'New line' }])).toThrow(/historical scene or macro content/u);
        expect(() => update(save, current, [['pause', [{ ...wait, duration: 2 }]]])).toThrow(/historical scene or macro content/u);
    });

    it.each(['order', 'missing', 'different command', 'wrong provenance'] as const)('refuses an original layout with %s', kind => {
        const save = fixture(false), primary = save.continuation!;
        if (kind === 'order') [primary.runtimeScript[0], primary.runtimeScript[1]] = [primary.runtimeScript[1], primary.runtimeScript[0]];
        if (kind === 'missing') {
            primary.runtimeScript.pop();
            primary.provenance!.runtime.pop();
            primary.nextIndex--;
        }
        if (kind === 'different command') primary.runtimeScript[0].command.altText = 'Tampered';
        if (kind === 'wrong provenance') primary.provenance!.units[0].identity = canonicalContinuationJson(historical);
        expect(() => update(save)).toThrow(/historical (?:original commands|command provenance)/u);
    });

    it.each(['injected', 'replay', 'inserted'] as const)('refuses an old URL in an %s command', kind => {
        const save = fixture(false), primary = save.continuation!;
        const command = { assetUrl: from, type: 'background' };
        if (kind === 'injected') primary.injectedCommands[0] = command;
        if (kind === 'replay') primary.replay!.command = { ...dialogue, portraitUrl: from };
        if (kind === 'inserted') {
            primary.runtimeScript.push({ command, kind: 'injected' });
            primary.provenance!.runtime.push(unknownProvenance('runtime-insertion'));
        }
        expect(() => update(save)).toThrow(/injected or replay command|inserted runtime command/u);
    });

    it('refuses a different typed presentation resource with the same URL', () => {
        const save = fixture(false);
        save.system.dialogue = { portraitUrl: from, speaker: '', text: 'Last call' };
        expect(() => update(save)).toThrow(/another saved resource/u);
    });

    it('refuses an alias in a saved background without rewriting it', () => {
        const old = fixture(false), current = update(old)!;
        old.system.background = oldAlias;
        current.system.background = oldAlias;
        expect(() => update(old)).toThrow(/a saved background uses an alias/u);
        expect(saveUsesMovedBackground(current, move)).toBe(true);
        expect(() => update(current)).toThrow(/Cannot migrate saved background/u);
        expect(old.system.background).toBe(oldAlias);
        expect(current.system.background).toBe(oldAlias);
    });

    it('finds a typed alias in an earlier frame or a different resource on a current save', () => {
        const current = update(fixture())!;
        current.state.path = oldAlias;
        current.rollback!.frames[0].payload.state.path = oldAlias;
        expect(saveUsesMovedBackground(current, move)).toBe(false);

        current.rollback!.frames[0].payload.system.background = oldAlias;
        expect(saveUsesMovedBackground(current, move)).toBe(true);
        expect(() => update(current)).toThrow(/Cannot migrate saved background/u);

        delete current.rollback;
        current.system.dialogue = { portraitUrl: oldAlias, speaker: '', text: 'Last call' };
        expect(saveUsesMovedBackground(current, move)).toBe(true);
        expect(() => update(current)).toThrow(/Cannot migrate saved background/u);
    });

    it('refuses an old-path alias in command copies and authored macros', () => {
        const save = fixture(false);
        const aliasCommand = { assetUrl: oldAlias, type: 'background' };
        save.continuation!.injectedCommands[0] = aliasCommand;
        expect(() => update(save)).toThrow(/injected or replay command/u);
        expect(() => update(save, current, [['pause', [aliasCommand]]])).toThrow(/authored macro/u);
        expect(() => update(save, [...current, aliasCommand])).toThrow(/another authored field/u);
    });

    it('requires the primary cursor to pass the moved original after preceding runtime insertions', () => {
        const save = fixture(false), primary = save.continuation!;
        primary.runtimeScript.unshift({ command: wait, kind: 'injected' });
        primary.provenance!.runtime.unshift(unknownProvenance('runtime-insertion'));
        primary.nextIndex = 1;
        expect(() => update(save)).toThrow(/historical cursor has not passed/u);

        primary.nextIndex = 2;
        expect(update(save)?.system.background).toBe(to);
    });

    it('requires the same cursor proof in each rollback layout that uses the old background', () => {
        const save = fixture(), suffix = save.rollback!, point = suffix.frames[0];
        const source = suffix.sources[point.source];
        source.runtimeScript.unshift(source.runtimeScript.pop()!);
        const origins = point.continuation.provenance!.runtime;
        origins.unshift(origins.pop()!);
        point.continuation.nextIndex = 1;
        expect(update(save)?.rollback?.frames[0].payload.system.background).toBe('/assets/bg/other.webp');

        point.payload.system.background = from;
        const before = structuredClone(save);
        expect(() => update(save)).toThrow(/historical cursor has not passed/u);
        expect(save).toEqual(before);

        point.continuation.nextIndex = 2;
        expect(update(save)?.rollback?.frames[0].payload.system.background).toBe(to);
    });

    it('refuses a non-tail rollback frame with exhausted occurrence space', () => {
        const save = fixture();
        save.rollback!.frames[0].continuation.provenance!.occurrence = Number.MAX_SAFE_INTEGER;
        expect(() => update(save)).toThrow(/exhausted its occurrence space/u);
    });

    it('refuses a non-tail rollback frame without a presentation replay', () => {
        const save = fixture(), point = save.rollback!.frames[0].continuation;
        delete point.replay;
        delete point.provenance!.replay;
        expect(() => update(save)).toThrow(/lacks a historical presentation replay/u);
    });

    it.each(['detached tail', 'unverified source', 'other scene', 'missing provenance', 'malformed tail', 'discarded tail'] as const)('refuses rollback history with %s', kind => {
        const save = fixture(), tail = save.rollback!;
        if (kind === 'detached tail') tail.frames.at(-1)!.payload.state.ordinal = 20;
        if (kind === 'unverified source') tail.sources[0].sourceFingerprint = 'unverified';
        if (kind === 'other scene') {
            tail.sources[0].scene = 'station';
            tail.frames[0].metadata.scene = 'station';
        }
        if (kind === 'missing provenance') delete tail.frames[0].continuation.provenance;
        if (kind === 'malformed tail') tail.frames[0].source = -1;
        if (kind === 'discarded tail') {
            delete save.rollback;
            markDiscardedRollbackHistory(save);
        }
        const before = structuredClone(save);
        expect(() => update(save)).toThrow(/Cannot migrate saved background/u);
        expect(save).toEqual(before);
    });

    it('refuses historical rollback evidence paired with a current or unrelated primary', () => {
        const old = fixture(), migrated = update(old)!;
        const mixed = { ...migrated, rollback: old.rollback };
        expect(() => update(mixed)).toThrow(/does not match the historical save/u);
        expect(() => update({ ...mixed, sceneName: 'station' })).toThrow(/outside its original scene/u);
    });
});
