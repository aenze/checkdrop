import { isIP, SocketAddress } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

function normalizeAddress(value: string): string | null {
  const input = value.trim();
  const family = isIP(input);
  if (!family || input.includes("%")) return null;
  const address = new SocketAddress({
    address: input,
    family: family === 4 ? "ipv4" : "ipv6",
  }).address;
  // Node exposes IPv4 peers as IPv4-mapped IPv6 when listening on a dual-stack socket.
  return address.startsWith("::ffff:") && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
}

/** One IPv6 subscriber must not acquire a fresh admission budget for every interface address. */
export function clientAdmissionKey(value: string): string {
  const address = normalizeAddress(value);
  if (!address || isIP(address) !== 6) return address ?? value;
  const [head = "", tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const words =
    tail === undefined
      ? left
      : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  return `${words
    .slice(0, 4)
    .map((word) => Number.parseInt(word, 16).toString(16))
    .join(":")}::/64`;
}

/** Forwarding headers have authority only when the immediate peer is explicitly trusted. */
export function createClientAddressResolver(trustedProxyAddresses: readonly string[] = []) {
  const trusted = new Set(
    trustedProxyAddresses.map((value) => {
      const address = normalizeAddress(value);
      if (!address) throw new Error("Trusted proxy addresses must be literal IP addresses.");
      return address;
    }),
  );
  return (context: Context): string => {
    let peer: string | null;
    try {
      peer = normalizeAddress(getConnInfo(context).remote.address ?? "");
    } catch {
      // In-process requests have no socket. Never replace missing connection data with a header.
      peer = null;
    }
    if (!peer) return "unknown";
    if (!trusted.has(peer)) return peer;

    const forwarded = context.req.header("X-Forwarded-For")?.split(",") ?? [];
    // Walk from the socket toward the client; anything left of an untrusted hop is untrusted input.
    for (let index = forwarded.length - 1; index >= 0 && trusted.has(peer); index -= 1) {
      const address = normalizeAddress(forwarded[index] ?? "");
      if (!address) return peer;
      peer = address;
    }
    return peer;
  };
}
