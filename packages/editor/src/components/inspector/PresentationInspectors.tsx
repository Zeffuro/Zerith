import type { CameraCommand, ScreenTextCommand } from '@zeffuro/zerith-core';

import { useInspectorFieldEditor } from '../../hooks/useInspectorFieldEditor';
import { FieldError } from './FieldError';

const cameraFields = [
    { fallback: 0.5, key: 'xRatio', label: 'Focus X (0–1)', max: 1, min: 0, step: 0.01 },
    { fallback: 0.5, key: 'yRatio', label: 'Focus Y (0–1)', max: 1, min: 0, step: 0.01 },
    { fallback: 1, key: 'zoom', label: 'Zoom', max: 8, min: 1, step: 0.01 },
    { fallback: 350, key: 'duration', label: 'Travel each way (ms)', max: 60_000, min: 0, step: 1 },
    { fallback: 0, key: 'hold', label: 'Hold (ms)', max: 60_000, min: 0, step: 1 },
] as const;

export function CameraInspector({ index, node }: { index?: null | number; node: CameraCommand }) {
    const { getFieldErrors, getFieldInputStyle, handleChange, labelStyle } = useInspectorFieldEditor(index);

    return (
        <div style={fieldGroupStyle}>
            {cameraFields.map(({ fallback, key, label, max, min, step }) => (
                <div key={key}>
                    <label style={labelStyle}>
                        {label}
                        <input
                            max={max}
                            min={min}
                            onChange={event => handleChange(key, event.target.value === '' ? undefined : Number(event.target.value))}
                            step={step}
                            style={getFieldInputStyle(key)}
                            type="number"
                            value={node[key] ?? fallback}
                        />
                    </label>
                    <FieldError errors={getFieldErrors(key)} />
                </div>
            ))}
            <div>
                <label style={labelStyle}>
                    Motion
                    <select onChange={event => handleChange('motion', event.target.value)} style={getFieldInputStyle('motion')} value={node.motion ?? 'ease'}>
                        <option value="ease">Ease in and out</option>
                        <option value="linear">Linear</option>
                    </select>
                </label>
                <FieldError errors={getFieldErrors('motion')} />
            </div>
        </div>
    );
}

export function ScreenTextInspector({ index, node }: { index?: null | number; node: ScreenTextCommand }) {
    const { getFieldErrors, getFieldInputStyle, handleChange, labelStyle } = useInspectorFieldEditor(index);

    return (
        <div style={fieldGroupStyle}>
            <div>
                <label style={labelStyle}>
                    Screen text
                    <textarea onChange={event => handleChange('text', event.target.value)} rows={3} style={getFieldInputStyle('text')} value={node.text ?? ''} />
                </label>
                <FieldError errors={getFieldErrors('text')} />
            </div>
            <div>
                <label style={labelStyle}>
                    Style
                    <select onChange={event => handleChange('style', event.target.value)} style={getFieldInputStyle('style')} value={node.style ?? 'card'}>
                        <option value="card">Card</option>
                        <option value="title">Title</option>
                        <option value="caption">Caption</option>
                    </select>
                </label>
                <FieldError errors={getFieldErrors('style')} />
            </div>
            <div>
                <label style={labelStyle}>
                    Duration (ms)
                    <input
                        max={60_000}
                        min={1}
                        onChange={event => handleChange('duration', event.target.value === '' ? undefined : Number(event.target.value))}
                        style={getFieldInputStyle('duration')}
                        type="number"
                        value={node.duration ?? 1500}
                    />
                </label>
                <FieldError errors={getFieldErrors('duration')} />
            </div>
        </div>
    );
}

const fieldGroupStyle = { display: 'grid', gap: 12 };
