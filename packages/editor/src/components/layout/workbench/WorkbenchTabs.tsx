import { X } from 'lucide-react';
import { type KeyboardEvent, useMemo, useRef, useState } from 'react';

import { activateWorkbenchTab } from '../../../services/activateWorkbenchTab';
import { executeWorkbenchTabAction } from '../../../store/actions/workbenchTabActions';
import { useProjectStore } from '../../../store/storeBootstrap';
import { useEditorStore } from '../../../store/useEditorStore';
import { useWorkbenchStore } from '../../../store/useWorkbenchStore';
import { editorTheme as t } from '../../../theme/editorTheme';
import { contextMenuAnchor, type ContextMenuAnchor, finishContextMenu, isContextMenuKey, KeyboardContextMenu } from '../KeyboardContextMenu';

type ContextMenuState = (ContextMenuAnchor & {
    onClose: () => void;
    tabId: string;
}) | undefined;

export const WORKBENCH_PANEL_DOM_ID = 'zerith-workbench-panel';

export function workbenchTabDomId(id: string): string {
    return `zerith-workbench-tab-${encodeURIComponent(id)}`;
}

export function WorkbenchTabs() {
    const uiScale = useEditorStore((s) => s.uiScale);
    const dirtyFiles = useProjectStore((state) => state.dirtyFiles);

    const { activeTabId, tabs } = useWorkbenchStore();

    const [context, setContext] = useState<ContextMenuState>();

    const [dragTabId, setDragTabId] = useState<string | undefined>();
    const [dropIndex, setDropIndex] = useState<number | undefined>();

    const stripReference = useRef<HTMLDivElement | undefined>(undefined);

    const tabIndexById = useMemo(
        () => new Map(tabs.map((tab, index) => [tab.id, index])),
        [tabs]
    );

    if (tabs.length === 0) return;

    const focusTab = (id: string) => {
        const elements = stripReference.current?.querySelectorAll<HTMLElement>('[role="tab"]');
        if (elements) [...elements].find(tab => tab.id === workbenchTabDomId(id))?.focus();
    };
    const closeTab = (tabId: string) => {
        const hadFocus = Boolean(stripReference.current?.contains(document.activeElement));
        executeWorkbenchTabAction({ action: 'close', tabId });
        if (!hadFocus) return;
        const nextId = useWorkbenchStore.getState().activeTabId;
        if (nextId) focusTab(nextId);
        else document.querySelector<HTMLElement>('button[title="Open Project"]')?.focus();
    };
    const openContextMenu = (anchor: ContextMenuAnchor, tabId: string) => {
        setContext({ ...anchor, onClose: () => setContext(undefined), tabId });
        executeWorkbenchTabAction({ action: 'activate', tabId });
    };
    const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        if (isContextMenuKey(event) || event.key === 'Delete') {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Delete') closeTab(tabs[index].id);
            else openContextMenu(contextMenuAnchor(event), tabs[index].id);
            return;
        }

        let nextIndex: number;
        switch (event.key) {
            case 'ArrowLeft': {
                nextIndex = (index - 1 + tabs.length) % tabs.length;
                break;
            }
            case 'ArrowRight': {
                nextIndex = (index + 1) % tabs.length;
                break;
            }
            case 'End': {
                nextIndex = tabs.length - 1;
                break;
            }
            case 'Home': {
                nextIndex = 0;
                break;
            }
            default: {
                return;
            }
        }
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        const next = tabs[nextIndex];
        if (nextIndex !== index) {
            focusTab(next.id);
            void activateWorkbenchTab(next.id);
        }
    };
    const contextualIndex = context ? tabIndexById.get(context.tabId) : undefined;

    const menuButtonStyle: React.CSSProperties = {
        background: 'transparent',
        border: 'none',
        borderRadius: t.radius.sm,
        color: t.text.normal,
        cursor: 'pointer',
        fontSize: `${12 * uiScale}px`,
        padding: `${6 * uiScale}px ${8 * uiScale}px`,
        textAlign: 'left',
        width: '100%',
    };

    const tabStrip = (
        <div
            aria-label="Open files"
            className="zerith-scrollbar"
            onDragEnd={() => {
                setDragTabId(undefined);
                setDropIndex(undefined);
            }}
            onDragOver={(event) => {
                if (!dragTabId) return;
                event.preventDefault();

                const target = (event.target as Element | null)?.closest<HTMLElement>('[data-tab-id]');
                if (!target) {
                    setDropIndex(tabs.length);
                    return;
                }

                const targetId = target.dataset.tabId;
                if (!targetId) return;
                const index = tabIndexById.get(targetId);
                if (index === undefined) return;

                const rect = target.getBoundingClientRect();
                const before = event.clientX < rect.left + rect.width / 2;
                setDropIndex(before ? index : index + 1);
            }}
            onDrop={(event) => {
                if (!dragTabId || dropIndex === undefined) return;
                event.preventDefault();
                executeWorkbenchTabAction({ action: 'reorder', fromId: dragTabId, toIndex: dropIndex });
                setDragTabId(undefined);
                setDropIndex(undefined);
            }}
            ref={(element) => {
                stripReference.current = element ?? undefined;
            }}
            role="tablist"
            style={{
                alignItems: 'center',
                background: t.bg.panel,
                borderBottom: `1px solid ${t.border.subtle}`,
                display: 'flex',
                gap: `${2 * uiScale}px`,
                overflowX: 'auto',
                padding: `${4 * uiScale}px`,
                position: 'relative',
            }}
        >
            {tabs.map((tab, index) => {
                const active = tab.id === (activeTabId ?? tabs[0].id);
                const dirty = Boolean(tab.dirty || dirtyFiles.has(tab.path));
                const showDropBefore = dropIndex === index;
                const showDropAfter = dropIndex === index + 1 && index === tabs.length - 1;

                return (
                    <div key={tab.id} style={{ alignItems: 'stretch', display: 'flex' }}>
                        {showDropBefore && (
                            <div
                                style={{
                                    background: t.accent.primary,
                                    borderRadius: 2,
                                    marginRight: 2,
                                    width: 2,
                                }}
                            />
                        )}

                        <div
                            data-tab-id={tab.id}
                            draggable
                            onClick={() => void activateWorkbenchTab(tab.id)}
                            onContextMenu={(event) => {
                                event.preventDefault();
                                const anchor = contextMenuAnchor(event);
                                const opener = event.currentTarget.querySelector('button[role="tab"]');
                                if (opener instanceof HTMLElement) openContextMenu({ ...anchor, opener }, tab.id);
                            }}
                            onDragStart={(event) => {
                                setDragTabId(tab.id);
                                event.dataTransfer.effectAllowed = 'move';
                                event.dataTransfer.setData('text/plain', tab.id);
                            }}
                            style={{
                                alignItems: 'center',
                                background: active ? t.bg.selected : t.bg.panelAlt,
                                border: `1px solid ${active ? t.border.accent : t.border.subtle}`,
                                borderRadius: t.radius.sm,
                                color: active ? t.text.primary : t.text.normal,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                gap: `${6 * uiScale}px`,
                                padding: `${4 * uiScale}px ${8 * uiScale}px`,
                                userSelect: 'none',
                                whiteSpace: 'nowrap',
                            }}
                            title={dirty ? `${tab.path} (unsaved changes)` : tab.path}
                        >
                            <button
                                aria-controls={WORKBENCH_PANEL_DOM_ID}
                                aria-keyshortcuts="Shift+F10 Delete"
                                aria-selected={active}
                                id={workbenchTabDomId(tab.id)}
                                onKeyDown={(event) => onTabKeyDown(event, index)}
                                role="tab"
                                style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: `${12 * uiScale}px`, padding: 0 }}
                                tabIndex={active ? 0 : -1}
                                type="button"
                            >
                                {tab.title}
                                {dirty ? <span aria-label="Unsaved changes" style={{ color: t.accent.yellow, marginLeft: `${4 * uiScale}px` }}>*</span> : undefined}
                            </button>

                            <button
                                aria-label={`Close ${tab.title}`}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    closeTab(tab.id);
                                }}
                                style={{
                                    alignItems: 'center',
                                    background: 'transparent',
                                    border: 'none',
                                    color: t.text.muted,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    padding: 0,
                                }}
                                tabIndex={active ? 0 : -1}
                                title="Close"
                                type="button"
                            >
                                <X size={12 * uiScale} />
                            </button>
                        </div>

                        {showDropAfter && (
                            <div
                                style={{
                                    background: t.accent.primary,
                                    borderRadius: 2,
                                    marginLeft: 2,
                                    width: 2,
                                }}
                            />
                        )}
                    </div>
                );
            })}

        </div>
    );

    return (
        <>
            {tabStrip}
            {context && contextualIndex !== undefined && (
                <KeyboardContextMenu
                    label="Open file actions"
                    menu={context}
                    style={{
                        background: t.bg.popup,
                        border: `1px solid ${t.border.normal}`,
                        borderRadius: t.radius.md,
                        boxShadow: t.shadow.popupStrong,
                        left: context.x,
                        minWidth: `${180 * uiScale}px`,
                        padding: `${6 * uiScale}px`,
                        position: 'fixed',
                        top: context.y,
                        zIndex: 5000,
                    }}
                >
                    <button
                        onClick={() => {
                            finishContextMenu(context);
                            closeTab(context.tabId);
                        }}
                        style={menuButtonStyle}
                    >
                        Close
                    </button>

                    <button
                        onClick={() => {
                            finishContextMenu(context);
                            executeWorkbenchTabAction({ action: 'closeOthers', tabId: context.tabId });
                        }}
                        style={menuButtonStyle}
                    >
                        Close Others
                    </button>

                    <button
                        onClick={() => {
                            finishContextMenu(context);
                            executeWorkbenchTabAction({ action: 'closeToRight', tabId: context.tabId });
                        }}
                        style={menuButtonStyle}
                    >
                        Close Tabs to Right
                    </button>
                    <button disabled={contextualIndex === 0} onClick={() => {
                        finishContextMenu(context);
                        executeWorkbenchTabAction({ action: 'reorder', fromId: context.tabId, toIndex: contextualIndex - 1 });
                    }} style={menuButtonStyle} type="button">Move Tab Left</button>
                    <button disabled={contextualIndex === tabs.length - 1} onClick={() => {
                        finishContextMenu(context);
                        executeWorkbenchTabAction({ action: 'reorder', fromId: context.tabId, toIndex: contextualIndex + 2 });
                    }} style={menuButtonStyle} type="button">Move Tab Right</button>
                </KeyboardContextMenu>
            )}
        </>
    );
}
