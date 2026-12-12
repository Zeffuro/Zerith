import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
    reporter: process.env.CI ? 'list' : undefined,
    workers: process.env.CI ? 1 : undefined,
    timeout: process.env.CI ? 60_000 : 30_000,
    expect: {
        timeout: process.env.CI ? 15_000 : 5_000,
        toHaveScreenshot: {
            maxDiffPixelRatio: 0.01,
            threshold: 0.2,
        },
    },
    outputDir: 'test-results/playwright',
    use: {
        baseURL: 'http://127.0.0.1:1422',
        // Keep UI checks independent of physical audio devices.
        launchOptions: { args: ['--disable-audio-output'] },
        trace: 'retain-on-failure',
    },
    projects: [
        {
            name: 'chromium-desktop',
            use: {
                ...devices['Desktop Chrome'],
                colorScheme: 'dark',
                reducedMotion: 'reduce',
                viewport: { height: 900, width: 1440 },
            },
        },
        {
            name: 'chromium-compact',
            use: {
                browserName: 'chromium',
                colorScheme: 'dark',
                hasTouch: true,
                isMobile: true,
                reducedMotion: 'reduce',
                viewport: { height: 844, width: 390 },
            },
        },
    ],
    testDir: './packages/editor/visual-smoke',
    webServer: [{
        command: 'npm run dev --workspace=zerith-editor -- --host 127.0.0.1 --port 1422 --mode visual-smoke',
        reuseExistingServer: !process.env.CI && process.env.ZERITH_REUSE_TEST_SERVERS === '1',
        timeout: 120_000,
        url: 'http://127.0.0.1:1422',
    }, {
        command: 'npm run dev --workspace=@zeffuro/zerith-player -- --host 127.0.0.1 --port 1423 --strictPort',
        reuseExistingServer: !process.env.CI && process.env.ZERITH_REUSE_TEST_SERVERS === '1',
        timeout: 120_000,
        url: 'http://127.0.0.1:1423',
    }],
});
