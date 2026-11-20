import type { LocaleBundle, Script } from '@zeffuro/zerith-core';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FsPickedFile } from '../../../services/fs';

type CsvProject = {
    locales: Record<string, LocaleBundle>;
    projectGeneration: number;
    projectPath: string | undefined;
    sceneNamespaces: Record<string, string>;
    scenePaths: Record<string, string>;
    scenes: Record<string, Script>;
};

const mocks = vi.hoisted(() => {
    const bundle: LocaleBundle = { locale: 'fr', namespaces: { intro: { greeting: 'Bonjour' } } };
    const project: CsvProject = {
        locales: {}, projectGeneration: 1, projectPath: '/A',
        sceneNamespaces: { intro: 'intro' }, scenePaths: {},
        scenes: { intro: [{ lineId: 'greeting', speaker: 'Ari', text: 'Hello', type: 'dialogue' }] },
    };
    return {
    bundle,
    create: vi.fn(),
    desktop: true,
    download: vi.fn(),
    edit: vi.fn<(locale: string, transform: (bundle: LocaleBundle) => LocaleBundle) => void>(),
    effects: [] as (() => void)[],
    index: 0,
    join: vi.fn<(...parts: string[]) => Promise<string>>(),
    pickDirectory: vi.fn<() => Promise<string | undefined>>(),
    pickFiles: vi.fn<() => Promise<FsPickedFile[]>>(),
    prepare: vi.fn<() => Promise<void>>(),
    project,
    save: vi.fn<() => Promise<void>>(),
    saved: bundle,
    slots: [] as { cleanup?: () => void; deps?: unknown[]; value?: unknown }[],
    sourceProblem: undefined as string | undefined,
    tab: { dirty: false },
    write: vi.fn<(path: string, text: string, options?: { createOnly?: boolean }, current?: () => boolean) => Promise<void>>(),
    };
});

vi.mock('react', () => ({
    useEffect: (factory: () => (() => void) | void, deps: unknown[]) => {
        const index = mocks.index++;
        const previous = mocks.slots[index];
        if (!previous || deps.some((value, position) => value !== previous.deps?.[position])) {
            const slot = mocks.slots[index] = { deps } as typeof previous;
            mocks.effects.push(() => { previous?.cleanup?.(); slot.cleanup = factory() ?? undefined; });
        }
    },
    useMemo: (factory: () => unknown, deps: unknown[]) => {
        const index = mocks.index++;
        const previous = mocks.slots[index];
        if (!previous || deps.some((value, position) => value !== previous.deps?.[position])) mocks.slots[index] = { deps, value: factory() };
        return mocks.slots[index].value;
    },
    useRef: (initial: unknown) => {
        const index = mocks.index++;
        mocks.slots[index] ??= { value: { current: initial } };
        return mocks.slots[index].value;
    },
    useState: (initial: unknown) => {
        const index = mocks.index++;
        const slot = mocks.slots[index] ??= { value: initial };
        return [slot.value, (value: unknown) => { slot.value = value; }];
    },
}));
vi.mock('../../../store/storeBootstrap', () => ({ useProjectStore: Object.assign((selector: (state: typeof mocks.project) => unknown) => selector(mocks.project), { getState: () => mocks.project }) }));
vi.mock('../../../store/useWorkbenchStore', () => ({ useWorkbenchStore: () => [] }));
vi.mock('../../../services/fs', () => ({ fsJoin: mocks.join, fsPickBinaryFiles: mocks.pickFiles, fsPickDirectory: mocks.pickDirectory, fsWriteTextFile: mocks.write }));
vi.mock('../../../services/localizationSourceBoundary', () => ({ localizationSourceProblem: () => mocks.sourceProblem, prepareLocalizationSources: () => { if (mocks.sourceProblem) throw new Error(mocks.sourceProblem); } }));
vi.mock('../../../services/runtime/runtimeEnvironment', () => ({ isTauriRuntime: () => mocks.desktop }));
vi.mock('../localizationExchangeFormats', async importOriginal => ({
    ...await importOriginal<typeof import('../localizationExchangeFormats')>(),
    downloadLocalizationExchange: mocks.download,
}));
vi.mock('../../../services/localizationDrafts', () => ({
    createLocalizationLocale: mocks.create,
    editLocalizationDraft: mocks.edit,
    getLocalizationDraftBundle: () => mocks.bundle,
    getLocalizationDraftTab: () => Object.assign(mocks.tab, { dirty: JSON.stringify(mocks.bundle) !== JSON.stringify(mocks.saved) }),
    getLocalizationSavedBundle: () => mocks.saved,
    prepareLocalizationDraft: mocks.prepare,
    saveLocalizationDraft: mocks.save,
}));

import { localizationEntryKey } from '../../../services/localizationRecords';
import { createLocalizationCsv, parseLocalizationCsv } from '../localizationCsv';
import { buildLocalizationPanelRows, createLocalizationRoundTripDocument } from '../localizationPanelModel';
import { createLocalizationPo } from '../localizationPo';
import { useLocalizationDraft } from '../useLocalizationDraft';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}

function file(sourceText = 'Hello', value = 'Salut'): FsPickedFile {
    const rows = buildLocalizationPanelRows(mocks.project, mocks.bundle).map(row => ({ ...row, sourceText, value }));
    return { bytes: new TextEncoder().encode(createLocalizationCsv(createLocalizationRoundTripDocument('fr', rows))), name: 'fr.csv' };
}

function LocalizationSubject(locale: string) { return useLocalizationDraft(locale); }

async function ready() {
    render();
    await Promise.resolve();
    return render();
}

function render(locale = 'fr', flush = true) {
    mocks.index = 0;
    const result = LocalizationSubject(locale);
    if (flush) for (const effect of mocks.effects.splice(0)) effect();
    return result;
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.slots.length = mocks.effects.length = 0;
    mocks.bundle = { locale: 'fr', namespaces: { intro: { greeting: 'Bonjour' } } };
    mocks.desktop = true;
    mocks.tab = { dirty: false };
    mocks.sourceProblem = undefined;
    mocks.saved = structuredClone(mocks.bundle);
    mocks.project.projectGeneration = 1;
    mocks.project.projectPath = '/A';
    mocks.project.sceneNamespaces = { intro: 'intro' };
    mocks.project.scenes = { intro: [{ lineId: 'greeting', speaker: 'Ari', text: 'Hello', type: 'dialogue' }] };
    mocks.prepare.mockResolvedValue();
    mocks.save.mockResolvedValue();
    mocks.write.mockResolvedValue();
    mocks.pickFiles.mockResolvedValue([file()]);
    mocks.pickDirectory.mockResolvedValue('/exports');
    mocks.join.mockImplementation((...parts) => Promise.resolve(parts.join('/')));
    mocks.edit.mockImplementation((_locale, transform) => { mocks.bundle = transform(mocks.bundle); });
});

describe('localization CSV draft actions', () => {
    it('reviews before editing and applies only unsaved drafts until the existing save action is used', async () => {
        const hook = await ready();
        expect(hook.ready).toBe(true);
        await hook.handleImportExchange('csv');
        expect(render().exchangeReview?.review.changes).toHaveLength(1);
        expect(mocks.edit).not.toHaveBeenCalled();
        expect(mocks.save).not.toHaveBeenCalled();
        expect(mocks.write).not.toHaveBeenCalled();

        await render().confirmExchangeImport();
        expect(mocks.bundle.namespaces.intro.greeting).toBe('Salut');
        expect(render().exchangeReview).toBeUndefined();
        expect(mocks.save).not.toHaveBeenCalled();
        expect(mocks.write).not.toHaveBeenCalled();
        await render().handleSave();
        expect(mocks.save).toHaveBeenCalledOnce();
    });

    it.each(['malformed', 'source changed', 'invalid UTF-8'] as const)('rejects %s before editing or writing', async variant => {
        const invalid = variant === 'source changed' ? file('Old source') : { bytes: variant === 'malformed' ? new TextEncoder().encode('bad headers') : new Uint8Array([0xFF]), name: 'bad.csv' };
        mocks.pickFiles.mockResolvedValue([invalid]);
        const hook = await ready();
        await hook.handleImportExchange('csv');
        expect(render().status?.kind).toBe('error');
        expect(render().exchangeReview).toBeUndefined();
        expect(mocks.edit).not.toHaveBeenCalled();
        expect(mocks.save).not.toHaveBeenCalled();
        expect(mocks.write).not.toHaveBeenCalled();
        expect(mocks.bundle).toEqual(mocks.saved);
    });

    it('cancels a reviewed import without changing drafts', async () => {
        const hook = await ready();
        await hook.handleImportExchange('csv');
        render().cancelExchangeImport();
        await render().confirmExchangeImport();
        expect(mocks.edit).not.toHaveBeenCalled();
        expect(mocks.bundle).toEqual(mocks.saved);
    });

    it.each(['source', 'translation'] as const)('rejects a %s edit made while confirmation is open', async variant => {
        const hook = await ready();
        await hook.handleImportExchange('csv');
        if (variant === 'source') mocks.project.scenes.intro[0].text = 'Edited source';
        else mocks.bundle = { ...mocks.bundle, namespaces: { intro: { greeting: 'Manual edit' } } };
        const baseline = structuredClone(mocks.bundle);
        await render().confirmExchangeImport();
        expect(render().status?.kind).toBe('error');
        expect(render().exchangeReview).toBeUndefined();
        expect(mocks.bundle).toEqual(baseline);
        expect(mocks.save).not.toHaveBeenCalled();
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it.each(['same path', 'different path', 'closed'] as const)('retires a pending picker on %s project replacement', async variant => {
        const pending = deferred<FsPickedFile[]>();
        mocks.pickFiles.mockReturnValue(pending.promise);
        const hook = await ready();
        const running = hook.handleImportExchange('csv');
        mocks.project.projectGeneration++;
        if (variant !== 'same path') mocks.project.projectPath = variant === 'closed' ? undefined : '/B';
        render('fr', false);
        pending.resolve([file()]);
        await running;
        expect(render().exchangeReview).toBeUndefined();
        expect(mocks.edit).not.toHaveBeenCalled();
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('retires a reviewed confirmation immediately when locale or project identity changes', async () => {
        const hook = await ready();
        await hook.handleImportExchange('csv');
        const old = render();
        render('de', false);
        await old.confirmExchangeImport();
        expect(mocks.edit).not.toHaveBeenCalled();
        expect(render('de').exchangeReview).toBeUndefined();
    });

    it('exports the visible current draft as create-only CSV with the live session guard', async () => {
        mocks.bundle.namespaces.intro.greeting = '=literal draft';
        const hook = await ready();
        await hook.handleExportExchange('csv', buildLocalizationPanelRows(mocks.project, mocks.bundle));
        expect(mocks.write).toHaveBeenCalledOnce();
        const [path, text, options, current] = mocks.write.mock.calls[0];
        expect(path).toBe('/exports/fr.translator.csv');
        expect(options).toEqual({ createOnly: true });
        expect(parseLocalizationCsv(text).entries[0].value).toBe('=literal draft');
        expect(current?.()).toBe(true);
        mocks.project.projectGeneration++;
        expect(current?.()).toBe(false);
    });

    it('does not write when the project changes while selecting an export directory', async () => {
        const pending = deferred<string | undefined>();
        mocks.pickDirectory.mockReturnValue(pending.promise);
        const hook = await ready();
        const running = hook.handleExportExchange('csv', buildLocalizationPanelRows(mocks.project, mocks.bundle));
        mocks.project.projectGeneration++;
        pending.resolve('/exports');
        await running;
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('downloads CSV in the browser without selecting or writing a project folder', async () => {
        mocks.desktop = false;
        const hook = await ready();
        await hook.handleExportExchange('csv', buildLocalizationPanelRows(mocks.project, mocks.bundle));
        expect(mocks.download).toHaveBeenCalledWith(expect.any(String), 'fr.translator.csv', 'text/csv');
        expect(mocks.pickDirectory).not.toHaveBeenCalled();
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it.each([['po', 'po', 'msgstr "Bonjour"'], ['xliff', 'xlf', '<target>Bonjour</target>']] as const)(
        'exports %s through the same native create-only write',
        async (format, extension, content) => {
            const hook = await ready();
            await hook.handleExportExchange(format, buildLocalizationPanelRows(mocks.project, mocks.bundle));
            expect(mocks.write).toHaveBeenCalledOnce();
            const [path, text, options, current] = mocks.write.mock.calls[0];
            expect(path).toBe(`/exports/fr.translator.${extension}`);
            expect(text).toContain(content);
            expect(options?.createOnly).toBe(true);
            expect(current?.()).toBe(true);
        },
    );

    it('counts an intentional empty target as a change when no translation was present', async () => {
        mocks.bundle = { locale: 'fr', namespaces: {} };
        const text = createLocalizationPo({
            entries: [{ kind: 'dialogue', lineId: 'greeting', namespace: 'intro', sourceText: 'Hello', value: '' }], locale: 'fr',
        });
        mocks.pickFiles.mockResolvedValue([{ bytes: new TextEncoder().encode(text), name: 'fr.po' }]);
        const hook = await ready();
        await hook.handleImportExchange('po');
        expect(render().exchangeReview?.review.changes).toHaveLength(1);
        await render().confirmExchangeImport();
        expect(mocks.bundle.namespaces).toEqual({ intro: { greeting: '' } });
        expect(mocks.save).not.toHaveBeenCalled();
    });

    it('keeps the existing JSON export available with its original filename and document shape', async () => {
        const hook = await ready();
        await hook.handleExport(buildLocalizationPanelRows(mocks.project, mocks.bundle));
        const [path, text, options] = mocks.write.mock.calls[0];
        expect(path).toBe('/exports/fr.translator.json');
        expect(JSON.parse(text)).toMatchObject({ entries: [{ lineId: 'greeting', sourceText: 'Hello', value: 'Bonjour' }], type: 'zerith.localizationRoundTrip' });
        expect(options?.createOnly).toBe(true);
    });
});


describe('localization draft identities', () => {
    it('reports deletion of own special keys without reading inherited entries', async () => {
        mocks.saved = { locale: 'fr', namespaces: Object.fromEntries([['__proto__', { constructor: 'Saved' }]]) };
        mocks.bundle = { locale: 'fr', namespaces: {} };
        const hook = await ready();
        expect(hook.draftValues).toEqual({ [localizationEntryKey('__proto__', 'constructor')]: '' });
    });

    it('keeps formerly colliding row edits independent', async () => {
        mocks.project.sceneNamespaces = { first: 'a:b', second: 'a' };
        mocks.project.scenes = { first: [{ lineId: 'c', text: 'First', type: 'dialogue' }], second: [{ lineId: 'b:c', text: 'Second', type: 'dialogue' }] };
        mocks.saved = { locale: 'fr', namespaces: {} };
        mocks.bundle = structuredClone(mocks.saved);
        const hook = await ready();
        hook.handleDraftChange(localizationEntryKey('a:b', 'c'), 'One');
        render().handleDraftChange(localizationEntryKey('a', 'b:c'), 'Two');
        expect(render().draftValues).toEqual({ [localizationEntryKey('a:b', 'c')]: 'One', [localizationEntryKey('a', 'b:c')]: 'Two' });
        expect(mocks.bundle.namespaces).toEqual({ a: { 'b:c': 'Two' }, 'a:b': { c: 'One' } });
    });
});


describe('localization source review and JSON staging', () => {
    it('stages legacy JSON without editing, then clears only changed target review markers on confirmation', async () => {
        mocks.bundle.sourceHashes = { intro: { greeting: 'sha256-v1:' + 'a'.repeat(64), keep: 'future:keep' } };
        mocks.pickFiles.mockResolvedValue([{ bytes: new TextEncoder().encode(JSON.stringify({ entries: [{ lineId: 'greeting', namespace: 'intro', value: 'Salut' }], locale: 'fr' })), name: 'fr.json' }]);
        const hook = await ready();
        await hook.handleImport();
        expect(render().jsonReview?.review.untracked).toBe(1);
        expect(mocks.edit).not.toHaveBeenCalled();
        await render().confirmJsonImport();
        expect(mocks.bundle.namespaces.intro.greeting).toBe('Salut');
        expect(mocks.bundle.sourceHashes).toEqual({ intro: { keep: 'future:keep' } });
        expect(mocks.save).not.toHaveBeenCalled();
    });

    it.each(['source', 'target', 'marker', 'reopen'] as const)('refuses JSON confirmation after %s replacement', async variant => {
        mocks.pickFiles.mockResolvedValue([{ bytes: new TextEncoder().encode(JSON.stringify({ entries: [{ lineId: 'greeting', namespace: 'intro', value: 'Salut' }] })), name: 'fr.json' }]);
        const hook = await ready();
        await hook.handleImport();
        if (variant === 'source') mocks.project.scenes.intro[0].text = 'New';
        if (variant === 'target') mocks.bundle.namespaces.intro.greeting = 'New';
        if (variant === 'marker') mocks.bundle.sourceHashes = { intro: { greeting: 'future:new' } };
        if (variant === 'reopen') mocks.tab = { dirty: false };
        const before = structuredClone(mocks.bundle);
        await render().confirmJsonImport();
        expect(render().status?.kind).toBe('error');
        expect(mocks.bundle).toEqual(before);
        if (variant === 'reopen') expect(mocks.edit).not.toHaveBeenCalled();
    });

    it('explicitly marks only the fresh selected source and makes review metadata dirty without changing targets', async () => {
        const hook = await ready();
        const rows = buildLocalizationPanelRows(mocks.project, mocks.bundle);
        await hook.handleMarkReviewed(rows);
        expect(render().selectedBundle?.sourceHashes?.intro.greeting).toBe(rows[0].sourceHash);
        expect(render().draftValues).toEqual({ [localizationEntryKey('intro', 'greeting')]: 'Bonjour' });
        expect(mocks.bundle.namespaces.intro.greeting).toBe('Bonjour');
        expect(mocks.save).not.toHaveBeenCalled();
        mocks.project.scenes.intro[0].text = 'Changed';
        await render().handleMarkReviewed(rows);
        expect(render().status?.kind).toBe('error');
        expect(mocks.bundle.sourceHashes?.intro.greeting).toBe(rows[0].sourceHash);
    });

    it('allows translation editing while invalid source blocks marking, filling, pruning and staging imports', async () => {
        const hook = await ready();
        mocks.sourceProblem = 'Invalid source';
        hook.handleDraftChange(localizationEntryKey('intro', 'greeting'), 'Edit');
        expect(mocks.bundle.namespaces.intro.greeting).toBe('Edit');
        mocks.edit.mockClear();
        const rows = buildLocalizationPanelRows(mocks.project, mocks.bundle);
        await render().handleMarkReviewed(rows);
        await render().handleFillMissing(rows);
        await render().handlePrune(rows);
        await render().handleImportExchange('csv');
        expect(mocks.edit).not.toHaveBeenCalled();
        expect(mocks.save).not.toHaveBeenCalled();
        expect(render().status?.kind).toBe('error');
    });

    it('rechecks newly used IDs before prune confirmation', async () => {
        mocks.bundle.namespaces.intro.unused = 'Keep';
        const hook = await ready();
        const rows = buildLocalizationPanelRows(mocks.project, mocks.bundle);
        mocks.project.scenes.intro.push({ lineId: 'unused', text: 'Now used', type: 'dialogue' });
        await hook.handlePrune(rows);
        expect(mocks.bundle.namespaces.intro.unused).toBe('Keep');
        expect(mocks.save).not.toHaveBeenCalled();
        expect(render().status?.kind).toBe('error');
    });
});


it('can create the first locale from fresh source without needing an already selected backing locale', async () => {
    render('');
    await Promise.resolve();
    const hook = render('');
    const callback = vi.fn();
    await hook.handleAddLocale('new', buildLocalizationPanelRows(mocks.project), callback);
    expect(mocks.create).toHaveBeenCalledWith('new', expect.objectContaining({ namespaces: { intro: { greeting: 'Hello' } } }));
    expect(callback).toHaveBeenCalledOnce();
});


describe('new pseudo locale creation workflow', () => {
    it('generates a distinct source-derived locale through protected creation, preserving targets/default/review metadata', async () => {
        mocks.bundle.sourceHashes = { intro: { greeting: 'future:keep' } };
        const before = structuredClone(mocks.bundle);
        const hook = await ready();
        const created = vi.fn();
        await hook.handleCreatePseudoLocale('qps-ploc', 30, created);
        expect(mocks.create).toHaveBeenCalledOnce();
        const [locale, bundle, options] = mocks.create.mock.calls[0] as [string, LocaleBundle, { isCurrent: () => boolean; preserveDefault: boolean }];
        expect(locale).toBe('qps-ploc');
        expect(bundle.namespaces.intro.greeting).not.toBe('Hello');
        expect(Object.hasOwn(bundle, 'sourceHashes')).toBe(false);
        expect(options.preserveDefault).toBe(true); expect(options.isCurrent()).toBe(true);
        expect(mocks.bundle).toEqual(before);
        expect(mocks.edit).not.toHaveBeenCalled(); expect(mocks.write).not.toHaveBeenCalled();
        expect(created).toHaveBeenCalledOnce();
        mocks.project.scenes.intro[0].text = 'New source';
        expect(options.isCurrent()).toBe(false);
    });

    it.each(['invalid source', 'conflict', 'budget', 'graphemes'] as const)('refuses %s before locale creation or target edits', async variant => {
        if (variant === 'invalid source') mocks.sourceProblem = 'Invalid current writer source';
        if (variant === 'conflict') mocks.project.scenes.intro.push({ lineId: 'greeting', text: 'Conflicting', type: 'dialogue' });
        if (variant === 'budget') mocks.project.scenes.intro[0].text = 'x'.repeat(65_537);
        if (variant === 'graphemes') vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
        try {
            const hook = await ready();
            await hook.handleCreatePseudoLocale('qps-ploc', 30, vi.fn());
            expect(render().status?.kind).toBe('error');
            expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.edit).not.toHaveBeenCalled();
        } finally { vi.unstubAllGlobals(); }
    });

    it('keeps creation callbacks and source ownership retired across same-path project replacement', async () => {
        const pending = deferred<void>();
        mocks.create.mockReturnValue(pending.promise);
        const created = vi.fn();
        const hook = await ready();
        const running = hook.handleCreatePseudoLocale('qps-ploc', 30, created);
        const options = mocks.create.mock.calls[0][2] as { isCurrent: () => boolean };
        mocks.project.projectGeneration++; render('', false);
        expect(options.isCurrent()).toBe(false);
        pending.resolve(); await running;
        expect(created).not.toHaveBeenCalled();
    });
});
