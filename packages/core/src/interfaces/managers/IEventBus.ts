import type { SaveState } from '../../managers/SaveManager';
import type { DialogueAnnouncement, ExecutionContext, Serializable } from '../../types';
import type { IBaseManager } from './IBaseManager';

export interface EngineEventMap {
    'checkpoint:changed': [];
    'choice:selected': [index: number, label: string];
    'choice:shown': [count: number];
    'flow:command': [sceneName: string, index: number];
    'flow:execution': [context: ExecutionContext];
    'flow:paused': [sceneName: string, index: number];
    'flow:presentation_settled': [context: ExecutionContext];
    'flow:resumed': [sceneName: string, index: number];
    'flow:scene_entered': [sceneName: string, index: number];
    'flow:skip_requested': [];
    'flow:stepped': [sceneName: string, index: number];
    'input:back': [];
    'input:choose': [index: number];
    'input:confirm': [];
    'input:load': [slot: number];
    'input:navigate': [NavigationDirection];
    'input:next': [];
    'input:rollback': [];
    'input:save': [slot: number];
    'input:skip': [];
    'input:start': [];
    'menu:toggle': [];
    'presentation:cleared': [];
    'presentation:description': [text: string, current: () => boolean];
    'presentation:dialogue': [announcement: DialogueAnnouncement, current: () => boolean];
    'scene:loaded': [sceneName: string];
    'scene:loading': [sceneName: string];
    'state:loaded': [saveData: SaveState];
    'state:persistent_changed': [persistentState: Record<string, Serializable>];
}

export interface IEventBus extends IBaseManager {
    destroy(): void;
    emit<K extends keyof EngineEventMap>(event: K, ...arguments_: EngineEventMap[K]): void;
    off<K extends keyof EngineEventMap>(event: K, listener: (...arguments_: EngineEventMap[K]) => void): void;
    on<K extends keyof EngineEventMap>(event: K, listener: (...arguments_: EngineEventMap[K]) => void): void;
    once<K extends keyof EngineEventMap>(event: K, listener: (...arguments_: EngineEventMap[K]) => void): void;
}

export type NavigationDirection = 'down' | 'left' | 'right' | 'up';


