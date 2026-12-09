# Interface and Card Languages

## Website Interface

The website is English-only, including scanner controls, settings, and status
messages. The English text is stored in
[frontend/src/i18n/locales/en.json](../frontend/src/i18n/locales/en.json).
Non-English interface catalogs and their import wrappers are removed. A stored
interface-language preference cannot switch the site into another language.

When changing interface text, preserve existing keys, nesting, and placeholders
such as `{name}` and `{count}`. Run `npm run check:translations` from `frontend/`.
That check validates English text and literal UI keys and rejects additional
website-language catalogs. The former multi-language website/Weblate workflow
is not the supported interface-language workflow for this revision.

## Card and Scanner Languages

Card languages are independent of website text. Keep all supported TCGdex card
languages, including Japanese, Simplified Chinese, Traditional Chinese, Korean,
and Indonesian. Do not remove card data, recognition prompts, language aliases,
or fallback logic as part of website translation cleanup.

- [Frontend card-language helpers](../frontend/src/utils/tcgdexLanguages.js)
  define card-language labels, selectors, and aliases.
- [Backend card-language helpers](../backend/services/tcgdex_languages.py)
  normalize and validate catalog and scanner language identifiers.
- [Scanner recognition](../backend/api/recognize.py) uses these card-language
  helpers, not website translation catalogs.
- `TCGDEX_SYNC_LANGUAGES` and the admin's catalog-language controls select which
  card languages to synchronize. The default is English only. In Settings >
  Data & Sync, select extra card languages and use Download Selected Card
  Languages to save and download them. This does not change the website language.
- Card-language filters and stored card-language metadata remain multilingual.
  Recognition results depend on the configured provider and available card data.

## Downloaded and displayed card languages

Settings > Data & Sync has two independent checklists:

- **Card data to download** selects the languages fetched and maintained by sync,
  including catalogue data, prices and local card images.
- **Card languages to display** selects which downloaded languages are offered in
  browsing/search, official collections, Pokedex and card pickers. **Save displayed
  languages** applies this without starting a sync. At least one language stays
  selected. A language can be hidden while its data continues downloading.

For example, download English, Japanese and Simplified Chinese, but display only
English and Japanese. Later enable Simplified Chinese to use its cached cards
immediately. Hiding data never deletes cards, images, ownership or list entries.
Tracked sets remain in the background sync scope even when hidden from browsing.
English price/image fallback can still use cached English data internally.

The global admin setting `card_display_languages` uses the existing Settings
table; no schema migration is needed. Until explicitly saved, an existing
installation keeps its previous language visibility, including tracked-language
pins. Full backups preserve the display selection. Image review has its own
language dropdown so an administrator can review downloaded languages that are
hidden from ordinary browsing.

## Scanner Label Test

[frontend/src/i18n/scannerTranslations.test.js](../frontend/src/i18n/scannerTranslations.test.js)
checks that the scanner's English UI messages exist. It is not a recognition model or
a card-translation dependency. It also checks that the requested Asian card
languages remain supported while the website language list contains only English.
