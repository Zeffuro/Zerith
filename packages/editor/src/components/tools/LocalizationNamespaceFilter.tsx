import { inputStyle } from './LocalizationPanelPresentation';

export function LocalizationNamespaceFilter({ namespace, namespaces, onChange, uiScale }: {
    namespace: string; namespaces: readonly string[]; onChange: (value: string) => void; uiScale: number;
}) {
    return <select aria-label="Localization namespace filter" onChange={event => onChange(event.currentTarget.value)} style={inputStyle(uiScale)} value={namespace}>
        <option value="">All namespaces</option>
        {namespaces.map(value => <option key={value} value={value}>{value}</option>)}
    </select>;
}
