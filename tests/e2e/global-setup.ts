import { execFileSync } from 'node:child_process';

/**
 * e2e global setup (tasks.md T004): build dist/ so the real stdio server can be spawned,
 * then reset the test database. Reset runs against TEST_DATABASE_URL, never the dev database.
 */
export default function setup(): void {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) {
    throw new Error('TEST_DATABASE_URL must be set (see .env.example) to run e2e tests.');
  }

  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npm, ['run', '--silent', 'build'], { stdio: 'inherit' });
  execFileSync(npm, ['run', '--silent', 'db:reset'], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: testDatabaseUrl },
  });
}
