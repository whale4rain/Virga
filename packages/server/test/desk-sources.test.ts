import { describe, expect, it } from 'vitest'
import { deskSourcesFrom } from '../src/capability.js'
import { githubApiFrom } from '../src/index.js'

describe('VIRGA_SOURCES', () => {
  it('turns on the listed kinds, once each, and leaves GitHub implied', () => {
    expect(deskSourcesFrom(undefined)).toEqual([])
    expect(deskSourcesFrom(' Slack, feishu ,slack,github ')).toEqual(['slack', 'feishu'])
    expect(deskSourcesFrom('mail,calendar')).toEqual(['mail', 'calendar'])
    expect(deskSourcesFrom('lark')).toEqual(['lark'])
  })

  it('refuses an unknown kind, and Feishu with Lark', () => {
    expect(() => deskSourcesFrom('slack,teams')).toThrow(/teams is not a Source kind/)
    expect(() => deskSourcesFrom('feishu,lark')).toThrow(/feishu or lark/)
  })
})

describe('VIRGA_GITHUB_API', () => {
  it('takes GitHub Enterprise over https, and http only on this machine', () => {
    expect(githubApiFrom(undefined)).toBeUndefined()
    expect(githubApiFrom(' https://ghe.example.com/api/v3/ ')).toBe('https://ghe.example.com/api/v3')
    expect(githubApiFrom('http://127.0.0.1:9900')).toBe('http://127.0.0.1:9900')
    expect(() => githubApiFrom('http://ghe.example.com/api/v3')).toThrow(/https/)
    expect(() => githubApiFrom('not a url')).toThrow(/not a URL/)
  })
})
