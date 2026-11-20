import { parseSceneSource } from '../source';
import { Logger } from './Logger';

const logger = new Logger('[Manifest]');

/**
 * Resolves a manifest value that can be either inline data or a file path string.
 * If it's a string, fetches and parses the JSON file.
 * If it's already an object/array, returns it as-is.
 */
export async function resolveManifestValue<T>(value: string | T): Promise<T> {
    if (typeof value === 'string') {
        try {
            const response = await fetch(value);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }
            return (await response.json()) as T;
        } catch (error) {
            logger.error(`Failed to load manifest file: ${value}`, error);
            throw error;
        }
    }
    return value;
}

/**
 * Resolves a scenes map where values can be inline scripts or file paths.
 * JSON scenes retain their payload; writer scenes compile into scene envelopes.
 */
export async function resolveScenes(
    scenes: Record<string, unknown>
): Promise<Record<string, unknown>> {
    const entries = Object.entries(scenes);

    const resolved = await Promise.all(
        entries.map(async ([name, value]) => [name, typeof value === 'string' && /\.zerith$/iu.test(value.split(/[?#]/u, 1)[0])
                ? await resolveWriterScene(value, name)
                : await resolveManifestValue<unknown>(value)] as const)
    );

    return Object.fromEntries(resolved);
}

async function resolveWriterScene(path: string, sceneName: string): Promise<unknown> {
    try {
        const response = await fetch(path);
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        const result = parseSceneSource(await response.text(), { path, sceneName });
        if (!result.success) {
            throw new TypeError(result.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
                .map(diagnostic => `${path}:${diagnostic.span.start.line}:${diagnostic.span.start.column}: ${diagnostic.message}`).join('\n'));
        }
        return result.scene;
    } catch (error) {
        logger.error(`Failed to load scene source: ${path}`, error);
        throw error;
    }
}
