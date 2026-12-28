import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * Hosts a Source's configuration names (a mail server, a CalDAV address) are
 * chosen by whoever adds the Source, so the server must not be pointed at its
 * own network: loopback, private ranges, link-local (cloud metadata at
 * 169.254.169.254), CGNAT and IPv6 unique-local addresses are refused unless
 * the operator allows them (`VIRGA_ALLOW_PRIVATE_HOSTS=1`).
 */
export type HostCheck = (host: string) => Promise<void>

function v4(ip: string): number[] | undefined {
  const parts = ip.split('.')
  if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/u.test(part))) return undefined
  const bytes = parts.map(Number)
  return bytes.every(n => n <= 255) ? bytes : undefined
}

function privateV4([a = 0, b = 0, c = 0]: readonly number[]): boolean {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 100 && b >= 64 && b <= 127)
    || (a === 198 && (b === 18 || b === 19)) || a >= 224 || a === 240
}

/** An IPv6 address as 16 bytes, with a dotted IPv4 tail read too; `undefined` when it is not one. */
function v6(ip: string): number[] | undefined {
  if (isIP(ip) !== 6) return undefined
  let text = ip
  const tail = /(\d+\.\d+\.\d+\.\d+)$/u.exec(text)?.[1]
  if (tail) {
    const four = v4(tail)
    if (!four) return undefined
    const [a = 0, b = 0, c = 0, d = 0] = four
    text = `${text.slice(0, -tail.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head = '', rest] = text.split('::')
  const left = head ? head.split(':') : []
  const right = rest ? rest.split(':') : []
  const fill = rest === undefined ? 0 : 8 - left.length - right.length
  const groups = [...left, ...Array.from({ length: fill }, () => '0'), ...right].map(group => Number.parseInt(group, 16))
  if (groups.length !== 8 || groups.some(group => Number.isNaN(group))) return undefined
  return groups.flatMap(group => [group >> 8, group & 0xff])
}

/** An address on this machine or its own network rather than the internet. */
export function privateAddress(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/gu, '').replace(/%.*$/u, '')
  const four = v4(lower)
  if (four) return privateV4(four)
  const bytes = v6(lower)
  if (!bytes) return false
  const zero = (from: number, to: number): boolean => bytes.slice(from, to).every(byte => byte === 0)
  const [b0 = 0, b1 = 0] = bytes
  // IPv4 inside IPv6: mapped (::ffff:0:0/96), compatible (::/96), NAT64 (64:ff9b::/96), 6to4 (2002::/16).
  if (zero(0, 10) && ((bytes[10] === 0xff && bytes[11] === 0xff) || zero(10, 12))) return zero(0, 16) || privateV4(bytes.slice(12))
  if (b0 === 0x00 && b1 === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zero(4, 12)) return privateV4(bytes.slice(12))
  if (b0 === 0x20 && b1 === 0x02) return privateV4(bytes.slice(2, 6))
  // Teredo (2001::/32) carries a client address too; nothing a mail or calendar server needs.
  if (b0 === 0x20 && b1 === 0x01 && zero(2, 4)) return true
  // Unique-local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8.
  return (b0 & 0xfe) === 0xfc || b0 === 0xfe || b0 === 0xff
}

/** A name that is plainly local without asking DNS: `localhost`, `*.local`, `*.internal`, or a private address. */
export function localName(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  return name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name.endsWith('.internal')
    || (isIP(name) !== 0 && privateAddress(name))
    // A numeric last label is no real name: an IPv4 address in another spelling (`127.1`, `0x7f.1`, `2130706433`).
    || (isIP(name) === 0 && /(?:^|\.)(?:0x[0-9a-f]*|\d+)$/u.test(name))
}

/** Refuses a host that is local by name or resolves to any private address. */
export function publicHostCheck(resolve: (host: string) => Promise<readonly string[]> = async host => (await lookup(host, { all: true })).map(entry => entry.address)): HostCheck {
  return async host => {
    if (localName(host)) throw new Error(`${host} is on the server's own network; the operator can allow that with VIRGA_ALLOW_PRIVATE_HOSTS=1`)
    const name = host.replace(/^\[|\]$/gu, '')
    // An address literal is judged by itself (localName above); a name by every address it resolves to.
    // Between this check and the connection a name could resolve elsewhere, but both kinds use TLS with
    // the certificate checked against the name, so a rebound address on the server's network fails there.
    if (isIP(name) !== 0) return
    const addresses = await resolve(name)
    if (addresses.some(privateAddress)) throw new Error(`${host} points at the server's own network; the operator can allow that with VIRGA_ALLOW_PRIVATE_HOSTS=1`)
  }
}

/** Allows every host: for operators whose mail or calendar server is on their own network, and tests. */
export const anyHost: HostCheck = async () => {}
