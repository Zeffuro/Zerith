import { DOCK_PANELS } from '../../components/layout/dock/dockPanelIds';
import { executeWorkbenchOpenAction } from '../../store/actions/workbenchOpenActions';
import { makeTabId } from '../../store/useWorkbenchStore';

export function openFirstVnGuide(): void {
    const path = 'guide:first-vn';
    executeWorkbenchOpenAction({ action: 'openTab', tab: { id: makeTabId('firstVnGuide', path), kind: 'firstVnGuide', path, title: 'Your First Visual Novel' } });
    globalThis.dispatchEvent(new CustomEvent('zerith:dock-select', { detail: DOCK_PANELS.editor }));
}
