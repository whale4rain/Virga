import { expect, it } from 'vitest'
import { localName, privateAddress, publicHostCheck } from '../src/index.js'

it('counts loopback, private, link-local, CGNAT and unique-local addresses as the server\'s own network', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '[::1]',
    '[::ffff:7f00:1]', '::ffff:a9fe:a9fe', '::7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', '2001:0:4136:e378::1', 'fec0::1', '198.18.0.1', '192.0.0.8', 'fe80::1%eth0']) {
    expect(privateAddress(ip), ip).toBe(true)
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', 'imap.example.com']) expect(privateAddress(ip), ip).toBe(false)
  expect(localName('localhost')).toBe(true)
  expect(localName('printer.local')).toBe(true)
  expect(localName('metadata.google.internal')).toBe(true)
  expect(localName('10.0.0.5')).toBe(true)
  expect(localName('imap.fastmail.com')).toBe(false)
  for (const odd of ['127.1', '0x7f.1', '2130706433', '0177.0.0.1']) expect(localName(odd), odd).toBe(true)
  expect(privateAddress('2002:0808:0808::1')).toBe(false)
  expect(privateAddress('64:ff9b::808:808')).toBe(false)
})

it('refuses a name that resolves to the server\'s own network, and lets a public one through', async () => {
  const records: Record<string, string[]> = { 'mail.example.com': ['93.184.216.34'], 'sneaky.example.com': ['93.184.216.34', '10.0.0.5'] }
  const check = publicHostCheck(async host => records[host] ?? [])
  await expect(check('mail.example.com')).resolves.toBeUndefined()
  await expect(check('sneaky.example.com')).rejects.toThrow(/own network/)
  await expect(check('169.254.169.254')).rejects.toThrow(/own network/)
  await expect(check('localhost')).rejects.toThrow(/VIRGA_ALLOW_PRIVATE_HOSTS/)
})
