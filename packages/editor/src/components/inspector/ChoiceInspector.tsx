import type { ChoiceCommand, ChoiceOption } from '@zeffuro/zerith-core';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';

import { useInspectorFieldEditor } from '../../hooks/useInspectorFieldEditor';
import { commitSceneOptionMutation } from '../../services/sceneDocuments/optionMutations';
import { editorTheme as t } from '../../theme/editorTheme';
import { minimumInteractiveTargetSize } from '../../theme/styleHelpers';

export function ChoiceInspector({ index, node }: { index?: null | number; node: ChoiceCommand; }) {
    const { applyNodePatch, inputStyle, labelStyle, uiScale } = useInspectorFieldEditor(index);

    const options = Array.isArray(node.options) ? node.options : [];

    const updateOption = (optIndex: number, patch: Partial<ChoiceOption>) => {
        const next = options.map((opt, index_) => (index_ === optIndex ? { ...opt, ...patch } : opt));
        applyNodePatch({ options: next });
    };

    const addOption = () => {
        const nextOptionIndex = options.length + 1;
        const choiceId = typeof node.id === 'string' && node.id.trim() ? node.id : undefined;
        const option: ChoiceOption = { commands: [], label: `Option ${nextOptionIndex}`,
            ...(choiceId ? { labelId: `${choiceId}.option.${formatOptionIndex(nextOptionIndex)}.label` } : {}) };
        if (commitSceneOptionMutation({ expectedChoice: node, index, mutation: { index: options.length, kind: 'insert-option', option: { commands: [], label: option.label } } })) return;
        const next: ChoiceOption[] = [...options, option];
        applyNodePatch({ options: next });
    };

    const removeOption = (optIndex: number) => {
        if (commitSceneOptionMutation({ expectedChoice: node, index, mutation: { kind: 'delete-option', optionIndex: optIndex } })) return;
        const next = options.filter((_, index_) => index_ !== optIndex);
        applyNodePatch({ options: next });
    };

    const moveOption = (optIndex: number, direction: -1 | 1) => {
        if (commitSceneOptionMutation({ expectedChoice: node, index, mutation: { index: direction < 0 ? optIndex - 1 : optIndex + 2, kind: 'move-option', optionIndex: optIndex } })) return;
        const next = [...options];
        [next[optIndex], next[optIndex + direction]] = [next[optIndex + direction], next[optIndex]];
        applyNodePatch({ options: next });
    };

    const buttonStyle = {
        alignItems: 'center',
        background: t.bg.panelAlt,
        border: `1px solid ${t.border.button}`,
        borderRadius: t.radius.md,
        color: t.text.normal,
        cursor: 'pointer',
        display: 'inline-flex',
        fontSize: '0.85em',
        gap: '6px',
        minHeight: `${minimumInteractiveTargetSize(uiScale)}px`,
        minWidth: `${minimumInteractiveTargetSize(uiScale)}px`,
        padding: `${6 * uiScale}px ${8 * uiScale}px`,
    } as const;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: `${12 * uiScale}px` }}>
            <div style={{ alignItems: 'center', display: 'flex', justifyContent: 'space-between' }}>
                <label style={{ ...labelStyle, color: t.syntax.logic, marginBottom: 0 }}>Options</label>
                <button onClick={addOption} style={buttonStyle}>
                    <Plus size={14 * uiScale} /> Add Option
                </button>
            </div>

            {options.length === 0 && (
                <div style={{ color: t.text.muted, fontSize: '0.85em', fontStyle: 'italic' }}>
                    No options yet.
                </div>
            )}

            {options.map((opt, index_) => (
                <div
                    key={index_}
                    style={{
                        background: t.bg.panelAlt,
                        border: `1px solid ${t.border.subtle}`,
                        borderRadius: t.radius.lg,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: `${8 * uiScale}px`,
                        padding: `${10 * uiScale}px`,
                    }}
                >
                    <div style={{ alignItems: 'center', display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: t.text.muted, fontSize: '0.8em', fontWeight: 'bold' }}>
                            OPTION {index_ + 1}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                            <button aria-label={`Move option ${index_ + 1} up`} disabled={index_ === 0} onClick={() => moveOption(index_, -1)} style={buttonStyle} type="button"><ArrowUp size={14 * uiScale} /></button>
                            <button aria-label={`Move option ${index_ + 1} down`} disabled={index_ === options.length - 1} onClick={() => moveOption(index_, 1)} style={buttonStyle} type="button"><ArrowDown size={14 * uiScale} /></button>
                            <button onClick={() => removeOption(index_)} style={{ ...buttonStyle, background: 'transparent', border: 'none', color: t.accent.red, padding: 0 }} title="Remove option" type="button">
                                <Trash2 size={14 * uiScale} />
                            </button>
                        </div>
                    </div>

                    <div>
                        <label style={labelStyle}>Label</label>
                        <input
                            onChange={(event) => updateOption(index_, { label: event.target.value })}
                            placeholder="Choice text shown to player"
                            style={inputStyle}
                            type="text"
                            value={opt?.label ?? ''}
                        />
                    </div>

                    <div>
                        <label style={labelStyle}>Label ID</label>
                        <input
                            onChange={(event) => updateOption(index_, { labelId: event.target.value })}
                            placeholder="Localization key for this option label"
                            style={inputStyle}
                            type="text"
                            value={opt?.labelId ?? ''}
                        />
                    </div>
                </div>
            ))}
        </div>
    );
}

function formatOptionIndex(value: number): string {
    return value.toString().padStart(3, '0');
}
