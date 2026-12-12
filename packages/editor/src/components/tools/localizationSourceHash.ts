export { localizationSourceHash, recognizedLocalizationSourceHash } from '@zeffuro/zerith-core/utils/Localization';

let segmenterType: typeof Intl.Segmenter | undefined;
let segmenter: Intl.Segmenter | undefined;

export function localizationTextLength(text: string): { count: number; unit: 'code points' | 'graphemes' } {
    const constructor = globalThis.Intl?.Segmenter;
    if (constructor !== segmenterType) {
        segmenterType = constructor;
        segmenter = constructor ? new constructor(undefined, { granularity: 'grapheme' }) : undefined;
    }
    return segmenter ? { count: [...segmenter.segment(text)].length, unit: 'graphemes' }
        : { count: [...text].length, unit: 'code points' };
}
