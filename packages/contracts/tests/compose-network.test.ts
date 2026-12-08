import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { expectStaticProxyPeers } from "./compose-network.js";

describe("proxy network allocation", () => {
  it("compose.yaml keeps both peers static and trusts only the web address", () => {
    const compose = parse(readFileSync(new URL("../../../compose.yaml", import.meta.url), "utf8"));
    expectStaticProxyPeers(compose);
    expect(compose.networks.proxy.ipam.config[0].subnet).toContain("172.31.255.0/29");
  });
});
