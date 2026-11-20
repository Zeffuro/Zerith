import { describe, expect, it } from 'vitest';

import { completeSceneSource } from '../sceneSourceCompletions';

describe('raw option completion boundaries', () => {
    it('refuses DSL suggestions in raw option JSON continuation lines', () => {
        const line = 'jump ';
        const text = 'choice:\n  - option {\n    "label":"Raw",\n' + line + '\n  }\n';
        expect(completeSceneSource({ column: line.length + 1, line, lineNumber: 4, symbols: { scenes: ['next'] }, text })).toEqual([]);
    });

    it('excludes apparent local labels inside raw options and resumes after their closing token', () => {
        const line = 'goto ';
        const text = 'choice:\n  - option {\nlabel fake\n}\nlabel real\n' + line;
        expect(completeSceneSource({ column: line.length + 1, line, lineNumber: 6, text }).map(entry => entry.label)).toEqual(['real']);
    });
});
