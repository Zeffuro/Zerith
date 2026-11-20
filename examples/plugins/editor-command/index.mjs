const commandType = 'example.set-marker';

export default {
    manifest: {
        id: 'example.editor-marker',
        name: 'Editor Marker Starter',
        version: '1.0.0',
        pluginApiVersion: 1,
        entry: 'index.mjs',
        capabilities: ['commands'],
    },
    commands: [{
        type: commandType,
        label: 'Set Story Marker',
        createDefault: () => ({ type: commandType, value: 'Arrival' }),
        /** @param {{ value?: unknown }} command */
        getSummary(command) {
            return typeof command.value === 'string' ? command.value : 'Needs a text value';
        },
    }],
};
