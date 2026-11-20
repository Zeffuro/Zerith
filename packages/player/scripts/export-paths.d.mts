export function assertExportPaths(gameDirectory: string, outputDirectory: string, zipFile?: string): void;
export function projectExportFiles(gameDirectory: string): Iterable<{ relative: string; source: string }>;
export function copyProjectPublicFiles(gameDirectory: string, outDirectory: string): string[];
