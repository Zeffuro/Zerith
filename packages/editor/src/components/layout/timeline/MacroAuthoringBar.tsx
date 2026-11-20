import { useState } from 'react';

import { useProjectStore } from '../../../store/storeBootstrap';
import { toolbarButtonStyle } from '../../../theme/styleHelpers';
import { CompositionPresetDialog } from './CompositionPresetDialog';

export function MacroAuthoringBar({ uiScale }: { uiScale: number }) {
    const activeFile = useProjectStore(state => state.activeFile);
    const generation = useProjectStore(state => state.projectGeneration);
    const addMacroEntry = useProjectStore(state => state.addMacroEntry);
    const [editing, setEditing] = useState<{ file: string; generation: number }>();
    const isOpen = editing !== undefined && editing.file === activeFile && editing.generation === generation;

    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button className="toolbar-btn" onClick={() => addMacroEntry()} style={toolbarButtonStyle(uiScale)} type="button">
                + Add Macro
            </button>
            <button
                className="toolbar-btn"
                disabled={!activeFile}
                onClick={() => { if (activeFile) setEditing({ file: activeFile, generation }); }}
                style={toolbarButtonStyle(uiScale, !activeFile)}
                type="button"
            >
                Composition presets…
            </button>
            {isOpen && <CompositionPresetDialog {...editing} onClose={() => setEditing(undefined)} uiScale={uiScale} />}
        </div>
    );
}
