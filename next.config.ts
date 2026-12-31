import type { NextConfig } from "next";

const config: NextConfig = {
  // PDF.js resolves its sibling worker from the installed package on the server.
  serverExternalPackages: ["pdfjs-dist", "@vercel/drives", "@vercel/sandbox"],
  outputFileTracingIncludes: {"/api/ai/study":["./.margin-build/worker.gz"],"/api/auth/disconnect":["./.margin-build/worker.gz"]},
};

export default config;
