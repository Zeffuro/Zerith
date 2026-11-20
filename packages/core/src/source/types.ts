import type { SceneFile } from '../types/GameManifest';

export interface SceneSourceDocument {
    format: SceneSourceFormat;
    mappings: SourceMapping[];
    nodes: SourceSyntaxNode[];
    path?: string;
    sourceText: string;
}
export type SceneSourceFormat = 'json' | 'zerith';

export interface SceneSourceOptions {
    format?: SceneSourceFormat;
    path?: string;
    sceneName?: string;
}

export type SceneSourceResult = {
    diagnostics: SourceDiagnostic[];
    document: SceneSourceDocument;
} & ({ scene: SceneFile; success: true } | { success: false });

export interface SourceDiagnostic {
    code: string;
    message: string;
    severity: 'error' | 'warning';
    span: SourceSpan;
}

export interface SourceFieldPatch {
    expectedText: string;
    path: SourcePath;
    value: unknown;
}

export interface SourceMapping {
    encoding?: 'identifier' | 'json';
    kind: 'choice-label' | 'command' | 'field';
    path: SourcePath;
    span: SourceSpan;
}

export type SourcePatchResult =
    | { error: string; success: false }
    | { sourceText: string; success: true };

export type SourcePath = (number | string)[];

export interface SourcePosition {
    column: number;
    line: number;
    offset: number;
}

export interface SourceSpan {
    end: SourcePosition;
    start: SourcePosition;
}

export interface SourceSyntaxNode {
    children: SourceSyntaxNode[];
    kind: 'blank' | 'command' | 'comment' | 'directive' | 'else';
    path?: SourcePath;
    span: SourceSpan;
}
