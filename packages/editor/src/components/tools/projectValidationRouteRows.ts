import type { ProjectValidationReport } from '../../services/projectValidationReport';
import type { ReachableChoiceTraversal, TraversalAddress, TraversalStop } from '../../services/reachableChoiceTraversal';
import type { ProjectValidationPanelRow, ProjectValidationPanelSource } from './projectValidationPanelModel';

type FrontierReason = Extract<TraversalStop, { kind: 'frontier' }>['reason'];

const frontierMessages: Record<FrontierReason, string> = {
    conditional: 'Reached a conditional branch',
    'generated-dispatch': 'Reached a command that generates scene actions',
    loop: 'Reached a loop',
    macro: 'Reached a macro call',
    'malformed-command': 'Reached a command the route check cannot follow',
    'missing-start': 'The starting scene is missing',
    'source-budget': 'The project exceeded the source inspection limit',
    'source-depth': 'The script exceeded the nesting limit',
    'traversal-budget': 'The project exceeded the route inspection limit',
    'unknown-command': 'Reached an unsupported command',
};

export function buildProjectValidationRouteRows(report: ProjectValidationReport): ProjectValidationPanelRow[] {
    const result = report.reachability;
    if (result.status === 'unavailable') return [{
        category: 'Story routes', detail: result.reason, id: 'routes-unavailable', severity: 'warning', title: 'Story route check unavailable',
    }];

    const { traversal } = result;
    const rows: ProjectValidationPanelRow[] = [];
    const add = (title: string, severity: ProjectValidationPanelRow['severity'], address?: TraversalAddress, witness?: number, executionScene?: string) => {
        const location = address && `${address.unit.name} @ ${address.path.join('.')}`;
        const context = address && executionScene && executionScene !== address.unit.name ? `Runs in “${executionScene}”` : undefined;
        const detail = [location, context, witness === undefined ? undefined : describeRoute(traversal, witness)].filter(Boolean).join(' · ');
        rows.push({ category: 'Story routes', detail, id: `routes-${rows.length}`, severity, source: address && routeSource(report, address), title });
    };

    for (const reference of traversal.brokenReferences) {
        if (reference.kind === 'missing-start') {
            rows.push({ category: 'Story routes', detail: `Story routes start at ${traversal.startScene}.`, id: 'routes-entry', severity: 'error',
                source: { filePath: report.manifestPath, jsonPath: ['startScene'] }, title: `Missing starting scene “${reference.target}”` });
        } else {
            add(reference.kind === 'missing-label' ? `Route reaches missing label “${reference.target}”` : `Route reaches missing scene “${reference.target}”`,
                'error', reference.command?.address, reference.command?.witness, reference.command?.executionScene);
        }
    }

    for (const label of traversal.labels) if (label.coverage === 'unreachable') add(`Unreachable label “${label.name}”`, 'warning', label.address);
    for (const choice of traversal.choices) if (choice.coverage === 'unreachable') add('Unreachable choice', 'warning', choice.address);
    for (const issue of result.issues) {
        add(issue.kind === 'missing-translation' ? `Route is missing ${issue.locale} text for “${issue.lineId}”` : `Route references missing file “${issue.assetUrl}”`,
            'error', issue.address, issue.command.witness);
    }
    for (const stop of traversal.stops) {
        if (stop.kind === 'frontier' && stop.reason !== 'missing-start') add(frontierMessages[stop.reason], 'warning', stop.command?.address, stop.witness);
    }
    if (result.assetCoverage === 'incomplete') add('Some local assets could not be checked', 'warning');
    return rows;
}

export function describeRouteCoverage(report: ProjectValidationReport): string {
    const result = report.reachability;
    if (result.status === 'unavailable') return `Story routes from “${result.startScene}” · Check unavailable`;
    const { traversal } = result;
    const reached = traversal.choices.filter(choice => choice.coverage === 'reached').length;
    const coverage = traversal.complete && result.assetCoverage === 'checked' ? 'Built-in routes checked' : 'Coverage incomplete';
    return `Story routes from “${traversal.startScene}” · ${reached} of ${traversal.choices.length} choices reached · ${coverage}`;
}

function describeRoute(traversal: ReachableChoiceTraversal, witness: number): string {
    const steps: string[] = [];
    let link = traversal.witnesses[witness];
    while (link && steps.length < 6) {
        const { label, option } = link;
        steps.push(`${option.unit.name} @ ${option.path.join('.')}${label ? ` “${label}”` : ''}`);
        link = traversal.witnesses[link.parent];
    }
    return [`From “${traversal.startScene}”`, ...(link ? ['…'] : []), ...steps.toReversed()].join(' → ');
}

function routeSource(report: ProjectValidationReport, address: TraversalAddress): ProjectValidationPanelSource {
    const scene = report.scenes.find(scene => scene.sceneName === address.unit.name);
    const filePath = scene?.path ?? report.manifestPath;
    const base = scene?.commandJsonPath ?? (scene?.path ? [] : ['scenes', address.unit.name]);
    return { filePath, jsonPath: [...base, ...address.path] };
}
