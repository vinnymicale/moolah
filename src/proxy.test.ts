import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";
import nextConfig from "../next.config";

afterEach(() => vi.unstubAllEnvs());

describe("response headers", () => {
  const hsts = () => proxy(new NextRequest("http://localhost/signin")).headers.get("Strict-Transport-Security");

  it("asks browsers to stay on https when the site is served over https", () => {
    vi.stubEnv("AUTH_URL", "https://money.example.com");
    expect(hsts()).toMatch(/max-age=\d+/);
  });

  it("doesn't on a plain http home server, which it would lock out", () => {
    vi.stubEnv("AUTH_URL", "http://192.168.1.5:3000");
    expect(hsts()).toBeNull();
  });

  it("sends a policy that allows Plaid and no other outside script", async () => {
    const [{ headers }] = await nextConfig.headers!();
    const policy = headers.find((h) => h.key === "Content-Security-Policy")!.value;
    const directive = (name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `));
    expect(directive("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive("object-src")).toBe("object-src 'none'");
    expect(directive("script-src")!.match(/https:\S+/g)).toEqual(["https://cdn.plaid.com"]);
  });
});
