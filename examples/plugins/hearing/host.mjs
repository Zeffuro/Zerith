import { bootstrapEngine } from '@zeffuro/zerith-core';

import { evidence, statements } from './runtime/case.mjs';
import plugin, { commandTypes, hearingStateKey, readHearingState } from './runtime/index.mjs';

const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('game-canvas'));
const selectedEvidence = /** @type {HTMLSelectElement} */ (document.getElementById('evidence'));
const status = /** @type {HTMLElement} */ (document.getElementById('result'));
const observations = /** @type {HTMLElement} */ (document.getElementById('observations'));
const testimony = /** @type {HTMLElement} */ (document.getElementById('testimony'));
const controls = document.querySelectorAll('fieldset, footer button');

/** @param {ReturnType<typeof readHearingState>} state */
function render(state) {
    const notes = state.observed.map(id => evidence[id].observation);
    if (!notes.length) notes.push('No evidence inspected yet.');
    observations.replaceChildren(...notes.map(note => {
        const item = document.createElement('li');
        item.textContent = note;
        return item;
    }));
    const { speaker, text } = statements['key-return'];
    testimony.textContent = state.recorded.includes('key-return')
        ? `${speaker}: “${text}”`
        : 'No testimony recorded yet.';
}

/** @param {ReturnType<typeof readHearingState>['lastChallenge']} check */
function challengeMessage(check) {
    switch (check?.outcome) {
        case 'statement-not-recorded': return 'Hear Rowan’s statement before checking a challenge.';
        case 'evidence-not-observed': return `Inspect the ${evidence[check.evidenceId].label.toLowerCase()} before presenting it.`;
        case 'unrelated': return 'Challenge unsupported. The visitor sheet does not establish when the key was returned.';
        case 'supported': return `Challenge supported. ${statements[check.statementId].finding}`;
        default: return 'The hearing could not check this challenge.';
    }
}

async function start() {
    const lifetime = new AbortController();
    window.addEventListener('pagehide', event => {
        if (!event.persisted) lifetime.abort();
    }, { signal: lifetime.signal });
    const engine = await bootstrapEngine({
        canvas,
        config: { display: { width: 320, height: 180, scaleMode: 'fixed' } },
        defaultBlipUrl: null,
        signal: lifetime.signal,
    }).catch(error => {
        lifetime.abort();
        throw error;
    });
    lifetime.signal.addEventListener('abort', () => engine.destroy(), { once: true });
    try {
        await engine.registerPlugin(plugin);
    } catch (error) {
        lifetime.abort();
        throw error;
    }

    let busy = false;
    let active = true;
    /**
     * @param {string} id
     * @param {() => Promise<string> | string} action
     */
    function onClick(id, action) {
        document.getElementById(id)?.addEventListener('click', async () => {
            if (busy || !active) return;
            busy = true;
            try {
                const message = await action();
                if (lifetime.signal.aborted) return;
                render(readHearingState(engine));
                status.textContent = message;
                if (!active) status.focus();
            } catch {
                status.textContent = 'The hearing action could not be completed.';
            } finally {
                busy = false;
            }
        }, { signal: lifetime.signal });
    }

    /** @param {keyof typeof evidence} id */
    function observe(id) {
        onClick(`observe-${id}`, async () => {
            await engine.runCommand({ type: commandTypes.observe, evidenceId: id });
            return evidence[id].observation;
        });
    }
    observe('visitor-sheet');
    observe('key-log');
    onClick('record', async () => {
        await engine.runCommand({ type: commandTypes.record, statementId: 'key-return' });
        const { speaker, text } = statements['key-return'];
        return `Statement recorded. ${speaker}: “${text}”`;
    });
    onClick('challenge', async () => {
        await engine.runCommand({
            type: commandTypes.challenge,
            statementId: 'key-return',
            evidenceId: selectedEvidence.value,
        });
        return challengeMessage(readHearingState(engine).lastChallenge);
    });
    onClick('reset', () => {
        engine.setState(hearingStateKey, undefined);
        selectedEvidence.selectedIndex = 0;
        return 'The hearing has restarted.';
    });
    onClick('deactivate', async () => {
        if (!await engine.deactivatePlugin(plugin.manifest.id)) throw new Error('Hearing plugin was not active.');
        active = false;
        controls.forEach(control => control.setAttribute('disabled', ''));
        return 'Hearing plugin inactive.';
    });
    controls.forEach(control => control.removeAttribute('disabled'));
    status.textContent = 'The committee is ready to hear the case.';
}

try {
    await start();
} catch (error) {
    status.textContent = 'The hearing could not start.';
    console.error(error);
}
