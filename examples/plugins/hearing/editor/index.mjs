const observe = 'example.hearing.observe';
const record = 'example.hearing.record-statement';
const challenge = 'example.hearing.check-challenge';

export default {
    manifest: {
        id: 'example.hearing-editor',
        name: 'Hall Key Hearing',
        version: '1.0.0',
        pluginApiVersion: 1,
        entry: 'index.mjs',
        capabilities: ['commands'],
    },
    commands: [
        {
            type: observe,
            label: 'Observe Evidence',
            createDefault: () => ({ type: observe, evidenceId: 'key-log' }),
            /** @param {{ evidenceId?: unknown }} command */
            getSummary(command) {
                return typeof command.evidenceId === 'string' ? command.evidenceId : 'Needs an evidence ID';
            },
        },
        {
            type: record,
            label: 'Record Statement',
            createDefault: () => ({ type: record, statementId: 'key-return' }),
            /** @param {{ statementId?: unknown }} command */
            getSummary(command) {
                return typeof command.statementId === 'string' ? command.statementId : 'Needs a statement ID';
            },
        },
        {
            type: challenge,
            label: 'Check Challenge',
            createDefault: () => ({ type: challenge, evidenceId: 'key-log', statementId: 'key-return' }),
            /** @param {{ evidenceId?: unknown, statementId?: unknown }} command */
            getSummary(command) {
                const { evidenceId, statementId } = command;
                if (typeof evidenceId !== 'string' || typeof statementId !== 'string') {
                    return 'Needs evidence and statement IDs';
                }
                return `${evidenceId} against ${statementId}`;
            },
        },
    ],
};
