import { markNarrativeEvidence } from '../runtime/narrativeRestoreRegistry';
import { type ItemDefinition, ItemManager } from './ItemManager';

export interface EvidenceItem extends ItemDefinition {
    type: 'evidence' | 'profile';
}

export class EvidenceManager extends ItemManager<EvidenceItem> {
    constructor() { super(); if (new.target === EvidenceManager) markNarrativeEvidence(this); }
    public getEvidence(): EvidenceItem[] {
        return this.getAll().filter(item => item.type === 'evidence');
    }

    public getProfiles(): EvidenceItem[] {
        return this.getAll().filter(item => item.type === 'profile');
    }

    protected override isValidStateItem(item: ItemDefinition): boolean {
        return Object.hasOwn(item, 'type') && (item.type === 'evidence' || item.type === 'profile');
    }
}
