import { defineConfig } from '@playwright/test'
import base from './playwright.webkit.config.js'

export default defineConfig({
  ...base,
  testMatch: ['mobile-layout.spec.js', 'catalogue-picker-responsive.spec.js'],
  outputDir: './test-results-mobile-webkit',
  use: { ...base.use, baseURL: 'http://127.0.0.1:4175', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4175',
    url: 'http://127.0.0.1:4175/__card-system',
    reuseExistingServer: !process.env.CI,
  },
})
