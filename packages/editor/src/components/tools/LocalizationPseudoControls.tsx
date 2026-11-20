import { useState } from 'react';

import { actionButtonStyle, inputStyle, saveRowStyle } from './LocalizationPanelPresentation';

export function LocalizationPseudoControls({ busy, onCreate, sourceReady, uiScale }: {
    busy: boolean; onCreate: (locale: string, expansion: number) => Promise<unknown>; sourceReady: boolean; uiScale: number;
}) {
    const [locale, setLocale] = useState('qps-ploc');
    const [expansion, setExpansion] = useState('30');
    return <details>
        <summary>Pseudo-localization testing</summary>
        <p>Creates a new accented testing locale for layout preview. Expansion adds visible filler after ASCII letters, capped at 512 graphemes per entry. Existing locale text and the configured default are preserved.</p>
        <div style={saveRowStyle(uiScale)}>
            <input aria-label="New pseudo locale ID" maxLength={128} onChange={event => setLocale(event.currentTarget.value)} style={inputStyle(uiScale)} value={locale} />
            <label>Expansion (%) <input aria-label="Pseudo locale expansion percent" max={100} min={0} onChange={event => setExpansion(event.currentTarget.value)} step={1} style={inputStyle(uiScale)} type="number" value={expansion} /></label>
            <button className="toolbar-btn" disabled={busy || !sourceReady || !locale.trim()} onClick={() => void onCreate(locale, expansion.trim() ? Number(expansion) : Number.NaN)} style={actionButtonStyle(uiScale, busy || !sourceReady || !locale.trim())} type="button">Create Pseudo Locale</button>
        </div>
    </details>;
}
