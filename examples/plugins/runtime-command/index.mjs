export const markerCommandType = 'example.set-marker';
export const markerStateKey = 'example.marker';

/** @type {import('@zeffuro/zerith-core').RuntimePlugin} */
const plugin = {
    manifest: {
        id: 'example.runtime-marker',
        name: 'Runtime Marker Starter',
        version: '1.0.0',
        pluginApiVersion: 1,
        capabilities: ['commands', 'state'],
    },
    activate({ engine, registerHandler }) {
        registerHandler({
            type: markerCommandType,
            autoNext: true,
            execute(command) {
                if (typeof command.value !== 'string') throw new TypeError('The story marker needs a text value.');
                engine.setState(markerStateKey, command.value);
            },
        });
    },
};

export default plugin;
