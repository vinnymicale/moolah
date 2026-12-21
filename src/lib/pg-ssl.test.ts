import { describe, it, expect } from "vitest";
import { pgPoolConfig } from "./pg-ssl";

describe("pgPoolConfig", () => {
  it("moves require out of the URL and demands a verified chain", () => {
    const r = pgPoolConfig("postgresql://u:p@ep-x.neon.tech/db?sslmode=require");
    expect(r.connectionString).toBe("postgresql://u:p@ep-x.neon.tech/db");
    expect(r.ssl).toEqual({ rejectUnauthorized: true });
  });

  it("treats prefer the same way, since today it means full verification", () => {
    const r = pgPoolConfig("postgresql://u:p@h/db?sslmode=prefer");
    expect(r.ssl).toEqual({ rejectUnauthorized: true });
  });

  it("keeps verify-ca lenient about the hostname", () => {
    const r = pgPoolConfig("postgresql://u:p@h/db?sslmode=verify-ca");
    expect(r.ssl).toEqual({ rejectUnauthorized: false });
  });

  it("preserves other query params when stripping sslmode", () => {
    const r = pgPoolConfig("postgresql://u:p@h/db?sslmode=require&channel_binding=require");
    expect(r.connectionString).toContain("channel_binding=require");
    expect(r.connectionString).not.toContain("sslmode");
  });

  // These emit no warning, so pg should keep parsing them itself.
  it.each(["verify-full", "disable", "allow"])("leaves sslmode=%s untouched", (mode) => {
    const url = `postgresql://u:p@h/db?sslmode=${mode}`;
    expect(pgPoolConfig(url)).toEqual({ connectionString: url });
  });

  it("leaves a URL with no sslmode untouched", () => {
    const url = "postgresql://u:p@localhost:5433/finance";
    expect(pgPoolConfig(url)).toEqual({ connectionString: url });
  });

  it("passes through undefined and unparseable values rather than throwing", () => {
    expect(pgPoolConfig(undefined)).toEqual({ connectionString: undefined });
    expect(pgPoolConfig("not a url")).toEqual({ connectionString: "not a url" });
  });
});
