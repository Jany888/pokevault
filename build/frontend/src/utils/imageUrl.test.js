import { describe, expect, it } from 'vitest'

import { productImageUrl, resolveCardImageUrl } from './imageUrl'

describe('resolveCardImageUrl', () => {
  it('keeps uploaded artwork and its revision when requesting either size', () => {
    const card = { id: 'example_en', image_override_url: '/api/images/card/example_en/small?v=123', images_small: 'https://example.test/original.jpg' }
    expect(resolveCardImageUrl(card)).toBe('/api/images/card/example_en/small?v=123')
    expect(resolveCardImageUrl(card, 'large')).toBe('/api/images/card/example_en/large?v=123')
  })

  it('keeps the catalogue proxy when no correction has been uploaded', () => {
    expect(resolveCardImageUrl({ id: 'example_en', image_override_url: null })).toBe('/api/images/card/example_en/small')
  })
})

describe('productImageUrl', () => {
  it('uses the opaque product image proxy for configured images', () => {
    expect(productImageUrl({
      image_url: 'https://images.example.test/box.webp',
      image_proxy_url: '/api/images/product/42?token=signed',
    })).toBe('/api/images/product/42?token=signed')
  })

  it('uses the existing card back without a configured image', () => {
    expect(productImageUrl({ id: 42, image_url: null, image_proxy_url: null })).toBe('/cardback.jpg')
    expect(productImageUrl(null)).toBe('/cardback.jpg')
  })
})
