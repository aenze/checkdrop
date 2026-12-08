import { expect } from "vitest";

const defaults = (value: string): string => {
  const expanded = value.replace(/\$\{[^{}:]+:-([^{}]*)\}/g, "$1");
  return expanded === value ? value : defaults(expanded);
};

/** Shared by the public compose.yaml test and the private staging test. */
// biome-ignore lint/suspicious/noExplicitAny: parsed YAML
export function expectStaticProxyPeers(compose: any) {
  const network = compose.networks.proxy.ipam.config[0];
  const web = defaults(compose.services.web.networks.proxy.ipv4_address);
  const app = defaults(compose.services.app.networks.proxy.ipv4_address);
  expect(web).not.toBe(app);
  expect(web).not.toBe(defaults(network.gateway));
  expect(app).not.toBe(defaults(network.gateway));
  expect(defaults(compose.services.app.environment.CHECKDROP_TRUSTED_PROXY_IPS)).toBe(web);
  expect(compose.services.web.depends_on.app.condition).toBe("service_healthy");
}
