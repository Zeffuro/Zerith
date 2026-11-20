import type { ReducedMotionPreference } from '../../runtime/reducedMotion';
import type { Token } from '../../utils/TextParser';

import { waitForPresentationTask } from '../../runtime/presentationExecution';
import { waitForAbortableDelay } from '../../utils/AsyncHelpers';

const VOID_HTML_TAGS = new Set([
    'area',
    'base',
    'br',
    'col',
    'embed',
    'hr',
    'img',
    'input',
    'link',
    'meta',
    'param',
    'source',
    'track',
    'wbr',
]);

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const RetirementPromise = Promise;
const waiterValues = Reflect.get(Set.prototype, 'values');
const clearWaiters = Reflect.get(Set.prototype, 'clear');

export interface TypewriterRunOptions {
    blipUrl?: string;
    consumeSkip: () => boolean;
    createPromptBlinker: () => { destroy: () => void };
    getMessageText: () => string;
    initialSpeed: number;
    motionPreference?: ReducedMotionPreference;
    playVoice: (url: string) => Promise<void>;
    reducedMotion?: boolean;
    setMessageText: (text: string) => void;
    signal: AbortSignal;
    skipSignal?: AbortSignal;
    tokens: Token[];
    waitForPromptInput: (signal: AbortSignal) => Promise<void>;
}

export class TypewriterController {
    #waiters = new Set<() => void>();

    public retire(): void {
        for (const resolve of waiterValues.call(this.#waiters) as Iterable<() => void>) resolve();
        clearWaiters.call(this.#waiters);
    }

    public async run(options: TypewriterRunOptions): Promise<void> {
        const controller = new AbortController();
        const abort = () => controller.abort();
        options.signal.addEventListener('abort', abort, { once: true });
        if (options.signal.aborted) abort();
        let resolveRetired!: () => void;
        const retired = new RetirementPromise<void>(resolve => { resolveRetired = resolve; });
        this.#waiters.add(resolveRetired);
        let motion = new AbortController();
        const updateMotion = () => {
            if (options.motionPreference?.enabled ?? options.reducedMotion) motion.abort();
            else motion = new AbortController();
        };
        const unsubscribe = options.motionPreference?.subscribe(updateMotion);
        updateMotion();
        try { await RetirementPromise.race([this.runCurrent({ ...options, signal: controller.signal }, () => motion.signal), retired]); }
        finally {
            unsubscribe?.();
            this.#waiters.delete(resolveRetired);
            options.signal.removeEventListener('abort', abort);
            controller.abort();
        }
    }

    private async delay(ms: number, signal: AbortSignal): Promise<void> {
        await waitForAbortableDelay(ms, signal);
    }

    private async runCurrent(options: TypewriterRunOptions, motionSignal: () => AbortSignal): Promise<void> {
        const {
            blipUrl,
            consumeSkip,
            createPromptBlinker,
            getMessageText,
            initialSpeed,
            playVoice,
            setMessageText,
            signal,
            skipSignal,
            tokens,
            waitForPromptInput,
        } = options;

        let speed = initialSpeed;
        let currentText = getMessageText();
        const delaySignal = skipSignal ? AbortSignal.any([signal, skipSignal]) : signal;

        for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
            if (signal.aborted) return;
            const token = tokens[tokenIndex];

            if (token.type === 'prompt') {
                const blinker = createPromptBlinker();
                try {
                    await waitForPromptInput(delaySignal);
                } finally {
                    blinker.destroy();
                }
            }

            if (signal.aborted) return;

            if (consumeSkip()) {
                const remaining = tokens
                    .slice(tokenIndex)
                    .filter((t): t is { type: 'text'; val: string } => t.type === 'text')
                    .map((t) => t.val)
                    .join('');
                currentText += remaining;
                setMessageText(balanceTypewriterHtml(currentText));
                break;
            }

            if (token.type === 'wait') {
                await this.delay(token.ms, AbortSignal.any([delaySignal, motionSignal()]));
                continue;
            }

            if (token.type === 'speed') {
                speed = token.speed;
                continue;
            }

            if (token.type === 'text') {
                currentText = await this.typeText({
                    blipUrl,
                    consumeSkip,
                    currentText,
                    motionSignal: motionSignal(),
                    playVoice,
                    setMessageText,
                    signal,
                    speed,
                    text: token.val,
                });
            }
        }
    }

    private async typeText(options: {
        blipUrl?: string;
        consumeSkip: () => boolean;
        currentText: string;
        motionSignal: AbortSignal;
        playVoice: (url: string) => Promise<void>;
        setMessageText: (text: string) => void;
        signal: AbortSignal;
        speed: number;
        text: string;
    }) {
        const {
            blipUrl,
            consumeSkip,
            currentText,
            motionSignal,
            playVoice,
            setMessageText,
            signal,
            speed: requestedSpeed,
            text,
        } = options;

        let current = currentText;
        if (signal.aborted) return current;
        if (requestedSpeed <= 0 || motionSignal.aborted) {
            current += text;
            setMessageText(balanceTypewriterHtml(current));
            return current;
        }

        let lastRendered = balanceTypewriterHtml(current);
        let index = 0;
        const animationSignal = AbortSignal.any([signal, motionSignal]);
        for (const part of typewriterParts(text)) {
            if (signal.aborted) return current;

            const skip = consumeSkip();
            if (skip || motionSignal.aborted) {
                current += text.slice(index);
                setMessageText(balanceTypewriterHtml(current));
                return current;
            }
            current += part.value;
            index += part.value.length;
            if (part.markup) continue;

            if (blipUrl && part.value.trim()) {
                await waitForPresentationTask(playVoice(blipUrl).catch(() => {
                    // Typewriter blips are cosmetic; missing audio must not stop dialogue.
                }), animationSignal);
            }

            if (signal.aborted) return current;
            if (motionSignal.aborted) {
                current += text.slice(index);
                setMessageText(balanceTypewriterHtml(current));
                return current;
            }
            lastRendered = balanceTypewriterHtml(current);
            setMessageText(lastRendered);
            await this.delay(requestedSpeed, animationSignal);
        }

        const finalText = balanceTypewriterHtml(current);
        if (finalText !== lastRendered && !signal.aborted) setMessageText(finalText);

        return current;
    }
}

export function balanceTypewriterHtml(text: string): string {
    const openTags: string[] = [];
    const tagPattern = /<\s*(\/?)([a-zA-Z][\w:-]*)(?:\s[^>]*)?>/g;

    for (const match of text.matchAll(tagPattern)) {
        const rawTag = match[0];
        const tagName = match[2]?.toLowerCase();
        if (!tagName) continue;

        if (match[1] === '/') {
            closeMatchingTag(openTags, tagName);
            continue;
        }

        if (VOID_HTML_TAGS.has(tagName) || /\/\s*>$/.test(rawTag)) {
            continue;
        }

        openTags.push(tagName);
    }

    return openTags.length === 0 ? text : `${text}${openTags.toReversed().map((tagName) => `</${tagName}>`).join('')}`;
}

function closeMatchingTag(openTags: string[], tagName: string): void {
    const index = openTags.lastIndexOf(tagName);
    if (index === -1) return;
    openTags.splice(index, 1);
}

function* typewriterParts(text: string): Generator<{ markup: boolean; value: string }> {
    const parts = /<(?:[^>"']|"[^"]*"|'[^']*')*>|&(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);|[^<&]+|[<&]/giu;
    for (const [part] of text.matchAll(parts)) {
        if (part.startsWith('<') && part.endsWith('>')) {
            yield { markup: true, value: part };
        } else if (part.startsWith('&') && part.endsWith(';')) {
            yield { markup: false, value: part };
        } else {
            for (const { segment } of graphemes.segment(part)) yield { markup: false, value: segment };
        }
    }
}
