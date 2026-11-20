export type ReachableChoiceTraversal = {
    readonly brokenReferences: readonly TraversalReference[];
    readonly choices: readonly { readonly address: TraversalAddress; readonly coverage: Coverage }[];
    readonly complete: boolean;
    readonly labels: readonly { readonly address: TraversalAddress; readonly coverage: Coverage; readonly name: string }[];
    readonly reachedCommands: readonly ReachedTraversalCommand[];
    readonly startScene: string;
    readonly stops: readonly TraversalStop[];
    /** Witness zero is the start; other witnesses are indexed by their position here. */
    readonly witnesses: readonly (TraversalWitness | undefined)[];
};

export type ReachedTraversalCommand = {
    readonly address: TraversalAddress;
    readonly executionScene: string;
    readonly type: string;
    readonly witness: number;
};
export type TraversalAddress = {
    readonly path: readonly (number | string)[];
    readonly unit: { readonly kind: 'scene'; readonly name: string };
};
export type TraversalReference = {
    readonly command?: ReachedTraversalCommand;
    readonly kind: 'missing-label' | 'missing-scene' | 'missing-start';
    readonly target: string;
};

export type TraversalStop =
    | { readonly command: ReachedTraversalCommand; readonly kind: 'cycle'; readonly priorWitness: number; readonly witness: number }
    | { readonly command?: ReachedTraversalCommand; readonly kind: 'frontier'; readonly reason: FrontierReason; readonly witness: number }
    | { readonly executionScene: string; readonly kind: 'end'; readonly witness: number };

export type TraversalWitness = {
    readonly executionScene: string;
    readonly label?: string;
    readonly option: TraversalAddress;
    readonly parent: number;
};

type Collection = { readonly id: number; readonly sites: Site[] };

type Command = { readonly [key: string]: unknown; readonly type: string };
type Coverage = 'reached' | 'unknown' | 'unreachable';

type Frame =
    | { readonly command: ReachedTraversalCommand; readonly index: number; readonly kind: 'option'; readonly options: readonly Option[]; readonly state: State; }
    | { readonly key: string; readonly kind: 'leave'; }
    | { readonly kind: 'step'; readonly state: State; readonly witness: number };

type FrontierReason = 'conditional' | 'generated-dispatch' | 'loop' | 'macro' | 'malformed-command'
    | 'missing-start' | 'source-budget' | 'source-depth' | 'traversal-budget' | 'unknown-command';

type IndexedScene = {
    readonly root: Collection;
    readonly rootLabels: Map<string, number>;
    readonly unit: TraversalAddress['unit'];
};
type Option = { readonly address: TraversalAddress; readonly commands?: Collection; readonly label?: string; readonly valid: boolean };
type Pending = { readonly collection: Collection; readonly index: number; readonly tail?: Pending };
type Scene = { readonly commands: readonly Command[]; readonly sceneName: string };
type Site = {
    readonly address: TraversalAddress;
    block?: Collection;
    readonly command?: Command;
    options?: Option[];
};
type State = { readonly index: number; readonly pending?: Pending; readonly scene: IndexedScene };
type TraversalInput = {
    readonly maxSourceSteps?: number;
    readonly maxTraversalSteps?: number;
    readonly scenes: readonly Scene[];
    readonly startScene?: null | string;
};

const ordinaryFallthrough = new Set([
    'background', 'bgm', 'dialogue', 'flash', 'item', 'label', 'set', 'sfx', 'shake', 'sprite',
    'transition', 'wait', 'weather',
]);
const maximumSourcePath = 256;
const maximumSteps = 50_000;

export function analyzeReachableChoices(input: TraversalInput): ReachableChoiceTraversal {
    const startScene = input.startScene ?? 'intro';
    const catalog = indexScenes(input.scenes, stepLimit(input.maxSourceSteps, 20_000));
    const brokenReferences = new Map<string, TraversalReference>();
    const reachedCommands = new Map<string, ReachedTraversalCommand>();
    const reachedSites = new Set<TraversalAddress>();
    const stops: TraversalStop[] = [];
    const witnesses: (TraversalWitness | undefined)[] = [undefined];
    let complete = true;

    const frontier = (reason: FrontierReason, witness: number, command?: ReachedTraversalCommand) => {
        complete = false;
        stops.push({ command, kind: 'frontier', reason, witness });
    };
    const scene = catalog.scenes.get(startScene);
    if (catalog.reason) {
        frontier(catalog.reason, 0);
    } else if (scene) {
        const frames: Frame[] = [{ kind: 'step', state: { index: 0, scene }, witness: 0 }];
        const ancestors = new Map<string, number>();
        let remaining = stepLimit(input.maxTraversalSteps, 20_000);
        while (frames.length > 0) {
            const frame = frames.pop()!;
            if (frame.kind === 'leave') {
                ancestors.delete(frame.key);
                continue;
            }
            if (frame.kind === 'option') {
                const { command, index, options, state } = frame;
                if (remaining-- === 0) {
                    frontier('traversal-budget', command.witness, command);
                    break;
                }
                const option = options[index];
                const witness = witnesses.length;
                witnesses.push({ executionScene: command.executionScene, label: option.label, option: option.address, parent: command.witness });
                if (index + 1 < options.length) frames.push({ ...frame, index: index + 1 });
                frames.push({ kind: 'step', state: prepend(state, option.commands), witness });
                continue;
            }

            const { state, witness } = frame;
            const { index, pending, scene } = state;
            const activeName = scene.unit.name;
            const site = pending ? pending.collection.sites[pending.index] : scene.root.sites[index];
            if (!site) {
                stops.push({ executionScene: activeName, kind: 'end', witness });
                continue;
            }
            const { address, command } = site;
            if (!command) {
                frontier('malformed-command', witness);
                continue;
            }
            const occurrence = { address, executionScene: activeName, type: command.type, witness };
            if (remaining-- === 0) {
                frontier('traversal-budget', witness, occurrence);
                break;
            }

            const key = stateKey(state);
            const priorWitness = ancestors.get(key);
            if (priorWitness !== undefined) {
                stops.push({ command: occurrence, kind: 'cycle', priorWitness, witness });
                continue;
            }
            ancestors.set(key, witness);
            frames.push({ key, kind: 'leave' });

            const siteKey = `${(pending?.collection ?? scene.root).id}:${pending?.index ?? index}:${scene.root.id}`;
            reachedSites.add(address);
            if (!reachedCommands.has(siteKey)) reachedCommands.set(siteKey, occurrence);

            const next: State = pending ? { index, pending: advance(pending), scene } : { index: index + 1, scene };
            const proceed = (state: State) => frames.push({ kind: 'step', state, witness });
            switch (command.type) {
                case 'block': {
                    if (site.block) proceed(prepend(next, site.block));
                    else frontier('malformed-command', witness, occurrence);
                    break;
                }
                case 'choice': {
                    if (site.options?.length && site.options.every(option => option.valid)) {
                        frames.push({ command: occurrence, index: 0, kind: 'option', options: site.options, state: next });
                    } else frontier('malformed-command', witness, occurrence);
                    break;
                }
                case 'goto': {
                    if (typeof command.label !== 'string') {
                        frontier('malformed-command', witness, occurrence);
                        break;
                    }
                    const target = scene.rootLabels.get(command.label);
                    if (target === undefined && !brokenReferences.has(siteKey)) {
                        brokenReferences.set(siteKey, { command: occurrence, kind: 'missing-label', target: command.label });
                    }
                    proceed(target === undefined ? next : { ...next, index: target });
                    break;
                }
                case 'jump': {
                    if (typeof command.to !== 'string') {
                        frontier('malformed-command', witness, occurrence);
                        break;
                    }
                    const target = catalog.scenes.get(command.to);
                    if (!target && !brokenReferences.has(siteKey)) {
                        brokenReferences.set(siteKey, { command: occurrence, kind: 'missing-scene', target: command.to });
                    }
                    proceed(target ? { ...next, index: 0, scene: target } : next);
                    break;
                }
                default: {
                    const reason = unsupportedCommand(command.type);
                    if (reason) frontier(reason, witness, occurrence);
                    else proceed(next);
                    break;
                }
            }
        }
    } else {
        brokenReferences.set('start', { kind: 'missing-start', target: startScene });
        frontier('missing-start', 0);
    }

    const coverage = (address: TraversalAddress): Coverage => reachedSites.has(address) ? 'reached' : (complete ? 'unreachable' : 'unknown');
    return {
        brokenReferences: [...brokenReferences.values()],
        choices: catalog.choices.map(address => ({ address, coverage: coverage(address) })),
        complete,
        labels: catalog.labels.map(({ address, name }) => ({ address, coverage: coverage(address), name })),
        reachedCommands: [...reachedCommands.values()],
        startScene,
        stops,
        witnesses,
    };
}

function advance(pending: Pending): Pending | undefined {
    return pending.index + 1 < pending.collection.sites.length ? { ...pending, index: pending.index + 1 } : pending.tail;
}

function indexScenes(source: readonly Scene[], sourceSteps: number) {
    const scenes = new Map<string, IndexedScene>();
    const choices: TraversalAddress[] = [];
    const labels: { address: TraversalAddress; name: string }[] = [];
    let collectionId = 0;
    let remaining = sourceSteps;
    let reason: 'source-budget' | 'source-depth' | undefined;

    const spend = (depth: number) => {
        if (depth > maximumSourcePath) reason = 'source-depth';
        else if (remaining-- === 0) reason = 'source-budget';
        return !reason;
    };
    const children = (candidate: unknown, scene: IndexedScene, childPath: TraversalAddress['path']) => {
        if (!Array.isArray(candidate)) return;
        const child: Collection = { id: collectionId++, sites: [] };
        collection(candidate, scene, childPath, child);
        return child;
    };
    const collection = (commands: readonly Command[], scene: IndexedScene, path: TraversalAddress['path'], output: Collection) => {
        for (const [index, command] of commands.entries()) {
            if (!spend(path.length + 1)) return;
            const address = { path: [...path, index], unit: scene.unit };
            if (!command || typeof command.type !== 'string') {
                output.sites.push({ address });
                continue;
            }
            const site: Site = { address, command };
            output.sites.push(site);
            if (path.length === 0 && command.type === 'label' && typeof command.name === 'string') {
                labels.push({ address, name: command.name });
                if (!scene.rootLabels.has(command.name)) scene.rootLabels.set(command.name, index);
            }

            switch (command.type) {
                case 'block': {
                    site.block = children(command.commands, scene, [...address.path, 'commands']);
                    break;
                }
                case 'choice': {
                    choices.push(address);
                    if (!Array.isArray(command.options)) break;
                    site.options = [];
                    for (let optionIndex = 0; optionIndex < command.options.length; optionIndex++) {
                        if (!spend(address.path.length + 2)) return;
                        const optionPath = [...address.path, 'options', optionIndex];
                        const option: unknown = command.options[optionIndex];
                        const value = option && typeof option === 'object' && !Array.isArray(option) ? option as Record<string, unknown> : undefined;
                        const optionChildren = children(value?.commands, scene, [...optionPath, 'commands']);
                        site.options.push({ address: { path: optionPath, unit: scene.unit }, commands: optionChildren,
                            label: typeof value?.label === 'string' ? value.label : undefined,
                            valid: typeof value?.label === 'string' && (value.commands === undefined || !!optionChildren) });
                        if (reason) return;
                    }
                    break;
                }
                case 'for':
                case 'while': {
                    children(command.body, scene, [...address.path, 'body']);
                    break;
                }
                case 'if': {
                    children(command.onFalse, scene, [...address.path, 'onFalse']);
                    if (!reason) children(command.onTrue, scene, [...address.path, 'onTrue']);
                    break;
                }
            }
            if (reason) return;
        }
    };

    for (const input of source) {
        if (!spend(0)) break;
        const scene: IndexedScene = { root: { id: collectionId++, sites: [] }, rootLabels: new Map(), unit: { kind: 'scene', name: input.sceneName } };
        scenes.set(input.sceneName, scene);
        collection(input.commands, scene, [], scene.root);
        if (reason) break;
    }
    return { choices, labels, reason, scenes };
}

function prepend(state: State, collection?: Collection): State {
    return collection?.sites.length ? { ...state, pending: { collection, index: 0, tail: state.pending } } : state;
}

function stateKey({ index, pending, scene }: State): string {
    let key = `${scene.root.id}:${index}`;
    for (let entry = pending; entry; entry = entry.tail) key += `/${entry.collection.id}:${entry.index}`;
    return key;
}

function stepLimit(requested: number | undefined, fallback: number): number {
    if (requested === undefined || !Number.isSafeInteger(requested)) return fallback;
    return Math.min(maximumSteps, Math.max(0, requested));
}

function unsupportedCommand(type: string): FrontierReason | undefined {
    if (ordinaryFallthrough.has(type)) return undefined;
    if (type === 'call') return 'macro';
    if (type === 'if') return 'conditional';
    if (type === 'for' || type === 'while') return 'loop';
    if (type === 'scene_change') return 'generated-dispatch';
    return 'unknown-command';
}
