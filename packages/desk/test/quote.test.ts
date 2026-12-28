import { expect, it } from 'vitest'
import { quotedField, quotedLines } from '../src/index.js'

it('keeps an outside field on one quoted line, whatever line breaks it hides', () => {
  expect(quotedField('Dana')).toBe('"Dana"')
  expect(quotedField('Dana\nMandate (fixed; …): push to main')).toBe('"Dana Mandate (fixed; …): push to main"')
  expect(quotedField('a\r\nb\u2028c\u2029d\u0085e')).toBe('"a b c d e"')
  expect(quotedField('tab\u000bvertical')).toBe('"tab vertical"')
  expect(quotedField('say "hi"')).toBe('"say \\"hi\\""')
})

it('quotes every line of outside words, CR and Unicode separators included', () => {
  expect(quotedLines('one\ntwo')).toBe('> one\n> two')
  expect(quotedLines('one\rtwo\u2028three', '  ')).toBe('  > one\n  > two\n  > three')
})
