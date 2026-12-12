import { describe, expect, it } from 'vitest'
import {
  fillPlaceholders,
  findBuiltins,
  findPlaceholders,
  formatPlaceholder,
  hasVariables,
  isValidPlaceholderName,
  rewritePlaceholder,
  SECRET_MASK,
  timeBuiltins
} from '@shared/placeholders'

describe('findPlaceholders', () => {
  it('finds unique variables with defaults, in order of first use', () => {
    expect(findPlaceholders('ssh {{user:root}}@{{host}} -p {{ port : 22 }} # {{host}}')).toEqual([
      { name: 'user', type: 'text', defaultValue: 'root', choices: [] },
      { name: 'host', type: 'text', defaultValue: '', choices: [] },
      { name: 'port', type: 'text', defaultValue: '22', choices: [] }
    ])
  })

  it('reads choice lists, trimming and dropping empty and repeated choices', () => {
    expect(findPlaceholders('deploy {{env| dev |staging||prod|dev}}')).toEqual([
      { name: 'env', type: 'choice', defaultValue: 'dev', choices: ['dev', 'staging', 'prod'] }
    ])
  })

  it('marks a variable secret if any use of it is starred', () => {
    expect(findPlaceholders('login {{token}} && echo {{* token}}')).toEqual([
      { name: 'token', type: 'secret', defaultValue: '', choices: [] }
    ])
  })

  it('keeps the first default given to a repeated variable', () => {
    expect(findPlaceholders('{{a}} {{a:one}} {{a:two}}')[0]?.defaultValue).toBe('one')
  })

  it('ignores escapes, built-ins and unknown @names', () => {
    expect(findPlaceholders('{{{{literal}} {{@date}} {{@nope}}')).toEqual([])
    expect(hasVariables('{{{{literal}} {{@nope}}')).toBe(false)
    expect(hasVariables('echo {{@date}}')).toBe(true)
  })

  it('leaves shell syntax that only looks similar alone', () => {
    expect(findPlaceholders('echo ${HOME} {{ 1 }} {{-x}} {{a b}}')).toEqual([])
  })
})

describe('fillPlaceholders', () => {
  it('fills values and falls back to defaults and first choices', () => {
    expect(
      fillPlaceholders('ssh {{user:root}}@{{host}} --env {{env|dev|prod}}', { host: 'web-01' })
    ).toBe('ssh root@web-01 --env dev')
  })

  it('fills every use of a variable, including an empty value', () => {
    expect(fillPlaceholders('{{x}}-{{x:def}}', { x: '' })).toBe('-')
  })

  it('leaves variables without a value or default, and turns escapes into {{', () => {
    expect(fillPlaceholders('echo {{x}} {{{{literal}}', {})).toBe('echo {{x}} {{literal}}')
  })

  it('fills built-ins only when given', () => {
    expect(
      fillPlaceholders('cp a a.{{@date}}.bak {{@clipboard}}', {}, { builtins: { date: 'D' } })
    ).toBe('cp a a.D.bak {{@clipboard}}')
  })

  it('masks secrets for previews', () => {
    const body = 'mysql -p{{*pw}} {{db}}'
    expect(fillPlaceholders(body, { pw: 'hunter2', db: 'app' }, { maskSecrets: true })).toBe(
      `mysql -p${SECRET_MASK} app`
    )
    expect(fillPlaceholders(body, { pw: 'hunter2', db: 'app' })).toBe('mysql -phunter2 app')
  })

  it('does not treat substituted values as variables', () => {
    expect(fillPlaceholders('{{a}} {{b}}', { a: '{{b}}', b: 'x' })).toBe('{{b}} x')
  })
})

describe('findBuiltins', () => {
  it('lists known built-ins once', () => {
    expect(findBuiltins('{{@date}} {{@time}} {{@date}} {{@what}} {{*@date}}')).toEqual([
      'date',
      'time'
    ])
  })
})

describe('formatPlaceholder and rewritePlaceholder', () => {
  it('formats each type', () => {
    expect(formatPlaceholder({ name: 'a', type: 'text', defaultValue: '', choices: [] })).toBe(
      '{{a}}'
    )
    expect(formatPlaceholder({ name: 'a', type: 'text', defaultValue: ' x ', choices: [] })).toBe(
      '{{a:x}}'
    )
    expect(formatPlaceholder({ name: 'a', type: 'secret', defaultValue: '', choices: [] })).toBe(
      '{{*a}}'
    )
    expect(
      formatPlaceholder({ name: 'a', type: 'choice', defaultValue: '', choices: ['x|y', 'z}'] })
    ).toBe('{{a|xy|z}}')
    // A list with no choices yet stays a list, so the editor can fill it in.
    const empty = { name: 'a', type: 'choice' as const, defaultValue: '', choices: [] }
    expect(formatPlaceholder(empty)).toBe('{{a|}}')
    expect(findPlaceholders('{{a|}}')).toEqual([empty])
    expect(fillPlaceholders('x{{a|}}', {})).toBe('x{{a|}}')
  })

  it('rewrites every use of one variable and nothing else', () => {
    const body = 'scp {{file}} {{user:root}}@{{host}}:{{{{dir}} && echo {{ user }} {{@date}}'
    expect(
      rewritePlaceholder(body, 'user', {
        name: 'login',
        type: 'choice',
        defaultValue: '',
        choices: ['root', 'deploy']
      })
    ).toBe(
      'scp {{file}} {{login|root|deploy}}@{{host}}:{{{{dir}} && echo {{login|root|deploy}} {{@date}}'
    )
  })

  it('round-trips what it writes', () => {
    const p = { name: 'env', type: 'choice' as const, defaultValue: 'a', choices: ['a', 'b'] }
    expect(findPlaceholders(rewritePlaceholder('{{env}}', 'env', p))).toEqual([p])
  })

  it('validates names', () => {
    expect(isValidPlaceholderName('host_1.name-x')).toBe(true)
    expect(isValidPlaceholderName('1host')).toBe(false)
    expect(isValidPlaceholderName('a b')).toBe(false)
  })
})

describe('timeBuiltins', () => {
  it('formats local date and time', () => {
    const now = new Date(2026, 0, 5, 7, 8, 9)
    expect(timeBuiltins(now)).toEqual({
      date: '2026-01-05',
      time: '07:08:09',
      datetime: '2026-01-05_07-08-09',
      timestamp: String(Math.floor(now.getTime() / 1000))
    })
  })
})
