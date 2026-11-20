import type { ExecutionContext } from '../types';

export type RenderedChoice = Readonly<{ labels: readonly string[]; selected: number }>;
export type ReproducerRender = Readonly<({ kind: 'choice' } & RenderedChoice) | { kind: 'dialogue' }>;

const renders = new WeakMap<ExecutionContext, ReproducerRender>();
const rendered = new WeakMap<ReproducerRender, ExecutionContext>();
const armed = new WeakMap<ReproducerRender, () => boolean>();

export function armReproducerRender(render: ReproducerRender, owns: () => boolean): () => void {
    armed.set(render, owns);
    return () => { armed.delete(render); };
}

export function bindReproducerRender(context: ExecutionContext, render: ReproducerRender): void {
    const owns = armed.get(render);
    if (owns?.() !== true || armed.get(render) !== owns) return;
    armed.delete(render);
    renders.set(context, render);
}

export function isReproducerRenderContext(render: ReproducerRender, context: ExecutionContext): boolean {
    return rendered.get(render) === context;
}

export function takeReproducerRender(context?: ExecutionContext): ReproducerRender | undefined {
    if (!context) return;
    const render = renders.get(context);
    renders.delete(context);
    if (render && !rendered.has(render)) rendered.set(render, context);
    return render;
}
