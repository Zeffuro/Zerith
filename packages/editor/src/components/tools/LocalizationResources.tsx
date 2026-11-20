import type { DialogueVoiceReference, LocaleResourceProfile } from '@zeffuro/zerith-core';

import { type ReactNode, type Ref, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { LocalizationSourceEntry } from './localizationSourceCatalog';

import { useAssetOptions } from '../../hooks/useAssetOptions';
import { saveLocalizationResources } from '../../services/localizationDrafts';
import { localizationEntryKey, ownLocalizationValue, parseLocalizationEntryKey } from '../../services/localizationRecords';
import { localizationSourceProblem, prepareLocalizationSources } from '../../services/localizationSourceBoundary';
import { useProjectStore } from '../../store/storeBootstrap';
import { editorTheme as t } from '../../theme/editorTheme';
import { actionButtonStyle, inputStyle, rowStyle } from './LocalizationPanelPresentation';
import { buildLocalizedVoice, isVoiceRecordingPath, isVoiceSource, localizedVoice, setLocalizedVoice, splitVoiceOption, voiceSourceKey } from './localizationResourceModel';
import { buildLocalizationSourceCatalog } from './localizationSourceCatalog';

export type VoiceEditRequest = { key: string };
type ResourceArea = 'font' | 'image' | 'voice';
type ResourceEdit = (prepare: () => LocaleResourceProfile, options?: { onSaved?: () => void; voiceSource?: LocalizationSourceEntry }) => void;

export function LocalizationResources({ catalog, locale, profile, request, sourceReady, uiScale }: {
    catalog: LocalizationSourceEntry[]; locale: string; profile?: LocaleResourceProfile; request?: VoiceEditRequest; sourceReady: boolean; uiScale: number;
}) {
    const [open, setOpen] = useState(false);
    const [voiceKey, setVoiceKey] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ area: ResourceArea; error?: boolean; text: string }>();
    const mounted = useRef(false);
    const locked = useRef(false);
    const voiceSelect = useRef<HTMLSelectElement>(null);

    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    useEffect(() => {
        if (!request) return;
        setVoiceKey(request.key);
        setOpen(true);
    }, [request]);
    useEffect(() => {
        if (request && open && voiceKey === request.key) voiceSelect.current?.focus();
    }, [open, request, voiceKey]);

    const edit = (area: ResourceArea): ResourceEdit => (prepare, { onSaved, voiceSource } = {}) => {
        if (locked.current) return;
        locked.current = true;
        setBusy(true);
        setMessage(undefined);
        void (async () => {
            try {
                if (voiceSource) prepareLocalizationSources();
                const sourceCurrent = voiceSource && captureVoiceSource(voiceSource);
                if (sourceCurrent?.() === false) throw new Error('The dialogue source changed. Select the line again.');
                await saveLocalizationResources(locale, profile, prepare(), () => mounted.current && sourceCurrent?.() !== false);
                if (mounted.current) {
                    onSaved?.();
                    setMessage({ area, text: `Saved resources for ${locale}.` });
                }
            } catch (error) {
                if (mounted.current) setMessage({ area, error: true, text: error instanceof Error ? error.message : 'Could not save locale resources.' });
            } finally {
                locked.current = false;
                if (mounted.current) setBusy(false);
            }
        })();
    };
    const feedback = (area: ResourceArea) => message?.area === area && <p role={message.error ? 'alert' : 'status'}
        style={{ color: message.error ? t.accent.red : t.text.normal, overflowWrap: 'anywhere' }}>{message.text}</p>;

    return <details onToggle={event => setOpen(event.currentTarget.open)} open={open} style={rowStyle(uiScale)}>
        <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Locale resources</summary>
        {open && <div style={{ display: 'grid', gap: 12 * uiScale, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 245px), 1fr))', marginTop: 8 * uiScale }}>
            <VoiceResources busy={busy} catalog={catalog} edit={edit('voice')} feedback={feedback('voice')} onVoiceChange={setVoiceKey} profile={profile}
                selectReference={voiceSelect} sourceReady={sourceReady} uiScale={uiScale} voiceKey={voiceKey} />
            <FontResources busy={busy} edit={edit('font')} feedback={feedback('font')} key={JSON.stringify(profile?.font)} profile={profile} uiScale={uiScale} />
            <ImageResources busy={busy} edit={edit('image')} feedback={feedback('image')} profile={profile} uiScale={uiScale} />
        </div>}
    </details>;
}

function FontResources({ busy, edit, feedback, profile, uiScale }: { busy: boolean; edit: ResourceEdit; feedback: ReactNode; profile?: LocaleResourceProfile; uiScale: number }) {
    const [path, setPath] = useState(profile?.font?.assetUrl ?? '');
    const [family, setFamily] = useState(profile?.font?.family ?? '');
    const { values } = useAssetOptions('font');
    return <ResourceGroup busy={busy} label="Font" uiScale={uiScale}>
        <ResourceAssetField assets={values} label="Locale font path" onChange={setPath} uiScale={uiScale} value={path} />
        <TextField label="Font family" onChange={setFamily} uiScale={uiScale} value={family} />
        <Actions disabled={!path.trim() || !family.trim()} name="font" onRemove={profile?.font && (() => edit(() => {
            const next = { ...profile }; delete next.font; return next;
        }))} onSave={() => edit(() => ({ ...profile, font: { ...profile?.font, assetUrl: path.trim(), family: family.trim() } }))} uiScale={uiScale} />
        {feedback}
    </ResourceGroup>;
}

function ImageFields({ initialPath, initialReplacement, onRemove, onSave, uiScale }: {
    initialPath: string; initialReplacement: string; onRemove?: () => void; onSave: (path: string, replacement: string) => void; uiScale: number;
}) {
    const [path, setPath] = useState(initialPath);
    const [replacement, setReplacement] = useState(initialReplacement);
    const { values } = useAssetOptions('bg');
    return <>
        <TextField label="Source image path" onChange={setPath} readOnly={Boolean(initialPath)} uiScale={uiScale} value={path} />
        <small style={{ color: t.text.muted }}>Use the source path as written in the story.</small>
        <ResourceAssetField assets={values} label="Replacement image path" onChange={setReplacement} uiScale={uiScale} value={replacement} />
        <Actions disabled={!path.trim() || !replacement.trim()} name="image" onRemove={onRemove}
            onSave={() => onSave(path.trim(), replacement.trim())} uiScale={uiScale} />
    </>;
}

function ImageResources({ busy, edit, feedback, profile, uiScale }: { busy: boolean; edit: ResourceEdit; feedback: ReactNode; profile?: LocaleResourceProfile; uiScale: number }) {
    const [selected, setSelected] = useState('');
    const sources = useMemo(() => Object.keys(profile?.images ?? {}).toSorted(), [profile?.images]);
    const replacement = ownLocalizationValue(profile?.images, selected);
    const source = replacement === undefined ? '' : selected;
    return <ResourceGroup busy={busy} label="Image replacements" uiScale={uiScale}>
        <label style={fieldStyle}>Image replacement
            <select onChange={event => setSelected(event.currentTarget.value)} style={inputStyle(uiScale)} value={source}>
                <option value="">Add image replacement</option>{sources.map(path => <option key={path} value={path}>{path}</option>)}
            </select>
        </label>
        <ImageFields initialPath={source} initialReplacement={replacement ?? ''} key={JSON.stringify([source, replacement])}
            onRemove={source ? () => edit(() => {
                const images = { ...profile?.images }; delete images[source]; return { ...profile, images };
            }) : undefined} onSave={(path, assetUrl) => edit(() => {
                if (!source && ownLocalizationValue(profile?.images, path) !== undefined) throw new Error('Select the existing image replacement to edit it.');
                return { ...profile, images: { ...profile?.images, [path]: assetUrl } };
            }, { onSaved: () => setSelected(path) })} uiScale={uiScale} />
        {feedback}
    </ResourceGroup>;
}

function VoiceFields({ current, onRemove, onSave, saveDisabled, uiScale }: {
    current?: DialogueVoiceReference; onRemove: () => void; onSave: (prepare: () => DialogueVoiceReference) => void; saveDisabled: boolean; uiScale: number;
}) {
    const attachment = typeof current === 'object' ? current : undefined;
    const [recording, setRecording] = useState(attachment?.assetUrl ?? (typeof current === 'string' ? current : ''));
    const [cue, setCue] = useState(attachment?.cue ?? '');
    const [advance, setAdvance] = useState<'' | 'continue' | 'stop'>(attachment?.onAdvance ?? '');
    const [volume, setVolume] = useState(attachment?.volume === undefined ? '' : String(attachment.volume));
    const { values } = useAssetOptions('voice');
    const changeRecording = (value: string) => {
        const option = splitVoiceOption(value);
        setRecording(option?.assetUrl ?? value);
        if (option) setCue(option.cue);
        else if (isVoiceRecordingPath(value)) setCue('');
    };
    return <>
        <ResourceAssetField assets={values} label="Voice recording path" onChange={changeRecording} uiScale={uiScale} value={recording} />
        <TextField label="Audiosheet cue" onChange={setCue} uiScale={uiScale} value={cue} />
        <label style={fieldStyle}>When advancing
            <select onChange={event => {
                const value = event.currentTarget.value;
                setAdvance(value === 'stop' || value === 'continue' ? value : '');
            }} style={inputStyle(uiScale)} value={advance}>
                <option value="">Default (stop)</option><option value="stop">Stop</option><option value="continue">Continue</option>
            </select>
        </label>
        <TextField label="Voice volume multiplier" onChange={setVolume} uiScale={uiScale} value={volume} />
        <Actions disabled={saveDisabled || !recording.trim()} name="voice" onRemove={current === undefined ? undefined : onRemove}
            onSave={() => onSave(() => buildLocalizedVoice(current, { advance, cue, recording, volume }))} uiScale={uiScale} />
    </>;
}

function VoiceResources({ busy, catalog, edit, feedback, onVoiceChange, profile, selectReference, sourceReady, uiScale, voiceKey }: {
    busy: boolean; catalog: LocalizationSourceEntry[]; edit: ResourceEdit; feedback: ReactNode; onVoiceChange: (key: string) => void; profile?: LocaleResourceProfile;
    selectReference: Ref<HTMLSelectElement>; sourceReady: boolean; uiScale: number; voiceKey: string;
}) {
    const sources = useMemo(() => new Map(catalog.filter(isVoiceSource).map(entry => [voiceSourceKey(entry), entry])), [catalog]);
    const choices = useMemo(() => [...new Set([...sources.keys(), ...Object.entries(profile?.voices ?? {}).flatMap(([namespace, lines]) =>
        Object.keys(lines).map(lineId => localizationEntryKey(namespace, lineId)))])].toSorted((left, right) => left.localeCompare(right)), [profile?.voices, sources]);
    const key = choices.includes(voiceKey) ? voiceKey : '';
    const source = sources.get(key);
    const current = key ? localizedVoice(profile, key) : undefined;

    return <ResourceGroup busy={busy} label="Voice recordings" uiScale={uiScale}>
        <label style={fieldStyle}>
            Dialogue for localized voice
            <select onChange={event => onVoiceChange(event.currentTarget.value)} ref={selectReference} style={inputStyle(uiScale)} value={key}>
                <option value="">{choices.length > 0 ? 'Select dialogue' : 'No dialogue with a stable line ID'}</option>
                {choices.map(choice => {
                    const [namespace, lineId] = parseLocalizationEntryKey(choice);
                    return <option key={choice} value={choice}>{namespace} · {lineId}{sources.has(choice) ? '' : ' (source unavailable)'}</option>;
                })}
            </select>
        </label>
        {source && <small style={{ color: t.text.muted, overflowWrap: 'anywhere' }}>{source.variants[0].text.slice(0, 240)}</small>}
        {key && <VoiceFields current={current} key={JSON.stringify([key, current])} onRemove={() => edit(() => setLocalizedVoice(profile, key))}
            onSave={prepare => { if (source && sourceReady) edit(() => setLocalizedVoice(profile, key, prepare()), { voiceSource: source }); }}
            saveDisabled={!source || !sourceReady} uiScale={uiScale} />}
        {!sourceReady && key && <small style={{ color: t.text.muted }}>Resolve source edits before assigning a recording.</small>}
        {feedback}
    </ResourceGroup>;
}

const fieldStyle = { display: 'grid', gap: 4, minWidth: 0 } as const;

function Actions({ disabled, name, onRemove, onSave, uiScale }: {
    disabled: boolean; name: 'font' | 'image' | 'voice'; onRemove?: () => void; onSave: () => void; uiScale: number;
}) {
    return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 * uiScale }}>
        <button className="toolbar-btn" disabled={disabled} onClick={onSave} style={actionButtonStyle(uiScale, disabled)} type="button">Save {name}</button>
        {onRemove && <button className="toolbar-btn" onClick={onRemove} style={actionButtonStyle(uiScale, false)} type="button">Remove {name}</button>}
    </div>;
}

function captureVoiceSource(source: LocalizationSourceEntry): () => boolean {
    const expected = JSON.stringify(source.variants);
    const key = voiceSourceKey(source);
    let previous: unknown[] = [];
    let matched = false;
    return () => {
        if (localizationSourceProblem()) return false;
        const { macros, manifest, sceneNamespaces, scenePaths, scenes } = useProjectStore.getState();
        const macroNamespaces = manifest?.localization?.macroNamespaces;
        const values = [macroNamespaces, macros, sceneNamespaces, scenePaths, scenes];
        if (values.some((value, index) => value !== previous[index])) {
            previous = values;
            const entry = buildLocalizationSourceCatalog({ macroNamespaces, macros, sceneNamespaces, scenePaths, scenes }).find(item => voiceSourceKey(item) === key);
            matched = !!entry && JSON.stringify(entry.variants) === expected;
        }
        return matched;
    };
}

function ResourceAssetField({ assets, label, onChange, uiScale, value }: {
    assets: string[]; label: string; onChange: (value: string) => void; uiScale: number; value: string;
}) {
    const id = useId();
    return <label style={fieldStyle}>{label}
        <input list={id} onChange={event => onChange(event.currentTarget.value)} style={inputStyle(uiScale)} value={value} />
        <datalist id={id}>{assets.slice(0, 200).map(path => <option key={path} value={path} />)}</datalist>
    </label>;
}

function ResourceGroup({ busy, children, label, uiScale }: { busy: boolean; children: ReactNode; label: string; uiScale: number }) {
    return <fieldset disabled={busy} style={{ alignContent: 'start', border: `1px solid ${t.border.subtle}`, display: 'grid', gap: 8 * uiScale, minWidth: 0 }}>
        <legend>{label}</legend>{children}
    </fieldset>;
}

function TextField({ label, onChange, readOnly, uiScale, value }: {
    label: string; onChange: (value: string) => void; readOnly?: boolean; uiScale: number; value: string;
}) {
    return <label style={fieldStyle}>{label}<input onChange={event => onChange(event.currentTarget.value)} readOnly={readOnly} style={inputStyle(uiScale)} value={value} /></label>;
}
