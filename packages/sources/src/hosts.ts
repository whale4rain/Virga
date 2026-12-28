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
  const parts = ip.split('.').map(Number)
  return parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : undefined
}

/** An address on this machine or its own network rather than the internet. */
export function privateAddress(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/gu, '')
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(lower)?.[1]
  const four = v4(mapped ?? lower)
  if (four) {
    const [a = 0, b = 0] = four
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  if (isIP(lower) !== 6) return false
  return lower === '::' || lower === '::1' || /^f[cd]/u.test(lower) || /^fe[89ab]/u.test(lower) || lower.startsWith('ff')
}

/** A name that is plainly local without asking DNS: `localhost`, `*.local`, `*.internal`, or a private address. */
export function localName(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  return name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name.endsWith('.internal')
    || (isIP(name) !== 0 && privateAddress(name))
}

/** Refuses a host that is local by name or resolves to any private address. */
export function publicHostCheck(resolve: (host: string) => Promise<readonly string[]> = async host => (await lookup(host, { all: true })).map(entry => entry.address)): HostCheck {
  return async host => {
    if (localName(host)) throw new Error(`${host} is on the server's own network; the operator can allow that with VIRGA_ALLOW_PRIVATE_HOSTS=1`)
    const name = host.replace(/^\[|\]$/gu, '')
    if (isIP(name) !== 0) return
    const addresses = await resolve(name)
    if (addresses.some(privateAddress)) throw new Error(`${host} points at the server's own network; the operator can allow that with VIRGA_ALLOW_PRIVATE_HOSTS=1`)
  }
}

/** Allows every host: for operators whose mail or calendar server is on their own network, and tests. */
export const anyHost: HostCheck = async () => {}
