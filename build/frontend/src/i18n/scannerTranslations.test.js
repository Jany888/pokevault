import { describe, expect, test } from 'vitest'

import en from './en'
import { APP_LANGUAGES } from '../utils/appLanguages'
import { CARD_DOWNLOAD_LANGUAGE_CODES, DEFAULT_TCGDEX_SYNC_LANGUAGES, TCGDEX_LANGUAGES, normalizeTcgdexLanguage, normalizeTcgdexLanguageCsv } from '../utils/tcgdexLanguages'

const locales = { en }

const scannerKeys = Object.keys(en.settings).filter(key => key.startsWith('scanner'))

describe('English scanner interface labels', () => {
  test.each(Object.entries(locales))('%s contains the complete scanner flow', (_locale, messages) => {
    for (const key of scannerKeys) {
      expect(messages.settings[key], `missing settings.${key}`).toEqual(expect.any(String))
      expect(messages.settings[key].trim(), `empty settings.${key}`).not.toBe('')
    }
  })
})

describe('card languages are independent of the website language', () => {
  test('the website supports English only', () => {
    expect(APP_LANGUAGES.map(language => language.value)).toEqual(['en'])
  })

  test('Collector downloads default to International and offer all five regional catalogues', () => {
    expect(DEFAULT_TCGDEX_SYNC_LANGUAGES).toEqual(['en'])
    expect(normalizeTcgdexLanguageCsv('')).toBe('en')
    expect(normalizeTcgdexLanguageCsv('invalid')).toBe('en')
    expect(CARD_DOWNLOAD_LANGUAGE_CODES).toEqual(['en', 'ja', 'ko', 'zh-cn', 'id'])
  })

  test.each(['ja', 'zh-cn', 'zh-tw', 'ko', 'id'])('%s remains available for cards and scanner results', code => {
    expect(TCGDEX_LANGUAGES.some(language => language.code === code)).toBe(true)
    expect(normalizeTcgdexLanguage(code)).toBe(code)
  })
})
