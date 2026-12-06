import { describe, expect, it } from 'vitest'
import { defaultTagColor, parseSearchQuery } from '@shared/library'
import { fillPlaceholders, findPlaceholders } from '@shared/placeholders'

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

describe('placeholders', () => {
  it('finds unique placeholders with defaults', () => {
    expect(findPlaceholders('ssh {{user:root}}@{{host}} -p {{ port : 22 }} # {{host}}')).toEqual([
      { name: 'user', defaultValue: 'root' },
      { name: 'host', defaultValue: '' },
      { name: 'port', defaultValue: '22' }
    ])
  })

  it('fills values and falls back to defaults', () => {
    expect(fillPlaceholders('ssh {{user:root}}@{{host}}', { host: 'web-01' })).toBe(
      'ssh root@web-01'
    )
  })

  it('leaves unknown placeholders without defaults and supports escaping', () => {
    expect(fillPlaceholders('echo {{x}} {{{{literal}}', {})).toBe('echo {{x}} {{literal}}')
    expect(findPlaceholders('{{{{literal}}')).toEqual([])
  })
})

describe('defaultTagColor', () => {
  it('is stable and case-insensitive', () => {
    expect(defaultTagColor('Docker')).toBe(defaultTagColor('docker'))
  })
})
