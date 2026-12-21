import type { NextConfig } from "next";
import { loadEnvConfig } from "@next/env";
import path from "path";
import { fileURLToPath } from "url";

const root = path.dirname(fileURLToPath(import.meta.url));

// Also load repo-root .env (scraper + shared keys like ANTHROPIC_API_KEY)
loadEnvConfig(root);
loadEnvConfig(path.resolve(root, ".."));

const nextConfig: NextConfig = {
  // Keep pdfkit out of the bundler so its AFM font metrics resolve from node_modules
  // (otherwise Turbopack rewrites __dirname to C:\ROOT and Helvetica.afm 404s).
  serverExternalPackages: ['pdfkit', 'fontkit'],
  // Parent folder also has a package-lock.json (the scraper). Pin Turbopack to web/.
  turbopack: {
    root,
  },
  // Resume PDFs register Caladea/Cambria from web/fonts at runtime.
  outputFileTracingIncludes: {
    '/*': ['./fonts/**/*'],
  },
};

export default nextConfig;
