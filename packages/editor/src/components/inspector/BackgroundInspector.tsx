import type { BackgroundCommand, SceneChangeCommand } from '@zeffuro/zerith-core';

import { useId } from 'react';

import { useInspectorFieldEditor } from '../../hooks/useInspectorFieldEditor';
import { FieldError } from './FieldError';
import { AlternativeDescriptionField } from './fields/AlternativeDescriptionField';
import { AssetPickerField } from './fields/AssetPickerField';

export function BackgroundInspector({ index, node }: { index?: null | number; node: BackgroundCommand | SceneChangeCommand; }) {
    const editor = useInspectorFieldEditor(index);
    const { getFieldErrors, getFieldInputStyle, handleChange, labelStyle } = editor;
    const durationId = useId();

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
                <label style={labelStyle}>Asset URL</label>
                <AssetPickerField
                    inputStyle={getFieldInputStyle('assetUrl')}
                    kind="bg"
                    listId="bg-asset-options"
                    onChange={(assetUrl) => handleChange('assetUrl', assetUrl)}
                    value={node.assetUrl ?? ''}
                />
                <FieldError errors={getFieldErrors('assetUrl')} />
            </div>
            {node.type === 'scene_change' && (
                <div>
                    <label htmlFor={durationId} style={labelStyle}>Duration (ms)</label>
                    <input
                        id={durationId}
                        onChange={(event) => handleChange('duration', event.target.value === '' ? undefined : Number(event.target.value))}
                        style={getFieldInputStyle('duration')}
                        type="number"
                        value={node.duration ?? ''}
                    />
                    <FieldError errors={getFieldErrors('duration')} />
                </div>
            )}
            <AlternativeDescriptionField editor={editor} value={node.altText} />
        </div>
    );
}
