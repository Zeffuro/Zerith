export const evidence = Object.freeze({
    'visitor-sheet': {
        label: 'Visitor sheet',
        observation: 'The visitor sheet records a delivery at 6:20 p.m. It lists no keys.',
    },
    'key-log': {
        label: 'Signed key log',
        observation: 'The caretaker signed the key back in at 6:40 p.m. and noted its chipped green tag.',
    },
});

export const statements = Object.freeze({
    'key-return': {
        speaker: 'Rowan, volunteer',
        text: 'I watched the caretaker hang the hall key back on its hook before six.',
        evidenceId: 'key-log',
        finding: 'The signed log puts the return at 6:40 p.m. The committee corrects the time and checks who used the hook after that.',
    },
});
