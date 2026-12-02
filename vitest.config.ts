import { defineConfig } from 'vitest/config';

// Load .env (TEST_DATABASE_URL etc.) without a dotenv dependency. A missing .env is fine.
try {
  process.loadEnvFile('.env');
} catch {
  // no .env present; rely on the real environment
}

export default defineConfig({
  test: {
    // Integration and e2e share TEST_DATABASE_URL, so no two test files may run at once,
    // including files from different projects.
    fileParallelism: false,
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          // All integration files share one test database, so run them one at a time.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.test.ts'],
          environment: 'node',
          fileParallelism: false,
          globalSetup: ['tests/e2e/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
