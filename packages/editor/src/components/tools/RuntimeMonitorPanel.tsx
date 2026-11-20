import type { AudioInventory, Engine, EvidenceItem, Serializable } from '@zeffuro/zerith-core';
import type { CSSProperties } from 'react';

import { readAudioInventory } from '@zeffuro/zerith-core';
import { Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { editorTheme as t } from '../../theme/editorTheme';
import { AuthorTestControls } from './AuthorTestControls';
import { NarrativeInspector } from './NarrativeInspector';
import { ReadProgressPanel } from './ReadProgressPanel';
import { SourceDebugControls } from './SourceDebugControls';

type RuntimeSnapshot = {
    audioInventory: AudioInventory | undefined;
    background: string | undefined;
    bgmCommandUrl: string | undefined;
    bgmResolvedUrl: string | undefined;
    currentIndex: number;
    currentScene: string;
    dialogueSpeaker: string | undefined;
    dialogueText: string | undefined;
    isMuted: boolean;
    items: EvidenceItem[];
    persistent: Record<string, Serializable>;
    scriptLength: number;
    sprites: Record<string, unknown>;
    state: Record<string, Serializable>;
    volumes: {
        bgmVolume: number;
        masterVolume: number;
        sfxVolume: number;
        voiceVolume: number;
    };
    weather: Record<string, unknown>;
};

type TimelineEntry = {
    id: number;
    kind: TimelineKind;
    text: string;
    timestamp: number;
};

type TimelineKind = 'engine' | 'input' | 'scene' | 'state';

const MAX_TIMELINE_ENTRIES = 120;

export function RuntimeMonitorPanel() {
    const uiScale = useSettingsStore((state) => state.uiScale);
    const engine = useEngineBridgeStore((state) => state.engine);
    const [observation, setObservation] = useState<{ engine: Engine; snapshot: RuntimeSnapshot }>();
    const snapshot = observation?.engine === engine ? observation?.snapshot : undefined;
    const [timeline, setTimeline] = useState<TimelineEntry[]>([]);

    const signatureReference = useRef('');
    const timelineIdReference = useRef(0);
    const previousSnapshotReference = useRef<RuntimeSnapshot | undefined>(undefined);

    const appendTimeline = (kind: TimelineKind, text: string) => {
        timelineIdReference.current += 1;
        const nextEntry: TimelineEntry = {
            id: timelineIdReference.current,
            kind,
            text,
            timestamp: Date.now(),
        };
        setTimeline((previous) => {
            const next = [...previous, nextEntry];
            return next.length > MAX_TIMELINE_ENTRIES ? next.slice(next.length - MAX_TIMELINE_ENTRIES) : next;
        });
    };

    useEffect(() => {
        signatureReference.current = '';
        previousSnapshotReference.current = undefined;
        if (!engine) return;

        const pull = () => {
            const next: RuntimeSnapshot = {
                audioInventory: readAudioInventory(engine.audio),
                background: engine.stateManager.system.background,
                bgmCommandUrl: engine.stateManager.system.bgm,
                bgmResolvedUrl: engine.audio.currentBgmUrl,
                currentIndex: engine.currentIndex,
                currentScene: engine.currentSceneName,
                dialogueSpeaker: engine.stateManager.system.dialogue?.speaker,
                dialogueText: engine.stateManager.system.dialogue?.text,
                isMuted: engine.audio.muted,
                items: engine.items.getAll(),
                persistent: engine.stateManager.persistentState,
                scriptLength: engine.scenes.scriptLength,
                sprites: engine.stateManager.system.sprites,
                state: engine.stateManager.state,
                volumes: {
                    bgmVolume: engine.audio.bgmVolume,
                    masterVolume: engine.audio.masterVolume,
                    sfxVolume: engine.audio.sfxVolume,
                    voiceVolume: engine.audio.voiceVolume,
                },
                weather: engine.stateManager.system.weather,
            };

            const nextSignature = JSON.stringify(next);
            if (nextSignature === signatureReference.current) return;
            signatureReference.current = nextSignature;

            const previous = previousSnapshotReference.current;
            if (previous) {
                if (previous.currentScene !== next.currentScene) {
                    appendTimeline('scene', `Scene -> ${next.currentScene || '(none)'}`);
                }
                if (previous.background !== next.background) {
                    appendTimeline('engine', `Background -> ${next.background || '(none)'}`);
                }
                if (previous.bgmCommandUrl !== next.bgmCommandUrl || previous.bgmResolvedUrl !== next.bgmResolvedUrl) {
                    appendTimeline('engine', `BGM -> ${next.bgmCommandUrl || '(none)'} [${next.bgmResolvedUrl || 'resolved:none'}]`);
                }
                if (previous.items.length !== next.items.length) {
                    appendTimeline('state', `Inventory count -> ${next.items.length}`);
                }
                if (Object.keys(previous.state).length !== Object.keys(next.state).length) {
                    appendTimeline('state', `State keys -> ${Object.keys(next.state).length}`);
                }
            }

            previousSnapshotReference.current = next;
            setObservation({ engine, snapshot: next });
        };

        pull();
        const interval = globalThis.setInterval(pull, 150);
        return () => {
            globalThis.clearInterval(interval);
        };
    }, [engine]);

    useEffect(() => {
        if (!engine) return;

        const onSceneLoading = (sceneName: string) => appendTimeline('scene', `scene:loading ${sceneName}`);
        const onSceneLoaded = (sceneName: string) => appendTimeline('scene', `scene:loaded ${sceneName}`);
        const onInputNext = () => appendTimeline('input', 'input:next');
        const onInputConfirm = () => appendTimeline('input', 'input:confirm');
        const onInputSkip = () => appendTimeline('input', 'input:skip');
        const onPersistentChanged = (state: Record<string, Serializable>) =>
            appendTimeline('state', `persistent keys -> ${Object.keys(state).length}`);

        engine.events.on('scene:loading', onSceneLoading);
        engine.events.on('scene:loaded', onSceneLoaded);
        engine.events.on('input:next', onInputNext);
        engine.events.on('input:confirm', onInputConfirm);
        engine.events.on('input:skip', onInputSkip);
        engine.events.on('state:persistent_changed', onPersistentChanged);

        return () => {
            engine.events.off('scene:loading', onSceneLoading);
            engine.events.off('scene:loaded', onSceneLoaded);
            engine.events.off('input:next', onInputNext);
            engine.events.off('input:confirm', onInputConfirm);
            engine.events.off('input:skip', onInputSkip);
            engine.events.off('state:persistent_changed', onPersistentChanged);
        };
    }, [engine]);

    if (!engine || !snapshot) {
        return <div style={{ display: 'grid', gap: 10 * uiScale, padding: 12 * uiScale }}>
            <div style={{ color: t.text.faint, fontStyle: 'italic' }}>Game preview not running.</div>
            <ReadProgressPanel uiScale={uiScale} />
        </div>;
    }

    return (
        <div
            className="zerith-scrollbar"
            style={{
                background: t.bg.app,
                color: t.text.normal,
                display: 'flex',
                flexDirection: 'column',
                fontSize: `${11 * uiScale}px`,
                gap: `${10 * uiScale}px`,
                height: '100%',
                overflow: 'auto',
                padding: `${10 * uiScale}px`,
            }}
        >
            <SourceDebugControls engine={engine} uiScale={uiScale} />
            <NarrativeInspector engine={engine} uiScale={uiScale} />
            <AuthorTestControls engine={engine} uiScale={uiScale} />
            <ReadProgressPanel uiScale={uiScale} />
            <section style={sectionStyle(uiScale)}>
                <strong>Playback</strong>
                <InfoRow label="Scene" value={`${snapshot.currentScene || '(none)'} @ ${snapshot.currentIndex}/${snapshot.scriptLength}`} />
                <InfoRow label="Background" value={snapshot.background || '(none)'} />
                <InfoRow label="Dialogue" value={snapshot.dialogueText === undefined ? '(none)' : `${snapshot.dialogueSpeaker || 'Narrator'}: ${snapshot.dialogueText}`} />
                <InfoRow
                    label="Recent Dialogue"
                    value={
                        engine.history
                            .getRecent(3)
                            .map((entry) => `${entry.speaker}: ${entry.text}`)
                            .join(' | ') || '(none)'
                    }
                />
            </section>

            <section style={sectionStyle(uiScale)}>
                <strong>Audio</strong>
                <InfoRow label="BGM (command)" value={snapshot.bgmCommandUrl || '(none)'} />
                <InfoRow label="BGM (resolved)" value={snapshot.bgmResolvedUrl || '(none)'} />
                <InfoRow label="Muted" value={snapshot.isMuted ? 'Yes' : 'No'} />
                <InfoRow label="Volumes" value={`M:${snapshot.volumes.masterVolume} B:${snapshot.volumes.bgmVolume} S:${snapshot.volumes.sfxVolume} V:${snapshot.volumes.voiceVolume}`} />
                <ActiveAudio inventory={snapshot.audioInventory} />
            </section>

            <section style={sectionStyle(uiScale)}>
                <strong>World</strong>
                <InfoRow label="Items" value={String(snapshot.items.length)} />
                <InfoRow label="Sprites" value={String(Object.keys(snapshot.sprites).length)} />
                <InfoRow label="State Keys" value={String(Object.keys(snapshot.state).length)} />
                <InfoRow label="Persistent Keys" value={String(Object.keys(snapshot.persistent).length)} />
            </section>

            <section style={sectionStyle(uiScale)}>
                <div style={{ alignItems: 'center', display: 'flex' }}>
                    <strong>Event Timeline</strong>
                    <button
                        className="toolbar-btn"
                        onClick={() => setTimeline([])}
                        style={{ marginLeft: 'auto', padding: `${3 * uiScale}px ${6 * uiScale}px` }}
                        title="Clear timeline"
                    >
                        <Trash2 size={12 * uiScale} />
                    </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: `${4 * uiScale}px`, marginTop: `${6 * uiScale}px` }}>
                    {timeline.length === 0 ? (
                        <div style={{ color: t.text.faint, fontStyle: 'italic' }}>No events yet.</div>
                    ) : (
                        timeline
                            .toReversed()
                            .map((entry) => (
                                <div key={entry.id} style={{ display: 'grid', gap: 8, gridTemplateColumns: '72px 54px 1fr' }}>
                                    <span style={{ color: t.text.faint }}>{new Date(entry.timestamp).toLocaleTimeString()}</span>
                                    <span style={{ color: kindColor(entry.kind) }}>{entry.kind}</span>
                                    <span style={{ wordBreak: 'break-word' }}>{entry.text}</span>
                                </div>
                            ))
                    )}
                </div>
            </section>

            <section style={sectionStyle(uiScale)}>
                <strong>State (JSON)</strong>
                <CodeBlock uiScale={uiScale} value={JSON.stringify(snapshot.state, undefined, 2)} />
            </section>

            <section style={sectionStyle(uiScale)}>
                <strong>Sprites (JSON)</strong>
                <CodeBlock uiScale={uiScale} value={JSON.stringify(snapshot.sprites, undefined, 2)} />
            </section>
            <section style={sectionStyle(uiScale)}>
                <strong>Items (JSON)</strong>
                <CodeBlock uiScale={uiScale} value={JSON.stringify(snapshot.items, undefined, 2)} />
            </section>
            <section style={sectionStyle(uiScale)}>
                <strong>Effects (JSON)</strong>
                <CodeBlock uiScale={uiScale} value={JSON.stringify(snapshot.weather, undefined, 2)} />
            </section>
        </div>
    );
}

const audioChannelLabel = { bgm: 'Music', sfx: 'Sound effect', voice: 'Voice' };
const audioStateLabel = { loading: 'Loading', paused: 'Paused', playing: 'Playing' };

function ActiveAudio({ inventory }: { inventory: AudioInventory | undefined }) {
    return <section aria-label="Active audio">
        <strong>Active audio</strong>
        {inventory ? (inventory.rows.length === 0 && !inventory.truncated ? <div>No active audio.</div> :
            <ul style={{ display: 'grid', gap: 4, margin: '4px 0 0', overflowWrap: 'anywhere', paddingInlineStart: 18 }}>
                {inventory.rows.map(({ channel, characterId, loop, source, state }, index) => <li key={index}>
                    {audioChannelLabel[channel]} · {audioStateLabel[state]}{loop ? ' · Looping' : ''}{characterId ? ` · ${characterId}` : ''}
                    <div style={{ color: t.text.muted }}>
                        {source?.kind === 'url' ? source.url : (source?.kind === 'cue' ? `${source.sheet} · ${source.cue}` : 'Unknown source')}
                    </div>
                </li>)}
            </ul>) : <div>Audio inventory unavailable.</div>}
        {inventory?.truncated && <div>Active audio list was limited.</div>}
    </section>;
}

function CodeBlock({ uiScale, value }: { uiScale: number; value: string; }) {
    return (
        <pre
            style={{
                background: t.bg.input,
                border: `1px solid ${t.border.subtle}`,
                borderRadius: t.radius.sm,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                fontSize: `${11 * uiScale}px`,
                margin: `${6 * uiScale}px 0 0`,
                maxHeight: `${140 * uiScale}px`,
                overflow: 'auto',
                padding: `${8 * uiScale}px`,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
            }}
        >
            {value}
        </pre>
    );
}

function InfoRow({ label, value }: { label: string; value: string; }) {
    return (
        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: '140px 1fr' }}>
            <span style={{ color: t.text.muted }}>{label}</span>
            <span style={{ wordBreak: 'break-word' }}>{value}</span>
        </div>
    );
}

function kindColor(kind: TimelineKind): string {
    if (kind === 'scene') return '#60a5fa';
    if (kind === 'input') return '#fbbf24';
    if (kind === 'state') return '#4ade80';
    return '#d1d5db';
}

function sectionStyle(uiScale: number): CSSProperties {
    return {
        border: `1px solid ${t.border.subtle}`,
        borderRadius: t.radius.md,
        display: 'flex',
        flexDirection: 'column',
        gap: `${4 * uiScale}px`,
        padding: `${8 * uiScale}px`,
    };
}
