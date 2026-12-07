// Fetching what a user names by link (calendar subscriptions) without letting
// the link lead into the server's own network: only https, only public
// addresses, every redirect checked again, and a limit on the size.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_REDIRECTS = 5;

export class LinkNotAllowed extends Error {}

function isPrivateIPv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number) as [number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/**
 * The eight 16-bit groups of an IPv6 address, however it is written
 * (`::` shortened, an IPv4 address at the end, a zone such as `%eth0`);
 * null if it is not one.
 */
export function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase().replace(/%.*$/, "");
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    if (isIP(dotted[2]!) !== 4) return null;
    const [a, b, c, d] = dotted[2]!.split(".").map(Number) as [number, number, number, number];
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (part: string) => (part ? part.split(":") : []);
  const head = groupsOf(halves[0]!);
  const tail = halves.length === 2 ? groupsOf(halves[1]!) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/**
 * Whether an address belongs to a private, local or otherwise special
 * network. An IPv4 address carried inside an IPv6 address (mapped,
 * translated, NAT64, 6to4) counts as that IPv4 address, whichever way it is
 * written; anything that is not a valid address counts as private.
 */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) return isPrivateIPv4(address);
  const g = ipv6Groups(address);
  if (!g) return true;
  const ipv4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // ::ffff:a.b.c.d (mapped) and ::ffff:0:a.b.c.d (translated)
  if (zero(0, 5) && g[5] === 0xffff) return isPrivateIPv4(ipv4(g[6]!, g[7]!));
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return isPrivateIPv4(ipv4(g[6]!, g[7]!));
  // ::, ::1 and the old IPv4-compatible ::a.b.c.d
  if (zero(0, 6)) return true;
  // NAT64: the well-known prefix 64:ff9b::/96 carries an IPv4 address, the local 64:ff9b:1::/48 is private
  if (g[0] === 0x64 && g[1] === 0xff9b) return zero(2, 6) ? isPrivateIPv4(ipv4(g[6]!, g[7]!)) : true;
  // 6to4 (2002::/16) carries an IPv4 address; Teredo (2001::/32) hides one
  if (g[0] === 0x2002) return isPrivateIPv4(ipv4(g[1]!, g[2]!));
  if (g[0] === 0x2001 && g[1] === 0) return true;
  const first = g[0]!;
  return (
    (first & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (first & 0xffc0) === 0xfe80 || // link local fe80::/10
    (first & 0xffc0) === 0xfec0 || // old site local fec0::/10
    (first & 0xff00) === 0xff00 || // multicast ff00::/8
    (first === 0x0100 && zero(1, 4)) || // discard 100::/64
    (first === 0x2001 && g[1] === 0x0db8) // documentation 2001:db8::/32
  );
}

/** The link as a URL, if it is https and every address its name stands for is public. */
export async function publicUrl(link: string, resolve = lookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new LinkNotAllowed("That is not a valid link.");
  }
  if (url.protocol !== "https:") throw new LinkNotAllowed("Only https links are allowed.");
  if (url.username || url.password) throw new LinkNotAllowed("Links with credentials are not allowed.");
  if (url.port && url.port !== "443") throw new LinkNotAllowed("Only the usual https port is allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await resolve(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addresses.length === 0) throw new LinkNotAllowed("Die Adresse ist nicht erreichbar.");
  if (addresses.some(isPrivateAddress)) throw new LinkNotAllowed("Links into the local network are not allowed.");
  return url;
}

/** The text behind a public https link, following at most a few checked redirects. */
export async function fetchPublicText(link: string, options: { maxBytes?: number; timeoutMs?: number } = {}): Promise<string> {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 20_000);
  let url = await publicUrl(link);
  for (let hop = 0; ; hop++) {
    const response = await fetch(url, { redirect: "manual", signal, headers: { "User-Agent": "Study Manager" } });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (!next || hop >= MAX_REDIRECTS) throw new Error(`HTTP ${response.status}`);
      url = await publicUrl(new URL(next, url).toString());
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reader = response.body?.getReader();
    if (!reader) return "";
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("The response is too large.");
      }
      parts.push(value);
    }
    return new TextDecoder().decode(Buffer.concat(parts));
  }
}
