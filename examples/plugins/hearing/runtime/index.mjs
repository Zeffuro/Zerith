import { evidence, statements } from './case.mjs';

export const commandTypes = Object.freeze({
    observe: 'example.hearing.observe',
    record: 'example.hearing.record-statement',
    challenge: 'example.hearing.check-challenge',
});
export const hearingStateKey = 'example.hearing.session';

/** @typedef {keyof typeof evidence} EvidenceId */
/** @typedef {keyof typeof statements} StatementId */
/** @typedef {'statement-not-recorded' | 'evidence-not-observed' | 'unrelated' | 'supported'} ChallengeOutcome */
/**
 * @typedef {{
 *   observed: EvidenceId[],
 *   recorded: StatementId[],
 *   lastChallenge?: { statementId: StatementId, evidenceId: EvidenceId, outcome: ChallengeOutcome }
 * }} HearingState
 */

/** @param {unknown} id @returns {EvidenceId} */
function requireEvidenceId(id) {
    if (typeof id === 'string' && Object.hasOwn(evidence, id)) return /** @type {EvidenceId} */ (id);
    throw new TypeError('Unknown Hall Key Hearing evidence ID.');
}

/** @param {unknown} id @returns {StatementId} */
function requireStatementId(id) {
    if (typeof id === 'string' && Object.hasOwn(statements, id)) return /** @type {StatementId} */ (id);
    throw new TypeError('Unknown Hall Key Hearing statement ID.');
}

/**
 * @param {HearingState} state
 * @param {StatementId} statementId
 * @param {EvidenceId} evidenceId
 * @returns {ChallengeOutcome}
 */
function checkChallenge(state, statementId, evidenceId) {
    if (!state.recorded.includes(statementId)) return 'statement-not-recorded';
    if (!state.observed.includes(evidenceId)) return 'evidence-not-observed';
    return statements[statementId].evidenceId === evidenceId ? 'supported' : 'unrelated';
}

/** @param {import('@zeffuro/zerith-core').Engine} engine @returns {HearingState} */
export function readHearingState(engine) {
    return engine.getState(hearingStateKey) ?? { observed: [], recorded: [] };
}

/** @type {import('@zeffuro/zerith-core').RuntimePlugin} */
const plugin = {
    manifest: {
        id: 'example.hearing-runtime',
        name: 'Hall Key Hearing Runtime',
        version: '1.0.0',
        pluginApiVersion: 1,
        capabilities: ['commands', 'state'],
    },
    activate({ engine, registerHandler }) {
        registerHandler({
            type: commandTypes.observe,
            autoNext: true,
            execute(command) {
                const evidenceId = requireEvidenceId(command.evidenceId);
                const state = readHearingState(engine);
                if (!state.observed.includes(evidenceId)) {
                    engine.setState(hearingStateKey, { ...state, observed: [...state.observed, evidenceId] });
                }
            },
        });
        registerHandler({
            type: commandTypes.record,
            autoNext: true,
            execute(command) {
                const statementId = requireStatementId(command.statementId);
                const state = readHearingState(engine);
                if (!state.recorded.includes(statementId)) {
                    engine.setState(hearingStateKey, { ...state, recorded: [...state.recorded, statementId] });
                }
            },
        });
        registerHandler({
            type: commandTypes.challenge,
            autoNext: true,
            execute(command) {
                const statementId = requireStatementId(command.statementId);
                const evidenceId = requireEvidenceId(command.evidenceId);
                const state = readHearingState(engine);
                engine.setState(hearingStateKey, {
                    ...state,
                    lastChallenge: { statementId, evidenceId, outcome: checkChallenge(state, statementId, evidenceId) },
                });
            },
        });
    },
};

export default plugin;
