import { expect, it, vi } from 'vitest';

import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';
import type { BaseCommand, ExecutionContext } from '../../types';

import { holdNativeExecutionEntry, isNativeExecutionEntryHoldCurrent } from '../../runtime/executionEntryHold';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

async function fixture(script: BaseCommand[] = [{ duration: 0, type: 'wait' }]) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const seen: ExecutionContext[] = [];
    flow.registerHandler({ autoNext: true, execute: (_command, context) => { if (context) seen.push(context); }, type: 'wait' });
    return { events, flow, logger, scenes, seen };
}
async function settle() { for (let index = 0; index < 80; index++) await Promise.resolve(); }

it('holds the exact pre-entry context and closes admission before the handler', async () => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined; let selected: ExecutionContext | undefined;
    h.events.on('flow:execution', context => { selected = context; lease = h.flow.holdExecutionEntry(context); });
    try {
        h.flow.start(); await settle();
        expect(lease?.current()).toBe(true); expect(h.seen).toEqual([]); expect(h.flow.isBusy).toBe(true);
        expect(h.flow.currentPresentationContext).toBeUndefined(); expect(() => h.flow.captureContinuationCheckpoint()).toThrow();
        expect(holdNativeExecutionEntry(h.flow, selected!)).toBeUndefined();
        lease!.release(); await settle();
        expect(h.seen).toEqual([selected]); expect(lease?.current()).toBe(false);
        expect(holdNativeExecutionEntry(h.flow, selected!)).toBeUndefined(); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); }
});

it('authenticates native flow/context/lease identity without structural fallback', async () => {
    const h = await fixture(), other = await fixture(); let lease: ExecutionEntryHold | undefined;
    h.events.on('flow:execution', context => {
        const get = vi.fn(() => ({ current: () => true, release() {} }));
        const foreign = Object.defineProperty({}, 'holdExecutionEntry', { get });
        expect(holdNativeExecutionEntry(foreign, context)).toBeUndefined(); expect(get).not.toHaveBeenCalled();
        expect(holdNativeExecutionEntry(h.flow, { ...context })).toBeUndefined();
        expect(holdNativeExecutionEntry(other.flow, context)).toBeUndefined();
        expect(holdNativeExecutionEntry({ holdExecutionEntry: () => ({ current: () => true, release() {} }) }, context)).toBeUndefined();
        lease = holdNativeExecutionEntry(h.flow, context);
        expect(isNativeExecutionEntryHoldCurrent(lease!, h.flow, context)).toBe(true);
        expect(isNativeExecutionEntryHoldCurrent({ ...lease }, h.flow, context)).toBe(false);
        expect(isNativeExecutionEntryHoldCurrent(lease!, other.flow, context)).toBe(false);
        expect(isNativeExecutionEntryHoldCurrent(lease!, h.flow, { ...context })).toBe(false);
    });
    try { h.flow.start(); await settle(); lease!.release(); await settle(); expect(h.seen).toHaveLength(1); }
    finally { h.flow.destroy(); other.flow.destroy(); }
});

it.each(['pause', 'foreign', 'both'] as const)('entry release preserves %s ownership', async mode => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined; let foreign: (() => void) | undefined;
    h.events.on('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle();
        if (mode !== 'foreign') h.flow.pause();
        if (mode !== 'pause') foreign = h.flow.acquireSuspension();
        lease!.release(); await settle(); expect(h.seen).toHaveLength(0);
        if (mode === 'both') { h.flow.resume(); await settle(); expect(h.seen).toHaveLength(0); }
        foreign?.(); if (mode === 'pause') h.flow.resume(); await settle();
        expect(h.seen).toHaveLength(1); expect(lease?.current()).toBe(false);
    } finally { foreign?.(); h.flow.destroy(); }
});

it('composes leases and bounds acquisition without changing legacy unheld event pause', async () => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = [];
    h.events.on('flow:execution', context => {
        for (let index = 0; index < 64; index++) leases.push(holdNativeExecutionEntry(h.flow, context)!);
        expect(holdNativeExecutionEntry(h.flow, context)).toBeUndefined();
    });
    try {
        h.flow.start(); await settle(); for (const lease of leases.slice(0, -1)) lease.release();
        await settle(); expect(h.seen).toHaveLength(0); leases.at(-1)!.release(); await settle(); expect(h.seen).toHaveLength(1);
        for (const lease of leases) { lease.release(); expect(lease.current()).toBe(false); }
    } finally { h.flow.destroy(); }
    const legacy = await fixture(); legacy.events.on('flow:execution', () => { legacy.flow.pause(); });
    try { legacy.flow.start(); await settle(); expect(legacy.seen).toHaveLength(1); expect(legacy.flow.isPaused).toBe(true); }
    finally { legacy.flow.destroy(); }
});

it('does not wait forever on a foreign suspension after source retirement', async () => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined;
    const observe = (context: ExecutionContext) => { lease = holdNativeExecutionEntry(h.flow, context); };
    h.events.on('flow:execution', observe);
    let foreign: (() => void) | undefined;
    try {
        h.flow.start(); await settle(); foreign = h.flow.acquireSuspension(); lease!.release(); await settle();
        h.scenes.addScene('A', [{ duration: 1, type: 'wait' }]); await settle();
        expect(h.flow.isBusy).toBe(false); expect(h.seen).toHaveLength(0); expect(h.flow.isStarted).toBe(true);
        h.flow.stop(); await h.scenes.jumpToScene('A'); h.events.off('flow:execution', observe); h.flow.start(); await settle();
        expect(h.seen).toHaveLength(0); foreign(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { foreign?.(); h.flow.destroy(); }
});

it('respects a manual pause installed after synchronous lease release inside the entry event', async () => {
    const h = await fixture();
    h.events.once('flow:execution', context => { const lease = holdNativeExecutionEntry(h.flow, context)!; lease.release(); h.flow.pause(); });
    try {
        h.flow.start(); await settle(); expect(h.seen).toHaveLength(0); expect(h.flow.isPaused).toBe(true);
        h.flow.resume(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { h.flow.destroy(); }
});

it('uses captured native waiters even if an observer replaces the global Promise constructor', async () => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined; const foreign = vi.fn(() => { throw new Error('foreign executor'); });
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); vi.stubGlobal('Promise', foreign); });
    try {
        h.flow.start(); expect(foreign).not.toHaveBeenCalled(); expect(lease?.current()).toBe(true);
        vi.unstubAllGlobals(); lease!.release(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); h.flow.destroy(); }
});

it('does not retire held entries for source reads or a missing-handler no-op', async () => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined;
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle(); const catalog = h.scenes.getOwnedContent()!;
        expect(catalog.read({ kind: 'scene', name: 'A' })).toHaveLength(1); expect(catalog.entries('macro')).toEqual([]);
        expect(h.scenes.hasScene('A')).toBe(true); expect(h.scenes.getTemplate('M')).toBeUndefined();
        expect(h.flow.getHandler('wait')).toBeDefined(); void h.flow.unregisterHandler('absent');
        expect(lease?.current()).toBe(true); lease!.release(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { h.flow.destroy(); }
});
