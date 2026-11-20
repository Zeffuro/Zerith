import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { DialogueRenderer } from '../../handlers/dialogue/DialogueRenderer';
import { DialogueHandler } from '../../handlers/DialogueHandler';
import { JumpHandler } from '../../handlers/JumpHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { SceneManager } from '../../managers/SceneManager';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';

async function fixture(scripts: Record<string, BaseCommand[]>, macros: Record<string, BaseCommand[]> = {}, start = Object.keys(scripts)[0]) {
    const events = new EventBus();
    const assets = createAssetManagerMock();
    const logger = createLoggerMock();
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadOwnedContent(scripts, macros);
    await scenes.jumpToScene(start);
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const progress = new ReadProgressManager();
    const state = createStateManagerMock();
    const history = new HistoryManager();
    const handler = new DialogueHandler(assets, {} as never, createAudioManagerMock(), createDisplayManagerMock(), events,
        flow, history, logger, state, { readNamespace: () => scenes.currentSceneName, readProgress: progress, typewriterSpeed: 0 });
    flow.registerHandlers([handler, new CallHandler(logger, scenes, flow), new JumpHandler(scenes)]);
    events.on('choice:shown', () => handler.setSkipMode(undefined));
    return { events, flow, handler, history, progress, scenes, state };
}

const line = (lineId: string, text = lineId): BaseCommand => ({ instant: true, lineId, speaker: '', text, type: 'dialogue' });


async function flush() { for (let index=0;index<100;index++) await Promise.resolve(); }
beforeEach(()=>{vi.useFakeTimers();vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));vi.stubGlobal('cancelAnimationFrame',vi.fn());vi.spyOn(DialogueRenderer.prototype,'createPromptBlinker').mockReturnValue({destroy:vi.fn()});});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('native authored read identity collisions',()=>{
 it('does not skip an unseen macro whose ID matches a revealed scene line',async()=>{
  const h=await fixture({intro:[line('shared','Scene shared'),{name:'conversation',type:'call'},line('stop','Stop')]},{conversation:[line('shared','Macro shared')]});
  const macro:unknown[]=[];h.events.on('flow:presentation_settled',context=>{if(context.provenance.origin.kind==='authored'&&context.provenance.origin.address.unit.kind==='macro')macro.push({executionScene:context.executionScene,mode:h.handler.getSkipMode(),origin:context.provenance.origin,read:h.handler.getReadSnapshot()});});
  try {
   h.flow.start();await flush();expect(h.state.system.dialogue?.text).toBe('Scene shared');expect(h.progress.hasReadAuthored({lineId:'shared',unit:{kind:'scene',name:'intro'}})).toBe(true);
   h.handler.setSkipMode('read');await flush();await vi.advanceTimersByTimeAsync(100);await flush();
   expect({current:h.state.system.dialogue?.text,macro}).toMatchObject({current:'Macro shared',macro:[{mode:undefined,read:{wasRead:false}}]});
  }finally{h.flow.destroy();}
 });
 it('keeps a queued macro tail authored identity distinct after jumping into B',async()=>{
  const h=await fixture({A:[{name:'conversation',type:'call'}],B:[line('shared','B shared'),line('stop','Stop')]},{conversation:[{to:'B',type:'jump'},line('shared','Macro tail')]},'B');
  const macro:unknown[]=[];h.events.on('flow:presentation_settled',context=>{if(context.provenance.origin.kind==='authored'&&context.provenance.origin.address.unit.kind==='macro')macro.push({executionScene:context.executionScene,mode:h.handler.getSkipMode(),origin:context.provenance.origin,read:h.handler.getReadSnapshot()});});
  try {
   h.flow.start();await flush();expect(h.progress.hasReadAuthored({lineId:'shared',unit:{kind:'scene',name:'B'}})).toBe(true);
   h.flow.resetHandlers();h.flow.stop();h.flow.reset();await h.scenes.jumpToScene('A');
   h.handler.setSkipMode('read');h.flow.start();await flush();await vi.advanceTimersByTimeAsync(100);await flush();
   expect(macro).toMatchObject([{executionScene:'B',mode:undefined,origin:{address:{unit:{kind:'macro',name:'conversation'}}},read:{wasRead:false}}]);
   expect(h.state.system.dialogue?.text).toBe('Macro tail');
  }finally{h.flow.destroy();}
 });
});

describe('native canonical read consumers', () => {
 it('preserves legacy observations without promoting them into authored reads', async () => {
  const h=await fixture({intro:[line('shared')]});
  try { h.progress.markRead('shared','intro'); h.flow.start(); await flush();
   expect(h.handler.getReadSnapshot()).toMatchObject({authoredReference:{lineId:'shared',unit:{kind:'scene',name:'intro'}},wasRead:false});
   expect(h.progress.getAll()).toEqual([{lineId:'shared',namespace:'intro'}]);
   expect(h.progress.getAllAuthored()).toEqual([{lineId:'shared',unit:{kind:'scene',name:'intro'}}]);
  } finally {h.flow.destroy();}
 });
 it('distinguishes a scene and macro with the same name and stable ID', async () => {
  const h=await fixture({same:[line('shared','Scene'),{name:'same',type:'call'}]},{same:[line('shared','Macro')]});
  try {h.flow.start();await flush();h.handler.setSkipMode('read');await flush();await vi.advanceTimersByTimeAsync(100);await flush();
   expect(h.state.system.dialogue?.text).toBe('Macro');expect(h.handler.getReadSnapshot()).toMatchObject({authoredReference:{unit:{kind:'macro',name:'same'}},wasRead:false});
   expect(h.handler.getSkipMode()).toBeUndefined();expect(h.progress.getAll()).toEqual([]);
  }finally{h.flow.destroy();}
 });
 it('does not skip duplicate same-unit IDs even when an authored marker already exists', async()=>{
  const h=await fixture({A:[line('dup','First'),line('dup','Second')]});
  try{h.progress.markReadAuthored({lineId:'dup',unit:{kind:'scene',name:'A'}});h.flow.start();await flush();h.handler.setSkipMode('read');await flush();
   expect(h.state.system.dialogue?.text).toBe('First');expect(h.handler.getReadSnapshot()?.authoredReference).toBeUndefined();expect(h.handler.getReadSnapshot()?.wasRead).toBe(false);
   await h.flow.playNext();await flush();expect(h.state.system.dialogue?.text).toBe('Second');expect(h.handler.getReadSnapshot()?.authoredReference).toBeUndefined();
  }finally{h.flow.destroy();}
 });
 it('ignores fake duplicate dialogue inside opaque command metadata',async()=>{
  const h=await fixture({A:[{...line('unique'),metadata:{commands:[line('unique')]}}]});
  try{h.flow.start();await flush();expect(h.handler.getReadSnapshot()?.authoredReference).toEqual({lineId:'unique',unit:{kind:'scene',name:'A'}});}
  finally{h.flow.destroy();}
 });
 it('keeps injected procedural dialogue untracked even when it copies an existing authored ID',async()=>{
  const h=await fixture({A:[line('unique','Authored')]});
  try{h.progress.markReadAuthored({lineId:'unique',unit:{kind:'scene',name:'A'}});h.flow.injectCommands([line('unique','Injected')]);h.flow.start();await flush();h.handler.setSkipMode('read');await flush();
   expect(h.state.system.dialogue?.text).toBe('Injected');expect(h.handler.getReadSnapshot()?.authoredReference).toBeUndefined();expect(h.handler.getReadSnapshot()?.wasRead).toBe(false);
   await h.flow.playNext();await flush();expect(h.handler.getReadSnapshot()?.wasRead).toBe(true);expect(h.state.system.dialogue?.text).toBe('Authored');
  }finally{h.flow.destroy();}
 });
 it('retains an exact4096-character authored name through actual history and checkpoint capture',async()=>{
  const name='  '+'長'.repeat(4092)+'  ',h=await fixture({[name]:[line('shared')]});
  try{h.flow.start();await flush();expect(h.handler.getReadSnapshot()?.authoredReference?.unit.name).toBe(name);
   expect(h.history.serialize()[0].readState).toEqual({lineId:'shared',unit:{kind:'scene',name},wasRead:false});
   expect(()=>h.flow.captureContinuationCheckpoint()).not.toThrow();
  }finally{h.flow.destroy();}
 });
});
