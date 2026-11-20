import type { EngineConfigFile } from '@zeffuro/zerith-core';

import { editorTheme as t } from '../../../theme/editorTheme';
import { Field, isRecord, sharedStyles } from './EditorSharedUI';

const NUMBER_FIELDS = [
    { key: 'textScale', label: 'Text scale', max: 2, min: 0.75 },
    { key: 'uiScale', label: 'UI scale', max: 2, min: 1 },
    { key: 'textOpacity', label: 'Text opacity', max: 1, min: 0 },
    { key: 'backgroundOpacity', label: 'Text background opacity', max: 1, min: 0 },
] as const;

const BOOLEAN_FIELDS = [
    { defaultLabel: 'Default', key: 'highContrast', label: 'High contrast' },
    { defaultLabel: 'Follow system preference', key: 'reducedMotion', label: 'Reduced motion' },
] as const;

type FieldKey = (typeof BOOLEAN_FIELDS | typeof NUMBER_FIELDS)[number]['key'];

type Properties = {
    config: EngineConfigFile;
    onUpdate: (updater: (current: EngineConfigFile) => EngineConfigFile) => void;
    uiScale: number;
};

export function AccessibilityConfigFields({ config, onUpdate, uiScale }: Properties) {
    const accessibility: Record<string, unknown> = isRecord(config.accessibility) ? config.accessibility : {};
    const inputStyle = { ...sharedStyles.input(uiScale), boxSizing: 'border-box' as const, minWidth: 0 };
    const setField = (key: FieldKey, value: boolean | number | undefined) => {
        onUpdate(current => {
            const fields: Record<string, unknown> = isRecord(current.accessibility) ? { ...current.accessibility } : {};
            if (value === undefined) delete fields[key];
            else fields[key] = value;
            const next = { ...current };
            if (Object.keys(fields).length > 0) next.accessibility = fields;
            else delete next.accessibility;
            return next;
        });
    };

    return (
        <section aria-label="Presentation accessibility" style={{ ...sharedStyles.panel(uiScale), gridColumn: '1 / -1', overflow: 'visible' }}>
            <h3 style={{ fontSize: `${13 * uiScale}px`, margin: 0 }}>Presentation accessibility</h3>
            <p style={{ color: t.text.muted, fontSize: `${12 * uiScale}px`, margin: '6px 0 12px' }}>
                Defaults for Preview and Player. Leave a number empty to use the game default.
            </p>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))' }}>
                {NUMBER_FIELDS.map(({ key, label, max, min }) => {
                    const value = accessibility[key];
                    return (
                        <Field key={key} label={label}>
                            <input
                                max={max}
                                min={min}
                                onChange={event => setField(key, event.target.value === '' ? undefined : event.target.valueAsNumber)}
                                placeholder="Default"
                                step={0.05}
                                style={inputStyle}
                                type="number"
                                value={typeof value === 'number' ? value : ''}
                            />
                        </Field>
                    );
                })}
                {BOOLEAN_FIELDS.map(({ defaultLabel, key, label }) => {
                    const value = accessibility[key];
                    return (
                        <Field key={key} label={label}>
                            <select
                                onChange={event => setField(key, event.target.value === '' ? undefined : event.target.value === 'true')}
                                style={inputStyle}
                                value={typeof value === 'boolean' ? String(value) : ''}
                            >
                                <option value="">{defaultLabel}</option>
                                <option value="true">On</option>
                                <option value="false">Off</option>
                            </select>
                        </Field>
                    );
                })}
            </div>
        </section>
    );
}
