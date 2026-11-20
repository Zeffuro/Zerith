import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const url = 'http://127.0.0.1:1425';

export default defineConfig({
    testMatch: 'hearing.spec.mjs',
    outputDir: fileURLToPath(new URL('../../../temp/hearing-playwright/', import.meta.url)),
    use: {
        baseURL: url,
        launchOptions: { args: ['--disable-audio-output'] },
        trace: 'retain-on-failure',
    },
    projects: [
        { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'] } },
        { name: 'chromium-compact', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } } },
    ],
    webServer: {
        command: 'node node_modules/vite/bin/vite.js examples/plugins/hearing --host 127.0.0.1 --port 1425 --strictPort',
        cwd: root,
        url,
    },
});
