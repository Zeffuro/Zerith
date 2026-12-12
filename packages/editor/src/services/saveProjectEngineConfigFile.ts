import { EngineConfigSchema } from '@zeffuro/zerith-core/schemas';

import { useProjectStore } from '../store/storeBootstrap';
import { isProjectEngineConfigPath } from './openProjectEntry/pathHelpers';
import { saveWorkbenchTextFile } from './saveWorkbenchFile';

export async function saveProjectEngineConfigFile(path: string, content: string): Promise<void> {
    EngineConfigSchema.parse(JSON.parse(content) as unknown);
    const { projectGeneration, projectPath } = useProjectStore.getState();
    const isCurrent = () => {
        const current = useProjectStore.getState();
        return current.projectGeneration === projectGeneration && current.projectPath === projectPath;
    };
    await saveWorkbenchTextFile(path, content, isCurrent, {
        onSaved: () => {
            if (isProjectEngineConfigPath(path, projectPath)) useProjectStore.getState().bumpTreeRevision();
        },
    });
}
