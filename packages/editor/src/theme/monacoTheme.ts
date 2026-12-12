import type { editor } from 'monaco-editor';

export const zerithMonacoTheme = 'zerith-dynamic';

export function createMonacoTheme(): editor.IStandaloneThemeData {
    const styles = getComputedStyle(document.documentElement);
    const color = (name: string, fallback: string) => getMonacoColor(styles.getPropertyValue(name).trim() || fallback);
    const background = color('--editor-bg-input', '#1e1e1e');
    const rgb = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})(?:[\da-f]{2})?$/i.exec(background);
    const light = rgb && (0.2126 * Number.parseInt(rgb[1], 16) + 0.7152 * Number.parseInt(rgb[2], 16) + 0.0722 * Number.parseInt(rgb[3], 16)) > 155;
    const string = color('--editor-syntax-media', '#ce9178');
    const keyword = color('--editor-accent-blue', '#569cd6');
    return {
        base: light ? 'vs' : 'vs-dark',
        colors: {
            'editor.background': background,
            'editor.foreground': color('--editor-text-normal', '#d4d4d4'),
            'editor.inactiveSelectionBackground': color('--editor-bg-hover', '#264f78'),
            'editor.selectionBackground': color('--editor-bg-selected', '#264f78'),
            'editorCursor.foreground': color('--editor-text-primary', '#ffffff'),
            'editorGutter.background': color('--editor-bg-input', '#1e1e1e'),
            'editorIndentGuide.activeBackground': color('--editor-border-normal', '#3c3c3c'),
            'editorIndentGuide.background': color('--editor-border-subtle', '#2d2d2d'),
            'editorLineNumber.activeForeground': color('--editor-text-primary', '#9ca3af'),
            'editorLineNumber.foreground': color('--editor-text-muted', '#6b7280'),
        },
        inherit: true,
        rules: [
            { foreground: color('--editor-syntax-logic', '#9cdcfe'), token: 'string.key.json' },
            { foreground: string, token: 'string.value.json' },
            { foreground: string, token: 'string.zerith-scene' },
            { foreground: color('--editor-syntax-flow', '#b5cea8'), token: 'number' },
            { foreground: keyword, token: 'keyword.json' },
            { foreground: keyword, token: 'keyword.zerith-scene' },
            { fontStyle: 'italic', foreground: color('--editor-text-muted', '#6a9955'), token: 'comment' },
        ],
    };
}

function getMonacoColor(raw: string): string {
    if (/^#[0-9a-f]{3}$/i.test(raw)) {
        return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
    }
    const rgb = raw.match(/rgba?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
    return rgb ? '#' + rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, '0')).join('') : raw;
}
