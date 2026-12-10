const { defineConfig } = require('playwright/test');

// Never send test writes to a non-local API. Start against a disposable SQLite DB.
const apiURL = process.env.API_URL || 'http://127.0.0.1:8000';
const uiURL = process.env.BASE_URL || 'http://127.0.0.1:5000';
for (const url of [apiURL, uiURL]) {
  if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
    throw new Error('Shop tests require loopback URLs and a disposable local database');
  }
}

module.exports = defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.cjs',
  timeout: 30000,
  retries: 0,
  workers: 1,
  use: { baseURL: uiURL, trace: 'retain-on-failure' },
  projects: [{ name: 'api', testMatch: '**/api/*.spec.cjs' },
    { name: 'chromium', testMatch: '**/ui/*.spec.cjs', use: { browserName: 'chromium' } }],
});
