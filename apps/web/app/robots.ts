import type { MetadataRoute } from "next";

/**
 * A private work tool: nothing here is for search engines. A route of its own also
 * keeps `/robots.txt` out of the app area's catch all, which would ask the API for
 * `/me` on every crawler visit.
 */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/" } };
}
