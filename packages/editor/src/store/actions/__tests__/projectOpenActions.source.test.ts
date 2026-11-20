import { beforeEach, expect, it, vi } from 'vitest';

import './projectOpenActions.test-utilities';
import { executeProjectOpenAction } from '../projectOpenActions';
import { resetProjectOpenMocks, storeMocks } from './projectOpenActions.test-utilities';

beforeEach(resetProjectOpenMocks);

it.each(['script', 'macros'] as const)('does not publish remaining old %s metadata after an adoption callback retires the owner', kind => {
    let current = true;
    const project = Object.assign(storeMocks.projectState, {
        setActiveFile: vi.fn(), setActiveMacroName: vi.fn(), setEditingAllMacrosFile: vi.fn(), setMacroEntries: vi.fn(),
    });
    const retire = () => { current = false; project.projectGeneration++; };
    if (kind === 'script') project.setActiveFile.mockImplementationOnce(retire);
    else project.setActiveMacroName.mockImplementationOnce(retire);
    executeProjectOpenAction(kind === 'script' ? { action: 'applyScriptFile', path: '/old.json', script: [] }
        : { action: 'applyMacrosFile', entries: [], path: '/old-macros.json' }, () => current);
    expect(project.setEditingAllMacrosFile).not.toHaveBeenCalled(); expect(project.setMacroEntries).not.toHaveBeenCalled();
    if (kind === 'script') { expect(project.setActiveFile).toHaveBeenCalledOnce(); expect(project.setActiveMacroName).not.toHaveBeenCalled(); }
    else { expect(project.setActiveMacroName).toHaveBeenCalledOnce(); expect(project.setActiveFile).not.toHaveBeenCalled(); }
});
