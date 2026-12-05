import { expect, test } from '@playwright/test'

const base = {
  entry_id: '1', dex_id: 1, name_en: 'Bulbasaur', name_de: 'Bisasam', display_number: '#001',
  generation: 1, region: 'Kanto', types: ['grass', 'poison'], owned: false, owned_cards: 0,
  available_printings: 0, sprite_url: '/pokeball.svg', artwork_url: '/pokeball.svg',
  preferred_card: null, preferred_card_id: null, related_forms: [],
}
const charizard = { ...base, entry_id: '6', dex_id: 6, name_en: 'Charizard', name_de: 'Glurak', display_number: '#006' }
const mega = { ...charizard, entry_id: '6:mega-x', name_en: 'Mega Charizard X', name_de: 'Mega-Glurak X', form: 'mega-x' }

for (const storedLanguage of ['en', 'de']) {
  test(`Pokedex stays English with ${storedLanguage} preferences and Japanese card data`, async ({ page }) => {
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(language => {
      localStorage.setItem('token', 'english-interface-test')
      localStorage.setItem('user', JSON.stringify({ id: 1, username: 'Trainer', role: 'admin' }))
      localStorage.setItem('app_language', language)
    }, storedLanguage)
    await page.route(url => url.pathname.startsWith('/api/'), route => {
      const url = new URL(route.request().url())
      const path = decodeURIComponent(url.pathname)
      const species = path.endsWith('/6:mega-x') ? { ...mega, related_forms: [charizard, mega] } : base
      const responses = {
        '/api/auth/mode': { multi_user: false, locked: true },
        '/api/auth/me': { id: 1, username: 'Trainer', role: 'admin', is_active: true, must_change_password: false },
        '/api/settings/': { language: storedLanguage, currency: 'EUR', tcgdex_sync_languages: 'en,ja' },
        '/api/checklists/collections/languages': { languages: ['en', 'ja'] },
        '/api/sync/status': { is_running: false },
        '/api/pokedex': { entries: [base, charizard], summary: { total: 2, owned: 0, missing: 2, visible: 2, mode: 'grouped' } },
        '/api/cards/search': { data: [], total_count: 0, page: 1, page_size: 2000 },
      }
      return route.fulfill({ json: path.startsWith('/api/pokedex/') ? species : responses[path] ?? [] })
    })
    await page.goto('/pokedex?lang=ja')
    await expect(page.getByRole('heading', { name: 'Bulbasaur', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Charizard', exact: true })).toBeVisible()
    await expect(page.getByText('Bisasam', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Glurak', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: /Pok.dex collection language/ })).toHaveValue('ja')
    await page.getByRole('button', { name: /#001 Bulbasaur/ }).click()
    await expect(page.getByRole('heading', { name: 'Bulbasaur', level: 1, exact: true })).toBeVisible()
    await expect(page.getByText('Bisasam', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: /Pok.dex collection language/ })).toHaveValue('ja')
    await page.goto('/pokedex/6:mega-x?mode=forms&lang=ja')
    await expect(page.getByRole('heading', { name: 'Mega Charizard X', level: 1, exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Charizard', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Mega Charizard X', exact: true })).toBeVisible()
    await expect(page.getByText(/Glurak/)).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect(errors).toEqual([])
  })
}
