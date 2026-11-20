const invalidPathCharacter = /[\p{Cc}\\%:?*"<>|]/u;
const windowsDevice = /^(?:aux|con|nul|prn|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/iu;

export function isLocalAssetPath(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || value !== value.trim()) return false;
    const path = value.startsWith('/') ? value.slice(1) : value;
    return path.split('/').every(segment => validSegment(segment));
}

export function resolveLocalAssetPath(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || value !== value.trim()) return;
    const root = value.startsWith('/') ? '/' : '';
    const parts: string[] = [];
    for (const part of value.slice(root.length).split('/')) {
        if (part === '.') continue;
        if (part === '..') {
            if (parts.length === 0) return;
            parts.pop();
        } else if (validSegment(part)) parts.push(part);
        else return;
    }
    const path = root + parts.join('/');
    return isLocalAssetPath(path) ? path : undefined;
}

function validSegment(segment: string): boolean {
    try {
        const decoded = decodeURIComponent(segment);
        return !!decoded && !segment.includes('#') && !decoded.endsWith('.') && !decoded.endsWith(' ')
            && !decoded.includes('/') && !invalidPathCharacter.test(decoded) && !windowsDevice.test(decoded);
    } catch { return false; }
}
