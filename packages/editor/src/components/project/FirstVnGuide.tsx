import type { ReactNode } from 'react';

import { FIRST_VN_CHARACTERS, FIRST_VN_PATH, FIRST_VN_SCENE } from '../../services/firstVn/constants';
import { fsJoin } from '../../services/fs';
import { openLocalizationWorkbenchTab } from '../../services/localizationWorkbench';
import { openJsonEntry } from '../../services/openProjectEntry';
import { openWriterSceneDocument } from '../../services/sceneDocuments/open';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { editorTheme as t } from '../../theme/editorTheme';
import { canonicalPathForComparison } from '../../utils/pathComparison';
import { DOCK_PANELS } from '../layout/dock/dockPanelIds';
import { sharedStyles } from '../layout/workbench/EditorSharedUI';

type GuideContext = { root: string; tabId: string };
type Step = { action: (context: GuideContext) => unknown; actionLabel: string; body: ReactNode; title: string };

const steps: readonly Step[] = [
    {
        action: () => useEditorStore.getState().openNewProjectModal('first-vn'),
        actionLabel: 'Create tutorial project',
        body: <>Choose a new or empty folder for <strong>A Morning at the Studio</strong>. The project includes a short Writer scene, a character, and a music loop.</>,
        title: 'Create a project',
    },
    {
        action: context => openGuideFile(context, FIRST_VN_CHARACTERS, 'timeline'),
        actionLabel: 'Open characters',
        body: <>Select <code>aria</code> and set <strong>Display Name</strong> to <strong>Aria Vale</strong>. Click <strong>Apply</strong>. The scene uses <code>aria</code> as her ID and includes her <code>normal</code> and <code>smile</code> poses.</>,
        title: 'Introduce Aria',
    },
    {
        action: context => openGuideFile(context, FIRST_VN_PATH, 'json'),
        actionLabel: 'Open Writer scene',
        body: <>Edit the greeting with <code>lineId="welcome"</code> and use <strong>File → Save</strong>. Keep the line ID so the translation can find it. Indented lines under each option belong to that branch.</>,
        title: 'Write a line and a choice',
    },
    {
        action: context => openGuideFile(context, FIRST_VN_PATH, 'timeline'),
        actionLabel: 'Open scene for Preview',
        body: <>Click <strong>Play Preview</strong>. The music plays during the greeting and stops at the choice. Choose <strong>Sketch the room</strong> to see Aria smile, then click <strong>Stop Preview</strong>.</>,
        title: 'Play the scene',
    },
    {
        action: () => openLocalizationWorkbenchTab({ namespace: FIRST_VN_SCENE, query: 'welcome' }),
        actionLabel: 'Open Localization',
        body: <>Add <code>fr</code> using <strong>New locale</strong>. In the <code>welcome</code> row, enter <strong>Bienvenue à l’atelier.</strong> and click <strong>Save Locale</strong>. In Preview or the exported Player, select <code>fr</code> to try it.</>,
        title: 'Translate the greeting',
    },
    {
        action: () => globalThis.dispatchEvent(new CustomEvent('zerith:dock-select', { detail: DOCK_PANELS.playtests })),
        actionLabel: 'Open Playtests',
        body: <>Name the playtest <strong>Studio choice</strong>. Select <code>first_vn</code> and set <strong>Starting command</strong> to <strong>5</strong> to begin just before the choice. Click <strong>Check save and load</strong> to verify it in a separate run.</>,
        title: 'Check a save',
    },
    {
        action: () => useEditorStore.getState().openExportGameModal(),
        actionLabel: 'Open Export Game',
        body: <>Choose <strong>Itch.io HTML5</strong> and export a ZIP. In the exported Player, save at the choice, reload, then use <strong>Load</strong> to try the other branch. The ZIP is ready to upload as an HTML game on itch.io.</>,
        title: 'Export the browser game',
    },
];

export function FirstVnGuide({ step, tabId, uiScale }: { step: number; tabId: string; uiScale: number }) {
    const project = useProjectStore(state => state.projectPath);
    const manifest = useProjectStore(state => state.manifest);
    const scene = useProjectStore(state => state.scenePaths[FIRST_VN_SCENE]);
    const ready = Boolean(project && scene && manifest?.scenes?.[FIRST_VN_SCENE] === FIRST_VN_PATH && manifest.characters === FIRST_VN_CHARACTERS);
    const index = ready ? Math.max(1, Math.min(step, steps.length - 1)) : 0;
    const current = steps[index];
    const next = index + 1 < steps.length;
    const goTo = (tutorialStep: number) => useWorkbenchStore.setState(state => ({
        tabs: state.tabs.map(tab => tab.id === tabId && tab.kind === 'firstVnGuide' ? { ...tab, tutorialStep } : tab),
    }));

    return (
        <div style={{ color: t.text.primary, height: '100%', overflow: 'auto', padding: `${16 * uiScale}px` }}>
            <section aria-label="Your First Visual Novel" style={{ ...sharedStyles.panel(uiScale), display: 'grid', gap: `${12 * uiScale}px`, maxWidth: `${640 * uiScale}px` }}>
                <div aria-live="polite" role="status" style={{ color: t.text.muted, fontSize: `${12 * uiScale}px` }}>Step {index + 1} of {steps.length}</div>
                <h2 style={{ fontSize: `${19 * uiScale}px`, margin: 0 }}>{current.title}</h2>
                <p style={{ fontSize: `${14 * uiScale}px`, lineHeight: 1.55, margin: 0 }}>{current.body}</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: `${8 * uiScale}px` }}>
                    <button className="toolbar-btn" onClick={() => { void current.action({ root: project ?? '', tabId }); }} style={sharedStyles.primaryButton(uiScale)} type="button">{current.actionLabel}</button>
                    {index > 1 && <button className="toolbar-btn" onClick={() => goTo(index - 1)} style={sharedStyles.secondaryButton(uiScale)} type="button">Previous</button>}
                    {ready && next && <button className="toolbar-btn" onClick={() => goTo(index + 1)} style={sharedStyles.secondaryButton(uiScale)} type="button">Next</button>}
                </div>
            </section>
        </div>
    );
}

async function openGuideFile({ root, tabId }: GuideContext, path: string, forceView: 'json' | 'timeline') {
    const { projectGeneration } = useProjectStore.getState();
    let retired = false;
    let destination: string | undefined;
    const unsubscribe = useWorkbenchStore.subscribe(state => {
        if (state.activeTabId === tabId) return;
        const active = state.activeTab()?.path;
        if (!destination || !active || canonicalPathForComparison(active) !== destination) retired = true;
    });
    const ownsProject = () => {
        const project = useProjectStore.getState();
        return !retired && project.projectGeneration === projectGeneration && project.projectPath === root;
    };
    const ownsGuide = () => ownsProject() && useWorkbenchStore.getState().activeTabId === tabId;
    try {
        const target = await fsJoin(root, ...path.slice(1).split('/'));
        if (!ownsGuide()) return;
        destination = canonicalPathForComparison(target);
        if (path === FIRST_VN_PATH) {
            if (await openWriterSceneDocument(target, forceView, ownsProject) && ownsProject()) {
                globalThis.dispatchEvent(new CustomEvent('zerith:dock-select', { detail: DOCK_PANELS.editor }));
            }
        } else await openJsonEntry(target, { forceView }, ownsGuide);
    } catch (error) {
        if (ownsGuide()) useEditorStore.getState().announceOperationStatus(error instanceof Error ? error.message : 'Could not open the tutorial file.', 'error');
    } finally { unsubscribe(); }
}
