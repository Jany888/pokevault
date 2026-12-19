import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

const ROUTES_TO_CHECK = [
  { path: '/', role: 'admin', text: /Explore your collection/i },
  { path: '/', role: 'guest', text: /Public view/i },
  { path: '/collection', role: 'guest', text: /Obsidian Flames/i },
  { path: '/binders', role: 'admin', text: /Favorite Cards/i },
  { path: '/shops', role: 'guest', text: /SpaceCardsKE/i },
  { path: '/proxies', role: 'guest', text: /Proxy Generator/i },
  { path: '/scanner', role: 'guest', text: /Card Scanner/i },
  { path: '/binder-planner', role: 'guest', text: /My Binder Plan/i },
  { path: '/trade-calculator', role: 'guest', text: /Trade Value Calculator/i },
  { path: '/views', role: 'guest', text: /Missing at SpaceCardsKE/i },
  { path: '/cart', role: 'guest', text: /Shopping cart/i },
  { path: '/search', role: 'guest', text: /Pikachu/i },
  { path: '/pokedex', role: 'guest', text: /Pokédex/i },
  { path: '/trades', role: 'admin', text: /Trades/i },
  { path: '/settings', role: 'admin', text: /Settings/i },
]

test.describe('Responsive layout & zero-error guards across all key routes', () => {
  test('every core admin and guest route loads cleanly with zero horizontal document overflow and zero page errors', async ({ browser }) => {
    for (const role of ['guest', 'admin']) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      const harness = await installSampleApp(page, { role })

      for (const route of ROUTES_TO_CHECK.filter(r => r.role === role)) {
        await page.goto(route.path)
        await expect(page.getByText(route.text).first()).toBeVisible()
        const overflowX = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth))
        expect(overflowX, `Unexpected horizontal overflow on ${route.path} (${role})`).toBe(0)
      }

      if (role === 'guest') {
        expect(harness.dbWrites).toEqual([])
      }
      expect(harness.pageErrors).toEqual([])
      await ctx.close()
    }
  })
})
