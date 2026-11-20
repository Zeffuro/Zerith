import type { SceneSourceResult } from '@zeffuro/zerith-core/source';

export type SceneDocumentHistory = {
    future: string[];
    past: string[];
};

export type SceneDocumentRecord = ({
    message?: string;
    result?: undefined;
    status: 'unavailable';
} & SceneDocumentBase) | ({
    result?: undefined;
    status: 'pending';
} & SceneDocumentBase) | SettledSceneDocument;

export type SettledSceneDocument = {
    result: SceneSourceResult;
    schemaRevision: number;
    status: 'settled';
} & SceneDocumentBase;

type SceneDocumentBase = {
    epoch: number;
    path: string;
    revision: number;
    text: string;
};
