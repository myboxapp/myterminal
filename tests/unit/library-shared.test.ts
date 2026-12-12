import { describe, expect, it } from 'vitest'
import { defaultTagColor, parseSearchQuery } from '@shared/library'

describe('parseSearchQuery', () => {
  it('splits filters from free text', () => {
    expect(parseSearchQuery('label:prod tag:"my tag" type:scripts is:fav restart nginx')).toEqual({
      text: 'restart nginx',
      kinds: ['script'],
      labelNames: ['prod'],
      tagNames: ['my tag'],
      favoritesOnly: true
    })
  })

  it('keeps unknown key:value words as text', () => {
    expect(parseSearchQuery('http://example.com user:root').text).toBe(
      'http://example.com user:root'
    )
  })
})

describe('defaultTagColor', () => {
  it('is stable and case-insensitive', () => {
    expect(defaultTagColor('Docker')).toBe(defaultTagColor('docker'))
  })
})
