import type { CharacterDefinition, DialogueCommand, DialoguePresentation, DialoguePresentationCue, DialoguePresentationEffect } from '@zeffuro/zerith-core';
import type { CSSProperties } from 'react';

import { MAX_DIALOGUE_CUE_OFFSET_MS, MAX_DIALOGUE_CUES } from '@zeffuro/zerith-core';
import { Plus, X } from 'lucide-react';
import { useId, useState } from 'react';

import { useAssetOptions } from '../../hooks/useAssetOptions';
import { useInspectorFieldEditor } from '../../hooks/useInspectorFieldEditor';
import { editorTheme as t } from '../../theme/editorTheme';
import { toolbarButtonStyle } from '../../theme/styleHelpers';
import {
    changeDialogueCueEffect,
    cueEffectLabels,
    cueOffset,
    matchDialogueSpeaker,
    orderDialogueCues,
    patchDialogueCueEffect,
    patchDialoguePresentation,
} from './dialoguePresentationInspectorModel';
import { FieldError } from './FieldError';
import { ColorPickerField } from './fields/ColorPickerField';

type FieldEditor = ReturnType<typeof useInspectorFieldEditor>;

const compactGrid: CSSProperties = {
    display: 'grid',
    gap: 8,
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 100px), 1fr))',
};
const stack: CSSProperties = { display: 'grid', gap: 8 };
const cameraFields = [
    { fallback: 0.5, key: 'xRatio', label: 'Focus X (0–1)', max: 1, min: 0, step: 0.01 },
    { fallback: 0.5, key: 'yRatio', label: 'Focus Y (0–1)', max: 1, min: 0, step: 0.01 },
    { fallback: 1, key: 'zoom', label: 'Zoom', max: 8, min: 1, step: 0.01 },
    { fallback: 350, key: 'duration', label: 'Travel each way (ms)', max: 60_000, min: 0, step: 1 },
    { fallback: 0, key: 'hold', label: 'Hold (ms)', max: 60_000, min: 0, step: 1 },
] as const;

export function DialoguePresentationInspector({
    characters,
    index,
    node,
}: {
    characters: Record<string, CharacterDefinition>;
    index?: null | number;
    node: DialogueCommand;
}) {
    const editor = useInspectorFieldEditor(index);
    const { getFieldErrors, getFieldInputStyle, handleChange, labelStyle, uiScale } = editor;
    const soundOptionsId = useId();
    const presentation = node.presentation;
    const cues = Array.isArray(presentation?.cues) ? presentation.cues : [];
    const [soundDraft, setSoundDraft] = useState<{ cue: DialoguePresentationCue; sourceIndex: number }>();
    const soundDraftIndex = soundDraft && cues[soundDraft.sourceIndex] === soundDraft.cue ? soundDraft.sourceIndex : undefined;
    const poseReferences = Object.entries(characters)
        .flatMap(([id, character]) => Object.keys(character.poses ?? {}).map(pose => `${id}.${pose}`))
        .toSorted();
    const speaker = matchDialogueSpeaker(characters, node.speaker);
    const animationNames = Object.keys(speaker?.animations ?? {}).toSorted();
    const talkAnimation = presentation?.talkAnimation;
    const updatePresentation = (patch: Partial<DialoguePresentation>) => {
        handleChange('presentation', patchDialoguePresentation(presentation, patch));
    };
    const updateCues = (next: DialoguePresentationCue[]) => {
        updatePresentation({ cues: next.length > 0 ? next : undefined });
    };
    const updateCue = (sourceIndex: number, patch: Partial<DialoguePresentationCue>) => {
        updateCues(cues.map((cue, index_) => index_ === sourceIndex
            ? { ...cue, at: cueOffset(cue), effect: cue?.effect ?? { type: 'flash' }, ...patch }
            : cue));
    };
    const canAdd = cues.length < MAX_DIALOGUE_CUES;

    return (
        <details style={{ background: t.bg.panel, border: `1px solid ${t.border.subtle}`, borderRadius: t.radius.sm }}>
            <summary style={{ color: t.text.primary, cursor: 'pointer', fontSize: `${12 * uiScale}px`, fontWeight: 600, padding: `${8 * uiScale}px` }}>
                Presentation timeline{cues.length > 0 && <span style={{ color: t.text.muted, fontWeight: 400, marginLeft: 6 }}>· {cues.length} {cues.length === 1 ? 'cue' : 'cues'}</span>}
            </summary>
            <div style={{ ...stack, padding: `0 ${8 * uiScale}px ${8 * uiScale}px` }}>
                <div style={compactGrid}>
                    {([
                        ['startPose', 'Start pose'],
                        ['endPose', 'End pose'],
                    ] as const).map(([key, label]) => {
                        const field = `presentation.${key}`;
                        const selected = typeof presentation?.[key] === 'string' ? presentation[key] : '';
                        const fallback = key === 'startPose' ? node.expressionRef : undefined;
                        return (
                            <div key={key} style={{ minWidth: 0 }}>
                                <label style={labelStyle}>
                                    {label}
                                    <select
                                        onChange={event => updatePresentation({ [key]: event.target.value || undefined })}
                                        style={getFieldInputStyle(field)}
                                        value={selected}
                                    >
                                        <option value="">{fallback ? `Use expression (${fallback})` : 'Unchanged'}</option>
                                        {selected && !poseReferences.includes(selected) && <option value={selected}>{selected} (unavailable)</option>}
                                        {poseReferences.map(pose => <option key={pose} value={pose}>{pose}</option>)}
                                    </select>
                                </label>
                                <FieldError errors={getFieldErrors(field)} />
                            </div>
                        );
                    })}
                </div>
                <div style={{ minWidth: 0 }}>
                    <label style={labelStyle}>
                        Talk animation
                        <select
                            onChange={event => {
                                const value = event.target.value;
                                updatePresentation({ talkAnimation: value === 'default' ? undefined : (value === 'off' ? false : value.slice('animation:'.length)) });
                            }}
                            style={getFieldInputStyle('presentation.talkAnimation')}
                            value={typeof talkAnimation === 'string' ? `animation:${talkAnimation}` : (talkAnimation === false ? 'off' : 'default')}
                        >
                            <option value="default">Character default{speaker?.talkAnimation ? ` (${speaker.talkAnimation})` : ''}</option>
                            <option value="off">Off</option>
                            {typeof talkAnimation === 'string' && !animationNames.includes(talkAnimation) && (
                                <option value={`animation:${talkAnimation}`}>{talkAnimation} (unavailable)</option>
                            )}
                            {animationNames.map(name => <option key={name} value={`animation:${name}`}>{name}</option>)}
                        </select>
                    </label>
                    <FieldError errors={getFieldErrors('presentation.talkAnimation')} />
                </div>

                <div style={{ color: t.text.muted, fontSize: `${11 * uiScale}px` }}>Cue times are relative to the start of text reveal.</div>
                {orderDialogueCues(cues).map(({ cue, index: sourceIndex }, position) => {
                    const field = `presentation.cues.${sourceIndex}`;
                    const number = position + 1;
                    const effect = cue?.effect;
                    return (
                        <fieldset key={sourceIndex} style={{ ...stack, border: `1px solid ${t.border.subtle}`, borderRadius: t.radius.sm, margin: 0, minWidth: 0, padding: `${6 * uiScale}px` }}>
                            <legend style={{ color: t.text.normal, fontSize: `${11 * uiScale}px` }}>{`Cue ${number}`}</legend>
                            <div style={{ ...compactGrid, alignItems: 'end' }}>
                                <CueNumberField editor={editor} field={`${field}.at`} label="At (ms)" max={MAX_DIALOGUE_CUE_OFFSET_MS} min={0}
                                    onChange={at => updateCue(sourceIndex, { at: Math.trunc(at ?? 0) })}
                                    value={cueOffset(cue)}
                                />
                                <label style={{ ...labelStyle, marginBottom: 0, minWidth: 0 }}>
                                    Effect
                                    <select
                                        onChange={event => {
                                            const type = event.target.value as DialoguePresentationEffect['type'];
                                            if (type === 'sfx') {
                                                setSoundDraft({ cue, sourceIndex });
                                                return;
                                            }
                                            setSoundDraft(undefined);
                                            if (effect?.type !== type) updateCue(sourceIndex, { effect: changeDialogueCueEffect(effect, { type }) });
                                        }}
                                        style={getFieldInputStyle(`${field}.effect.type`)}
                                        value={soundDraftIndex === sourceIndex ? 'sfx' : (effect?.type && Object.hasOwn(cueEffectLabels, effect.type) ? effect.type : '')}
                                    >
                                        <option disabled value="">Select effect</option>
                                        {Object.entries(cueEffectLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                                    </select>
                                </label>
                                <button
                                    aria-label={`Remove cue ${number}`}
                                    className="toolbar-btn"
                                    onClick={() => updateCues(cues.filter((_cue, index_) => index_ !== sourceIndex))}
                                    style={{ ...toolbarButtonStyle(uiScale), justifySelf: 'end', paddingInline: `${6 * uiScale}px` }}
                                    type="button"
                                >
                                    <X aria-hidden="true" size={14 * uiScale} />
                                </button>
                            </div>
                            <FieldError errors={getFieldErrors(field)} />
                            <FieldError errors={getFieldErrors(`${field}.effect`)} />
                            <FieldError errors={getFieldErrors(`${field}.effect.type`)} />
                            {soundDraftIndex === sourceIndex && (
                                <SoundCueAssetField
                                    assetUrl=""
                                    editor={editor}
                                    field={`${field}.effect.assetUrl`}
                                    key="sound-draft"
                                    onCommit={assetUrl => {
                                        setSoundDraft(undefined);
                                        updateCue(sourceIndex, { effect: changeDialogueCueEffect(effect, { assetUrl, type: 'sfx' }) });
                                    }}
                                    soundOptionsId={soundOptionsId}
                                />
                            )}
                            {soundDraftIndex !== sourceIndex && effect && (
                                <CueEffectFields editor={editor} effect={effect} field={`${field}.effect`}
                                    onChange={patch => updateCue(sourceIndex, { effect: patchDialogueCueEffect(effect, patch) })}
                                    soundOptionsId={soundOptionsId}
                                />
                            )}
                        </fieldset>
                    );
                })}
                {(soundDraftIndex !== undefined || cues.some(cue => cue?.effect?.type === 'sfx')) && <CueSoundOptions id={soundOptionsId} />}
                <FieldError errors={getFieldErrors('presentation.cues')} />
                <FieldError errors={getFieldErrors('presentation')} />
                <button
                    className="toolbar-btn"
                    disabled={!canAdd}
                    onClick={() => updateCues([...cues, { at: 0, effect: { type: 'flash' } }])}
                    style={{ ...toolbarButtonStyle(uiScale, !canAdd), justifySelf: 'start' }}
                    title={canAdd ? undefined : `A line can have up to ${MAX_DIALOGUE_CUES} cues`}
                    type="button"
                >
                    <Plus aria-hidden="true" size={14 * uiScale} /> Add cue
                </button>
            </div>
        </details>
    );
}

function CueEffectFields({
    editor,
    effect,
    field,
    onChange,
    soundOptionsId,
}: {
    editor: FieldEditor;
    effect: DialoguePresentationEffect;
    field: string;
    onChange: (patch: Partial<DialoguePresentationEffect>) => void;
    soundOptionsId: string;
}) {
    const { getFieldErrors, getFieldInputStyle, labelStyle, uiScale } = editor;
    switch (effect.type) {
        case 'camera': {
            return (
                <div style={compactGrid}>
                    {cameraFields.map(({ fallback, key, label, max, min, step }) => (
                        <CueNumberField editor={editor} field={`${field}.${key}`} key={key} label={label} max={max} min={min}
                            onChange={value => onChange({ [key]: value })} placeholder={fallback} step={step}
                            value={effect[key]}
                        />
                    ))}
                    <div style={{ minWidth: 0 }}>
                        <label style={labelStyle}>
                            Motion
                            <select
                                onChange={event => onChange({ motion: event.target.value === 'linear' ? 'linear' : 'ease' })}
                                style={getFieldInputStyle(`${field}.motion`)}
                                value={effect.motion ?? 'ease'}
                            >
                                <option value="ease">Ease in and out</option>
                                <option value="linear">Linear</option>
                            </select>
                        </label>
                        <FieldError errors={getFieldErrors(`${field}.motion`)} />
                    </div>
                </div>
            );
        }
        case 'flash': {
            return (
                <div style={stack}>
                    <div aria-label="Color" role="group">
                        <div style={labelStyle}>Color</div>
                        <ColorPickerField inputStyle={getFieldInputStyle(`${field}.color`)}
                            onChange={(_hex, color) => onChange({ color })} uiScale={uiScale}
                            value={effect.color ?? 0xFF_FF_FF}
                        />
                        <FieldError errors={getFieldErrors(`${field}.color`)} />
                    </div>
                    <CueNumberField editor={editor} field={`${field}.duration`} label="Duration (ms)" max={60_000} min={0}
                        onChange={duration => onChange({ duration })} placeholder={200} value={effect.duration}
                    />
                </div>
            );
        }
        case 'sfx': {
            return (
                <div style={stack}>
                    <SoundCueAssetField
                        assetUrl={effect.assetUrl ?? ''}
                        editor={editor}
                        field={`${field}.assetUrl`}
                        onCommit={assetUrl => onChange({ assetUrl })}
                        soundOptionsId={soundOptionsId}
                    />
                    <CueNumberField editor={editor} field={`${field}.volume`} label="Volume (0–1)" max={1} min={0}
                        onChange={volume => onChange({ volume })} placeholder={0.8} step={0.1} value={effect.volume}
                    />
                </div>
            );
        }
        case 'shake': {
            return (
                <div style={compactGrid}>
                    <CueNumberField editor={editor} field={`${field}.duration`} label="Duration (ms)" max={60_000} min={0}
                        onChange={duration => onChange({ duration })} placeholder={500} value={effect.duration}
                    />
                    <CueNumberField editor={editor} field={`${field}.intensity`} label="Intensity" max={100} min={0}
                        onChange={intensity => onChange({ intensity })} placeholder={10} value={effect.intensity}
                    />
                </div>
            );
        }
    }
}

function CueNumberField({
    editor,
    field,
    label,
    max,
    min,
    onChange,
    placeholder,
    step = 1,
    value,
}: {
    editor: FieldEditor;
    field: string;
    label: string;
    max?: number;
    min: number;
    onChange: (value: number | undefined) => void;
    placeholder?: number;
    step?: number;
    value?: number;
}) {
    const { getFieldErrors, getFieldInputStyle, labelStyle } = editor;
    return (
        <div style={{ minWidth: 0 }}>
            <label style={{ ...labelStyle, marginBottom: 0 }}>
                {label}
                <input
                    max={max}
                    min={min}
                    onChange={event => {
                        const number = event.target.valueAsNumber;
                        onChange(Number.isFinite(number) ? Math.max(min, Math.min(max ?? Number.POSITIVE_INFINITY, number)) : undefined);
                    }}
                    placeholder={placeholder === undefined ? undefined : String(placeholder)}
                    step={step}
                    style={getFieldInputStyle(field)}
                    type="number"
                    value={value ?? ''}
                />
            </label>
            <FieldError errors={getFieldErrors(field)} />
        </div>
    );
}

function CueSoundOptions({ id }: { id: string }) {
    const { assets } = useAssetOptions('sfx');
    return (
        <datalist id={id}>
            {assets.slice(0, 200).map(asset => <option key={asset.value} value={asset.value} />)}
        </datalist>
    );
}

function SoundCueAssetField({
    assetUrl,
    editor,
    field,
    onCommit,
    soundOptionsId,
}: {
    assetUrl: string;
    editor: FieldEditor;
    field: string;
    onCommit: (assetUrl: string) => void;
    soundOptionsId: string;
}) {
    const { getFieldErrors, getFieldInputStyle, labelStyle } = editor;
    return (
        <div style={{ minWidth: 0 }}>
            <label style={labelStyle}>
                Sound asset
                <input
                    defaultValue={assetUrl}
                    key={assetUrl}
                    list={soundOptionsId}
                    onBlur={event => {
                        const value = event.target.value.trim();
                        event.target.value = assetUrl;
                        if (value && value !== assetUrl) onCommit(value);
                    }}
                    onKeyDown={event => {
                        if (event.key === 'Enter') {
                            event.preventDefault();
                            event.currentTarget.blur();
                        }
                    }}
                    placeholder="/assets/sfx/sound.ogg"
                    style={getFieldInputStyle(field)}
                    type="text"
                />
            </label>
            <FieldError errors={getFieldErrors(field)} />
        </div>
    );
}
