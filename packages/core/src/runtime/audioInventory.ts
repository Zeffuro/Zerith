export type AudioInventory = Readonly<{ rows: readonly AudioInventoryRow[]; truncated: boolean }>;

export type AudioInventoryRow = Readonly<{
    channel: 'bgm' | 'sfx' | 'voice';
    characterId?: string;
    loop: boolean;
    source?: AudioInventorySource;
    state: 'loading' | 'paused' | 'playing';
}>;

export type AudioInventorySource = Readonly<{ cue: string; kind: 'cue'; sheet: string } | { kind: 'url'; url: string }>;

export type AudioInventoryVisitor = { append(row: AudioInventoryRow): boolean; visit(): boolean };

const captures = new WeakMap<object, (visitor: AudioInventoryVisitor) => void>();
const rowLimit = 64;
const visitLimit = 256;

export function audioInventoryLabel(value: string): string {
    return value.length > 512 ? `${value.slice(0, 511)}…` : value;
}

export function audioInventorySource(source: unknown): AudioInventorySource | undefined {
    if (!source || typeof source !== 'object') return;
    try {
        const field = (key: string): unknown => Object.getOwnPropertyDescriptor(source, key)?.value;
        const kind = field('kind');
        if (kind === 'url') {
            const url = field('url');
            if (typeof url === 'string' && url) return { kind, url: audioInventoryLabel(url) };
        } else if (kind === 'cue') {
            const cue = field('cue'), sheet = field('sheet');
            if (typeof cue === 'string' && cue && typeof sheet === 'string' && sheet) {
                return { cue: audioInventoryLabel(cue), kind, sheet: audioInventoryLabel(sheet) };
            }
        }
    } catch { return; }
}

export function readAudioInventory(audio: object): AudioInventory | undefined {
    const capture = captures.get(audio);
    if (!capture) return;
    const rows: AudioInventoryRow[] = [];
    let truncated = false;
    let visited = 0;
    capture({
        append(row) {
            if (rows.length === rowLimit) { truncated = true; return false; }
            rows.push(row.source ? { ...row, source: { ...row.source } } : row);
            return true;
        },
        visit() {
            if (visited++ < visitLimit) return true;
            truncated = true;
            return false;
        },
    });
    return { rows, truncated };
}

export function registerAudioInventory(audio: object, capture: (visitor: AudioInventoryVisitor) => void): void {
    captures.set(audio, capture);
}

export function unregisterAudioInventory(audio: object): void {
    captures.delete(audio);
}
