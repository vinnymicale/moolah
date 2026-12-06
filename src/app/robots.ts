import type { MetadataRoute } from "next";

// Disallow everything. There is nothing here worth indexing: a real instance
// holds one household's private finances, and the demo is a fixture. Crawlers
// that honour this stop costing us function invocations and origin transfer,
// which is what pushed the Hobby deployment over its free limits.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", disallow: "/" }],
  };
}
