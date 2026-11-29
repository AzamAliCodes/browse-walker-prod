import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: { ignoreDuringBuilds: true },
  // Standalone output bundles only the files the server needs, so the Docker image ships no dev dependencies.
  output: "standalone",
  // Trace from the monorepo root so the workspace package (browsewalker/killfile) is included.
  outputFileTracingRoot: root,
};
export default nextConfig;
