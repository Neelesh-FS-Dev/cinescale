import { defineConfig } from 'vitest/config';
import swc from 'unplugin-swc';

// SWC emits decorator metadata, which Nest needs for constructor injection. esbuild does not.
export default defineConfig({
  plugins: [swc.vite()],
  test: {
    environment: 'node',
    globals: true,
    include: ['test/**/*.spec.ts', 'src/**/*.spec.ts'],
    setupFiles: ['test/setup/env.ts'],
    globalSetup: ['test/setup/global-setup.ts'],
    // Integration tests share one database; run files one at a time to keep resets safe.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
