import { CheckCircle2, FolderOpen } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { useBackdropDismissal } from '../../hooks/useBackdropDismissal';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import {
    getNewProjectTemplateDefaultName,
    NEW_PROJECT_TEMPLATES,
    type NewProjectTemplateId,
} from '../../services/createNewProject';
import { openFirstVnGuide } from '../../services/firstVn/guide';
import { fsPickDirectory } from '../../services/fs';
import { basenameFromPath, openProjectEntry } from '../../services/openProjectEntry';
import { isTauriRuntime } from '../../services/runtime/runtimeEnvironment';
import { createAndOpenNewProject } from '../../store/actions/projectDestinationActions';
import { projectRootFromManifestPath } from '../../store/project/projectPreparation';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { editorTheme as t } from '../../theme/editorTheme';
import { styles } from '../../theme/styleHelpers';
import { openInitialProjectEntry as openInitialProjectEntryModel } from '../tools/commandPaletteModel';

export function NewProjectModal() {
    const addRecentProject = useEditorStore((state) => state.addRecentProject);
    const closeNewProjectModal = useEditorStore((state) => state.closeNewProjectModal);
    const isOpen = useEditorStore((state) => state.isNewProjectModalOpen);
    const uiScale = useEditorStore((state) => state.uiScale);
    const modalGeneration = useEditorStore(state => state.newProjectModalGeneration);
    const requestedTemplate = useEditorStore(state => state.newProjectTemplateId);
    const browseSequence = useRef(0);
    const dialogReference = useRef<HTMLDivElement | null>(null);
    const descriptionId = useId();
    const statusId = useId();
    const titleId = useId();

    const [author, setAuthor] = useState('');
    const [directory, setDirectory] = useState('');
    const [isCreating, setIsCreating] = useState(false);
    const [name, setName] = useState(getNewProjectTemplateDefaultName('blank'));
    const [statusMessage, setStatusMessage] = useState<string | undefined>();
    const [templateId, setTemplateId] = useState<NewProjectTemplateId>('blank');

    useEffect(() => {
        browseSequence.current += 1;
        if (!isOpen) {
            return;
        }

        setAuthor('');
        setDirectory('');
        setIsCreating(false);
        setName(getNewProjectTemplateDefaultName(requestedTemplate));
        setStatusMessage(undefined);
        setTemplateId(requestedTemplate);
    }, [isOpen, modalGeneration, requestedTemplate]);

    useDialogFocusTrap({ active: isOpen, containerReference: dialogReference, onEscape: isCreating ? undefined : closeNewProjectModal });
    const backdropDismissal = useBackdropDismissal(closeNewProjectModal, { disabled: isCreating });

    if (!isOpen) {
        return;
    }

    const canCreate = directory.trim().length > 0 && name.trim().length > 0 && !isCreating;
    const selectedTemplate = NEW_PROJECT_TEMPLATES.find((template) => template.id === templateId)
        ?? NEW_PROJECT_TEMPLATES[0];

    const handleSelectTemplate = (nextTemplateId: NewProjectTemplateId) => {
        if (isCreating) {
            return;
        }

        const nextTemplate = NEW_PROJECT_TEMPLATES.find((template) => template.id === nextTemplateId)
            ?? selectedTemplate;
        setTemplateId(nextTemplateId);
        setStatusMessage(undefined);

        if (!name.trim() || name === selectedTemplate.defaultName) {
            setName(nextTemplate.defaultName);
        }
    };

    const handleBrowseDirectory = async () => {
        if (isCreating) return;

        const generation = useEditorStore.getState().newProjectModalGeneration;
        const sequence = ++browseSequence.current;
        try {
            const selectedDirectory = await fsPickDirectory('Select a project directory');

            if (!selectedDirectory || generation !== useEditorStore.getState().newProjectModalGeneration || sequence !== browseSequence.current) {
                return;
            }

            setDirectory(selectedDirectory);
            setStatusMessage(undefined);
        } catch (error) {
            console.error('Failed to open directory picker:', error);
            if (generation === useEditorStore.getState().newProjectModalGeneration && sequence === browseSequence.current) setStatusMessage(`Failed to open directory picker: ${error instanceof Error ? error.message : String(error)}`);
        }
    };

    const handleCreateProject = async () => {
        if (!canCreate) {
            return;
        }

        const generation = useEditorStore.getState().newProjectModalGeneration;
        browseSequence.current += 1;
        const isCurrent = () => generation === useEditorStore.getState().newProjectModalGeneration && useEditorStore.getState().isNewProjectModalOpen;
        setIsCreating(true);
        setStatusMessage('Creating project...');

        try {
            const result = await createAndOpenNewProject({
                author,
                directory,
                isCurrent,
                name,
                templateId,
            });

            if (!result || !useEditorStore.getState().isNewProjectModalOpen || generation !== useEditorStore.getState().newProjectModalGeneration) return;

            const projectGeneration = useProjectStore.getState().projectGeneration;
            const openedRoot = projectRootFromManifestPath(result.manifestPath);
            const ownsProject = () => {
                const project = useProjectStore.getState();
                return project.projectGeneration === projectGeneration && project.projectPath === openedRoot;
            };
            if (isTauriRuntime()) addRecentProject(result.manifestPath);
            if (ownsProject()) await openInitialNewProjectEntry(result.initialEntryPath);
            if (isCurrent()) {
                closeNewProjectModal();
                if (result.templateId === 'first-vn' && ownsProject()) openFirstVnGuide();
            }
        } catch (error) {
            console.error('Failed to create project:', error);
            if (isCurrent()) setStatusMessage(`Failed to create project: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            if (generation === useEditorStore.getState().newProjectModalGeneration) setIsCreating(false);
        }
    };

    return (
        <div
            {...backdropDismissal}
            style={{
                background: 'rgba(0, 0, 0, 0.45)',
                display: 'grid',
                inset: 0,
                placeItems: 'center',
                position: 'fixed',
                zIndex: 5400,
            }}
        >
            <div
                aria-busy={isCreating}
                aria-describedby={`${descriptionId} ${statusId}`}
                aria-labelledby={titleId}
                aria-modal="true"
                onClick={(event) => event.stopPropagation()}
                ref={dialogReference}
                role="dialog"
                style={{
                    background: t.bg.panel,
                    border: `1px solid ${t.border.normal}`,
                    borderRadius: t.radius.lg,
                    boxShadow: t.shadow.popupStrong,
                    color: t.text.primary,
                    display: 'grid',
                    gap: `${10 * uiScale}px`,
                    maxHeight: `calc(100vh - ${32 * uiScale}px)`,
                    overflow: 'auto',
                    padding: `${16 * uiScale}px`,
                    width: `min(${680 * uiScale}px, calc(100vw - ${32 * uiScale}px))`,
                }}
                tabIndex={-1}
            >
                <div id={titleId} style={{ fontSize: `${15 * uiScale}px`, fontWeight: 700 }}>New Project</div>
                <div id={descriptionId} style={{ color: t.text.muted, fontSize: `${12 * uiScale}px` }}>
                    {selectedTemplate.description}
                </div>

                <label style={{ display: 'grid', fontSize: `${12 * uiScale}px`, gap: `${4 * uiScale}px` }}>
                    Project Name
                    <input
                        disabled={isCreating}
                        onChange={(event) => setName(event.target.value)}
                        placeholder="My New Game"
                        style={styles.input(uiScale)}
                        value={name}
                    />
                </label>

                <label style={{ display: 'grid', fontSize: `${12 * uiScale}px`, gap: `${4 * uiScale}px` }}>
                    Author
                    <input
                        disabled={isCreating}
                        onChange={(event) => setAuthor(event.target.value)}
                        placeholder="Author"
                        style={styles.input(uiScale)}
                        value={author}
                    />
                </label>

                <div style={{ display: 'grid', fontSize: `${12 * uiScale}px`, gap: `${8 * uiScale}px` }}>
                    Template
                    <div
                        aria-label="Project template"
                        role="radiogroup"
                        style={{
                            display: 'grid',
                            gap: `${8 * uiScale}px`,
                            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        }}
                    >
                        {NEW_PROJECT_TEMPLATES.map((template) => (
                            <button
                                aria-checked={template.id === templateId}
                                disabled={isCreating}
                                key={template.id}
                                onClick={() => handleSelectTemplate(template.id)}
                                role="radio"
                                style={{
                                    ...styles.buttonBase(uiScale),
                                    alignItems: 'stretch',
                                    background: template.id === templateId ? t.bg.panelAlt : t.bg.panel,
                                    border: `1px solid ${template.id === templateId ? t.accent.primary : t.border.normal}`,
                                    display: 'grid',
                                    gap: `${6 * uiScale}px`,
                                    justifyItems: 'stretch',
                                    padding: `${10 * uiScale}px`,
                                    textAlign: 'left',
                                }}
                                type="button"
                            >
                                <span
                                    style={{
                                        alignItems: 'center',
                                        display: 'flex',
                                        gap: `${8 * uiScale}px`,
                                        justifyContent: 'space-between',
                                    }}
                                >
                                    <span style={{ color: t.text.primary, fontWeight: 700 }}>{template.label}</span>
                                    {template.id === templateId ? (
                                        <CheckCircle2
                                            aria-hidden
                                            size={15 * uiScale}
                                            style={{ color: t.accent.primary, flex: '0 0 auto' }}
                                        />
                                    ) : (
                                        <span style={{ color: t.text.muted, fontSize: `${11 * uiScale}px` }}>
                                            {template.category}
                                        </span>
                                    )}
                                </span>
                                <span style={{ color: t.text.normal, fontSize: `${12 * uiScale}px` }}>
                                    {template.summary}
                                </span>
                                <span
                                    style={{
                                        color: t.text.muted,
                                        display: 'flex',
                                        flexWrap: 'wrap',
                                        fontSize: `${11 * uiScale}px`,
                                        gap: `${6 * uiScale}px`,
                                    }}
                                >
                                    {template.tags.map((tag) => (
                                        <span key={tag}>{tag}</span>
                                    ))}
                                </span>
                            </button>
                        ))}
                    </div>
                    <div
                        style={{
                            borderTop: `1px solid ${t.border.normal}`,
                            display: 'grid',
                            gap: `${8 * uiScale}px`,
                            paddingTop: `${8 * uiScale}px`,
                        }}
                    >
                        {selectedTemplate.onboardingChecks.map((check) => (
                            <div
                                key={check.id}
                                style={{
                                    display: 'grid',
                                    gap: `${8 * uiScale}px`,
                                    gridTemplateColumns: 'auto 1fr',
                                }}
                            >
                                <CheckCircle2
                                    aria-hidden
                                    size={14 * uiScale}
                                    style={{ color: t.accent.primary, marginTop: `${1 * uiScale}px` }}
                                />
                                <div style={{ display: 'grid', gap: `${2 * uiScale}px` }}>
                                    <div style={{ color: t.text.primary, fontWeight: 700 }}>{check.label}</div>
                                    <div style={{ color: t.text.muted }}>{check.description}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>

                <label style={{ display: 'grid', fontSize: `${12 * uiScale}px`, gap: `${4 * uiScale}px` }}>
                    Project Directory
                    <div style={{ display: 'grid', gap: `${8 * uiScale}px`, gridTemplateColumns: '1fr auto' }}>
                        <input
                            disabled={isCreating}
                            onChange={(event) => setDirectory(event.target.value)}
                            placeholder="Select a new or empty project folder"
                            style={styles.input(uiScale)}
                            value={directory}
                        />
                        <button
                            disabled={isCreating}
                            onClick={() => {
                                void handleBrowseDirectory();
                            }}
                            style={{
                                ...styles.buttonBase(uiScale),
                                alignItems: 'center',
                                display: 'inline-flex',
                                gap: `${6 * uiScale}px`,
                            }}
                            type="button"
                        >
                            <FolderOpen aria-hidden size={14 * uiScale} />
                            Browse...
                        </button>
                    </div>
                </label>

                <div
                    aria-live="polite"
                    id={statusId}
                    role="status"
                    style={{ color: t.text.muted, fontSize: `${12 * uiScale}px`, minHeight: `${16 * uiScale}px` }}
                >
                    {statusMessage ?? `Choose a new or empty folder. ${selectedTemplate.label} opens ${selectedTemplate.initialEntry} after creation.`}
                </div>

                <div style={{ display: 'flex', gap: `${8 * uiScale}px`, justifyContent: 'flex-end' }}>
                    <button
                        disabled={isCreating}
                        onClick={closeNewProjectModal}
                        style={{ ...styles.buttonBase(uiScale) }}
                        type="button"
                    >
                        Cancel
                    </button>
                    <button
                        disabled={!canCreate}
                        onClick={() => {
                            void handleCreateProject();
                        }}
                        style={{
                            ...styles.buttonBase(uiScale),
                            alignItems: 'center',
                            background: canCreate ? t.accent.primary : t.bg.panelAlt,
                            border: 'none',
                            color: canCreate ? '#fff' : t.text.muted,
                            display: 'inline-flex',
                            gap: `${6 * uiScale}px`,
                        }}
                        type="button"
                    >
                        {!isCreating && <CheckCircle2 aria-hidden size={14 * uiScale} />}
                        {isCreating ? 'Creating...' : 'Create Project'}
                    </button>
                </div>
            </div>
        </div>
    );
}

async function openInitialNewProjectEntry(preferredPath?: string): Promise<void> {
    const { expandToPath, manifest, projectPath } = useProjectStore.getState();

    if (preferredPath) {
        expandToPath(preferredPath);
        await openProjectEntry(preferredPath, basenameFromPath(preferredPath), { forceView: 'timeline' });
        return;
    }

    await openInitialProjectEntryModel({
        expandToPath,
        manifest,
        openProjectEntry,
        projectPath,
    });
}
