import type { SetCommand } from '@zeffuro/zerith-core';

import { useMemo, useState } from 'react';

import { useInspectorFieldEditor } from '../../hooks/useInspectorFieldEditor';
import { executeAssignmentMutation } from '../../services/sceneDocuments/assignmentMutations';
import { useProjectStore } from '../../store/storeBootstrap';
import { toolbarButtonStyle } from '../../theme/styleHelpers';
import { FieldError } from './FieldError';
import { getEditableValue } from './utilities';

export function SetInspector({ index, node }: { index?: null | number; node: SetCommand; }) {
    const { getFieldErrors, getFieldInputStyle, handleChange, labelStyle, uiScale } = useInspectorFieldEditor(index);
    const manifestVariables = useProjectStore((state) => state.manifest?.variables);
    const variableKeys = useMemo(() => {
        if (!manifestVariables || typeof manifestVariables !== 'object' || Array.isArray(manifestVariables)) {
            return [];
        }
        return Object.keys(manifestVariables);
    }, [manifestVariables]);
    const listId = 'manifest-variable-keys';
    const [draft, setDraft] = useState<{ node: SetCommand; op: 'add' | 'set' | 'sub'; touched: boolean; value: string }>();
    const pending = draft?.node === node ? draft : undefined;
    const toggle = node.op === 'toggle';

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
                <label style={labelStyle}>Variable Key</label>
                <input
                    list={listId}
                    onChange={(event) => handleChange('key', event.target.value)}
                    placeholder="e.g. has_met_bob"
                    style={getFieldInputStyle('key')}
                    type="text"
                    value={node.key || ''}
                />
                <datalist id={listId}>
                    {variableKeys.map((key) => (
                        <option key={key} value={key} />
                    ))}
                </datalist>
                <FieldError errors={getFieldErrors('key')} />
            </div>

            <div style={{ display: 'flex', gap: '8px' }}>
                <div style={{ flex: 1 }}>
                    <label style={labelStyle}>Operator</label>
                    <select
                        aria-label="Assignment operator"
                        onChange={(event) => {
                            const op = event.target.value as 'add' | 'set' | 'sub' | 'toggle';
                            if (op === 'toggle') {
                                if (executeAssignmentMutation({ op }, node, index)) setDraft(undefined);
                            } else if (toggle) {
                                setDraft({ node, op, touched: pending?.touched ?? false, value: pending?.value ?? '' });
                            } else {
                                executeAssignmentMutation({ op, value: node.value }, node, index);
                            }
                        }}
                        style={getFieldInputStyle('op')}
                        value={pending?.op ?? node.op ?? 'set'}
                    >
                        <option value="set">=</option>
                        <option value="add">+</option>
                        <option value="sub">-</option>
                        <option value="toggle">toggle</option>
                    </select>
                    <FieldError errors={getFieldErrors('op')} />
                </div>
                {(!toggle || pending) && <div style={{ flex: 1 }}>
                    <label style={labelStyle}>Value</label>
                    <input
                        aria-label="Assignment value"
                        onChange={(event) => {
                            if (pending) setDraft({ ...pending, touched: true, value: event.target.value });
                            else handleChange('value', assignmentValue(event.target.value));
                        }}
                        placeholder={pending ? 'Enter a new value' : undefined}
                        style={getFieldInputStyle('value')}
                        type="text"
                        value={pending?.value ?? getEditableValue(node.value)}
                    />
                    <FieldError errors={getFieldErrors('value')} />
                    {pending && <button className="toolbar-btn" disabled={!pending.touched} onClick={() => {
                        if (executeAssignmentMutation({ op: pending.op, value: assignmentValue(pending.value) }, node, index)) setDraft(undefined);
                    }} style={toolbarButtonStyle(uiScale, !pending.touched)} type="button">Apply assignment</button>}
                </div>}
            </div>
        </div>
    );
}

function assignmentValue(text: string): boolean | number | string {
    if (text === 'true') return true;
    if (text === 'false') return false;
    const value = Number(text);
    return text !== '' && Number.isFinite(value) ? value : text;
}

