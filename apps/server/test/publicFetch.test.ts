import { describe, expect, it } from "vitest";
import { checkedLookup, fetchPublicText, isPrivateAddress, LinkNotAllowed, publicUrl } from "../src/text/publicFetch.ts";

const resolver = (map: Record<string, string[]>) =>
  (async (host: string) => (map[host] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))) as never;

describe("links the server fetches for users", () => {
  it("knows private and special addresses", () => {
    for (const ip of ["10.1.2.3", "127.0.0.1", "192.168.1.1", "172.18.0.4", "169.254.169.254", "100.64.1.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:192.168.0.1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    for (const ip of ["1.1.1.1", "141.58.1.1", "2606:4700::1111", "172.32.0.1"]) expect(isPrivateAddress(ip)).toBe(false);
  });

  it("sees IPv4 addresses inside IPv6 addresses, in every spelling", () => {
    for (const ip of [
      // IPv4-mapped, as written and as the URL parser rewrites it
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::FFFF:A9FE:A9FE",
      "0:0:0:0:0:ffff:10.0.0.1",
      // IPv4-translated and the old IPv4-compatible form
      "::ffff:0:7f00:1",
      "::127.0.0.1",
      "::7f00:1",
      // NAT64, the well-known prefix and the local one
      "64:ff9b::7f00:1",
      "64:ff9b::192.168.0.1",
      "64:ff9b:1::8.8.8.8",
      // 6to4 and Teredo
      "2002:7f00:1::1",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
      // Other special ranges
      "fec0::1",
      "ff02::1",
      "100::1",
      "2001:db8::1",
      "fe80::1%eth0",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["::ffff:141.58.1.1", "::ffff:8d3a:101", "64:ff9b::8d3a:101", "2002:8d3a:101::1", "2a00:1450:4001:80b::200e"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
    for (const nonsense of ["", "::ffff:999.0.0.1", "1:2:3:4:5:6:7:8:9", "1::2::3", "g::1"]) expect(isPrivateAddress(nonsense), nonsense).toBe(true);
  });

  it("does not connect when a name answers differently at connection time (DNS rebinding)", async () => {
    let calls = 0;
    // Public for the check, then the server's own address for the connection.
    const rebinding = (async () => [{ address: calls++ === 0 ? "141.58.1.1" : "127.0.0.1", family: 4 }]) as never;
    await expect(fetchPublicText("https://rebind.example.org/cal.ics", { resolve: rebinding })).rejects.toBeInstanceOf(LinkNotAllowed);
    expect(calls).toBe(2);
  });

  it("checks every address of a name when connecting, in both ways Node asks", async () => {
    const lookup = checkedLookup(resolver({ "campus.example.org": ["141.58.1.1", "2a00:1450:4001:80b::200e"], "mixed.example.org": ["141.58.1.1", "fd00::1"] }));
    const ask = (host: string, all: boolean) =>
      new Promise((resolve, reject) => lookup(host, { all }, (error, address, family) => (error ? reject(error) : resolve(all ? address : [address, family]))));
    await expect(ask("campus.example.org", false)).resolves.toEqual(["141.58.1.1", 4]);
    await expect(ask("campus.example.org", true)).resolves.toHaveLength(2);
    await expect(ask("mixed.example.org", true)).rejects.toBeInstanceOf(LinkNotAllowed);
    await expect(ask("unknown.example.org", false)).rejects.toMatchObject({ code: "ENOTFOUND" });
  });

  it("refuses links that write a local address as IPv6", async () => {
    for (const link of ["https://[::ffff:127.0.0.1]/", "https://[::ffff:169.254.169.254]/latest/", "https://[64:ff9b::7f00:1]/", "https://[::ffff:7f00:1]/"]) {
      await expect(publicUrl(link, resolver({})), link).rejects.toBeInstanceOf(LinkNotAllowed);
    }
  });

  it("accepts https links to public addresses only", async () => {
    const dns = resolver({ "campus.example.org": ["141.58.1.1"], "router.example.org": ["192.168.1.1"], "auth": ["172.18.0.3"], "mixed.example.org": ["141.58.1.1", "10.0.0.1"] });
    await expect(publicUrl("https://campus.example.org/cal.ics", dns)).resolves.toBeInstanceOf(URL);
    for (const link of [
      "http://campus.example.org/cal.ics",
      "https://router.example.org/",
      "https://auth/",
      "https://mixed.example.org/",
      "https://192.168.1.1/",
      "https://[::1]/",
      "https://user:pw@campus.example.org/",
      "https://campus.example.org:8443/",
      "file:///etc/passwd",
      "https://unknown.example.org/",
    ]) {
      await expect(publicUrl(link, dns), link).rejects.toBeInstanceOf(LinkNotAllowed);
    }
  });
});
