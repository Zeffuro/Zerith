import type { SceneSourceDocument, SourceFieldPatch, SourcePatchResult } from './types';

import { parseSceneSource } from './sceneSource';

export function patchSceneSourceFields(document: SceneSourceDocument, patches: SourceFieldPatch[], currentText = document.sourceText): SourcePatchResult {
    if (currentText !== document.sourceText) return { error: 'Source changed since this document was parsed.', success: false };
    const edits: { end: number; start: number; text: string }[] = [];
    const fields = new Map<string, typeof document.mappings>();
    for (const mapping of document.mappings) {
        if (mapping.kind === 'command') continue;
        const key = JSON.stringify(mapping.path);
        const values = fields.get(key) ?? [];
        values.push(mapping);
        fields.set(key, values);
    }
    for (const patch of patches) {
        if (!isScalar(patch.value)) return { error: 'Only existing scalar fields can be patched.', success: false };
        const mappings = fields.get(JSON.stringify(patch.path)) ?? [];
        if (mappings.length > 1) return { error: 'The field has ambiguous source tokens.', success: false };
        const mapping = mappings[0];
        if (!mapping) return { error: 'The field has no editable source token.', success: false };
        const { end, start } = mapping.span;
        const original = currentText.slice(start.offset, end.offset);
        if (original !== patch.expectedText) return { error: 'The expected field text does not match.', success: false };
        let replacement: string;
        if (mapping.encoding === 'identifier') {
            if (typeof patch.value !== 'string' || !patch.value || /[\s[\]{}:#="]/u.test(patch.value)) {
                return { error: 'This field requires a plain identifier; edit source to change its notation.', success: false };
            }
            replacement = patch.value;
        } else {
            let existing: unknown;
            try { existing = JSON.parse(original) as unknown; } catch { return { error: 'The field is not a JSON scalar token.', success: false }; }
            if (!isScalar(existing)) return { error: 'Replacing structured fields requires a source edit.', success: false };
            if (existing === patch.value) continue;
            replacement = JSON.stringify(patch.value);
        }
        edits.push({ end: end.offset, start: start.offset, text: replacement });
    }
    edits.sort((left, right) => right.start - left.start);
    for (let index = 1; index < edits.length; index++) {
        if (edits[index].end > edits[index - 1].start || edits[index].start === edits[index - 1].start) {
            return { error: 'Source field patches overlap.', success: false };
        }
    }
    let sourceText = currentText;
    for (const edit of edits) sourceText = sourceText.slice(0, edit.start) + edit.text + sourceText.slice(edit.end);
    const compiled = parseSceneSource(sourceText, { format: document.format, path: document.path });
    if (!compiled.success) return { error: 'The source edit does not produce a valid scene.', success: false };
    return { sourceText, success: true };
}

function isScalar(value: unknown): value is boolean | null | number | string {
    return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}
