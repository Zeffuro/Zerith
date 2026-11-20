import { cloneBoundedJsonData } from '../../utils/boundedJsonData';

export type StoryAudioEntry = {
    cueGain?: number;
    duration?: number;
    gain: number;
    loop: boolean;
    paused: boolean;
    source: StoryAudioSource;
    start: number;
};
export type StoryAudioSnapshot = { bgm?: StoryAudioEntry; sfx: StoryAudioEntry[]; version: 1 };
export type StoryAudioSource = { cue: string; kind: 'cue'; sheet: string; source: string } | { kind: 'url'; url: string };

export function parseStoryAudioSnapshot(value: unknown): StoryAudioSnapshot {
    const data: unknown = cloneBoundedJsonData(value, { bytes: 512 * 1024, depth: 8, nodes: 2048 });
    if (!record(data) || !keys(data, ['bgm', 'sfx', 'version'], ['sfx', 'version']) || data.version !== 1 || !Array.isArray(data.sfx)
        || data.sfx.length + (Object.hasOwn(data, 'bgm') ? 1 : 0) > 64) throw new TypeError('Invalid story audio snapshot.');
    if (Object.hasOwn(data, 'bgm')) entry(data.bgm);
    for (const item of data.sfx) { entry(item); if (!(item as StoryAudioEntry).loop) throw new TypeError('Only looping SFX can be restored.'); }
    return data as StoryAudioSnapshot;
}

function entry(value: unknown): void {
    if (!record(value) || !keys(value, ['source', 'gain', 'loop', 'paused', 'start', 'duration', 'cueGain'], ['source', 'gain', 'loop', 'paused', 'start'])
        || typeof value.loop !== 'boolean' || typeof value.paused !== 'boolean' || (typeof value.gain !== 'number' || !Number.isFinite(value.gain)) || !nonnegative(value.start)
        || (Object.hasOwn(value, 'duration') && (!nonnegative(value.duration) || value.duration === 0 || !Number.isFinite(value.start + value.duration)))
        || (Object.hasOwn(value, 'cueGain') && (!nonnegative(value.cueGain) || !Number.isFinite(value.gain * value.cueGain)))) throw new TypeError('Invalid story audio entry.');
    const source = value.source;
    if (!record(source)) throw new TypeError('Invalid story audio source.');
    if (source.kind === 'url' && keys(source, ['kind', 'url']) && portable(source.url) && !Object.hasOwn(value, 'cueGain')) return;
    if (source.kind === 'cue' && keys(source, ['kind', 'sheet', 'cue', 'source']) && portable(source.sheet) && portable(source.source)
        && typeof source.cue === 'string' && source.cue.length > 0 && source.cue.length <= 512 && Object.hasOwn(value, 'cueGain')) return;
    throw new TypeError('A portable authored audio source is required.');
}
function keys(value: Record<string, unknown>, allowed: string[], required = allowed): boolean { return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.includes(key)); }
function nonnegative(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }
function portable(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || [...value].some(character => character === '\\' || character.codePointAt(0)! < 32 || character.codePointAt(0)! === 127)) return false;
    if (!/^[a-z][a-z0-9+.-]*:/iu.test(value)) return true;
    try { const url = new URL(value); return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname; } catch { return false; }
}
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
