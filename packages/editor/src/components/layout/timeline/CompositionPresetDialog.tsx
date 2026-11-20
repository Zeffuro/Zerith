import { type CSSProperties, type FormEvent, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useAssetOptions } from '../../../hooks/useAssetOptions';
import { useBackdropDismissal } from '../../../hooks/useBackdropDismissal';
import { useDialogFocusTrap } from '../../../hooks/useDialogFocusTrap';
import { buildCompositionPreset, type CompositionField, compositionPresets } from '../../../services/compositionPresets';
import { useProjectStore } from '../../../store/storeBootstrap';
import { useEditorStore } from '../../../store/useEditorStore';
import { editorTheme as t } from '../../../theme/editorTheme';
import { styles } from '../../../theme/styleHelpers';

type FieldProperties = { field: CompositionField; onChange: (value: string) => void; style: CSSProperties; value: string };
type Properties = { file: string; generation: number; onClose: () => void; uiScale: number };

export function CompositionPresetDialog({ file, generation, onClose, uiScale }: Properties) {
    const entries = useProjectStore(state => state.macroEntries);
    const characters = useProjectStore(state => state.characters);
    const [presetId, setPresetId] = useState(compositionPresets[0].id);
    const [values, setValues] = useState<Record<string, string>>({});
    const [customName, setCustomName] = useState<string>();
    const [error, setError] = useState<string>();
    const dialogReference = useRef<HTMLFormElement>(null);
    const titleId = useId();
    const backdropDismissal = useBackdropDismissal(onClose);
    useDialogFocusTrap({ containerReference: dialogReference, onEscape: onClose });

    const preset = compositionPresets.find(candidate => candidate.id === presetId) ?? compositionPresets[0];
    const name = customName ?? availableName(preset.id.replaceAll('-', '_'), entries.map(entry => entry.name));
    const characterOptions = Object.entries(characters)
        .map(([id, definition]) => ({ label: definition.displayName || id, value: id }))
        .toSorted((a, b) => a.label.localeCompare(b.label));
    const poseNames = Object.keys(characters[values.character]?.poses ?? {}).toSorted();
    const inputStyle: CSSProperties = { ...styles.input(uiScale), boxSizing: 'border-box', minWidth: 0, outline: undefined };
    const submit = (event: FormEvent) => {
        event.preventDefault();
        const project = useProjectStore.getState();
        if (!project.editingAllMacrosFile || project.activeFile !== file || project.projectGeneration !== generation) {
            setError('The macro document changed. Reopen Composition presets in the active document.');
            return;
        }
        const macroName = name.trim();
        if (!macroName || macroName.startsWith('$') || macroName === '__proto__') {
            setError('Enter a macro name that is neither blank nor reserved.');
            return;
        }
        if (project.macroEntries.some(entry => entry.name === macroName)) {
            setError('A macro with this name already exists.');
            return;
        }
        const result = buildCompositionPreset(preset.id, values);
        if (result.error !== undefined) {
            setError(result.error);
            return;
        }
        if (preset.id === 'cut-in' && Object.keys(project.characters).some(id => id.toLowerCase() === values.spriteId?.trim().toLowerCase())) {
            setError('Use a cut-in sprite ID that differs from every character ID.');
            return;
        }
        const characterId = values.character;
        if (characterId) {
            const poses = project.characters[characterId]?.poses;
            const missing = [values.pose, values.restorePose].find(pose => pose?.trim() && !Object.hasOwn(poses ?? {}, pose.trim()));
            if (missing) {
                setError(`Pose "${missing.trim()}" is unavailable for ${characterId}.`);
                return;
            }
        }

        const path = [project.macroEntries.length];
        project.setMacroEntries([...project.macroEntries, { commands: result.commands, name: macroName }]);
        const editor = useEditorStore.getState();
        editor.setSelectedNodePaths([path]);
        editor.setSelectionAnchorPath(path);
        onClose();
    };

    return createPortal(
        <div {...backdropDismissal} style={backdropStyle}>
            <form
                aria-labelledby={titleId}
                aria-modal="true"
                className="zerith-scrollbar"
                noValidate
                onKeyDown={event => event.stopPropagation()}
                onSubmit={submit}
                ref={dialogReference}
                role="dialog"
                style={{
                    ...styles.popup(uiScale),
                    boxSizing: 'border-box',
                    color: t.text.primary,
                    display: 'grid',
                    fontSize: `${13 * uiScale}px`,
                    gap: 12,
                    maxHeight: 'calc(100dvh - 24px)',
                    overflowY: 'auto',
                    padding: '16px',
                    width: 'min(500px, calc(100vw - 24px))',
                }}
            >
                <h2 id={titleId} style={{ fontSize: '1.2em', margin: 0 }}>Composition presets</h2>
                <label style={fieldStyle}>
                    <span>Preset</span>
                    <select onChange={event => { setPresetId(event.target.value); setValues({}); setError(undefined); }} style={inputStyle} value={preset.id}>
                        {compositionPresets.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
                    </select>
                </label>
                <p style={{ color: t.text.muted, margin: 0 }}>{preset.description}</p>
                <label style={fieldStyle}>
                    <span>Macro name</span>
                    <input onChange={event => { setCustomName(event.target.value); setError(undefined); }} required style={inputStyle} value={name} />
                </label>
                {preset.fields.map(field => (
                    <label key={field.key} style={fieldStyle}>
                        <span>{field.label}</span>
                        <PresetInput
                            characterOptions={characterOptions}
                            field={field}
                            onChange={value => {
                                setValues(previous => field.key === 'character'
                                    ? { ...previous, character: value, pose: '', restorePose: '' }
                                    : { ...previous, [field.key]: value });
                                setError(undefined);
                            }}
                            poseNames={poseNames}
                            style={inputStyle}
                            value={values[field.key] ?? field.defaultValue}
                        />
                        {field.help && <small style={{ color: t.text.muted }}>{field.help}</small>}
                    </label>
                ))}
                {error && <div role="alert" style={{ color: t.accent.red }}>{error}</div>}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
                    <button className="toolbar-btn" onClick={onClose} style={styles.buttonBase(uiScale)} type="button">Cancel</button>
                    <button className="toolbar-btn" style={{ ...styles.buttonBase(uiScale), background: t.accent.primary, color: t.text.primary }} type="submit">
                        Create macro
                    </button>
                </div>
            </form>
        </div>,
        document.body,
    );
}

function availableName(base: string, names: readonly string[]): string {
    if (!names.includes(base)) return base;
    let index = 2;
    while (names.includes(`${base}_${index}`)) index++;
    return `${base}_${index}`;
}

function PresetAssetInput({ field, kind, onChange, style, value }: { kind: 'audio' | 'background' | 'image' } & FieldProperties) {
    const { assets } = useAssetOptions(kind === 'background' ? 'bg' : (kind === 'image' ? 'sprite' : 'audio'));
    const listId = useId();
    return (
        <>
            <input list={listId} onChange={event => onChange(event.target.value)} required={field.required} style={style} value={value} />
            <datalist id={listId}>
                {assets.map(asset => <option key={asset.value} value={asset.value} />)}
            </datalist>
        </>
    );
}

function PresetInput({ characterOptions, field, onChange, poseNames, style, value }: {
    characterOptions: readonly { label: string; value: string }[];
    poseNames: string[];
} & FieldProperties) {
    switch (field.kind) {
        case 'audio':
        case 'background':
        case 'image': {
            return <PresetAssetInput field={field} kind={field.kind} onChange={onChange} style={style} value={value} />;
        }
    }
    if (field.kind === 'choice' || field.kind === 'character') {
        const options = field.kind === 'choice' ? field.options : characterOptions;
        return (
            <select onChange={event => onChange(event.target.value)} required={field.required} style={style} value={value}>
                {field.kind === 'character' && <option value="">Select a character</option>}
                {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
        );
    }
    if (field.key === 'pose' || field.key === 'restorePose') {
        return (
            <select onChange={event => onChange(event.target.value)} required={field.required} style={style} value={value}>
                <option value="">{field.required ? 'Select a pose' : 'Keep reaction pose'}</option>
                {poseNames.map(pose => <option key={pose} value={pose}>{pose}</option>)}
            </select>
        );
    }
    if (field.key === 'text') {
        return <textarea onChange={event => onChange(event.target.value)} required={field.required} rows={3} style={style} value={value} />;
    }
    const number = field.kind === 'number' ? field : undefined;
    return (
        <input
            max={number?.max}
            min={number?.min}
            onChange={event => onChange(event.target.value)}
            required={field.required}
            step={number?.step ?? 'any'}
            style={style}
            type={number ? 'number' : 'text'}
            value={value}
        />
    );
}

const fieldStyle: CSSProperties = { display: 'grid', gap: 5, minWidth: 0 };
const backdropStyle: CSSProperties = {
    alignItems: 'center',
    background: 'rgba(0,0,0,.52)',
    display: 'flex',
    inset: 0,
    justifyContent: 'center',
    position: 'fixed',
    zIndex: 2000,
};
