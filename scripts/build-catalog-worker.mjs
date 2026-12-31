import {build} from 'esbuild';
import {gzipSync} from 'node:zlib';
import {mkdirSync,writeFileSync} from 'node:fs';

// Bundle only the inference and storage runtime. PDF extraction and OAuth live in Next.
const result=await build({
  entryPoints:['scripts/catalog-cloud.ts'],bundle:true,platform:'node',target:'node22',
  format:'cjs',minify:true,write:false,external:['pdfjs-dist','@napi-rs/canvas'],
  legalComments:'inline',
});
mkdirSync('.margin-build',{recursive:true});
writeFileSync('.margin-build/worker.gz',gzipSync(result.outputFiles[0].contents));
if(process.env.VERCEL_ENV==="preview" && process.env.VERCEL_GIT_COMMIT_REF==="release/margin-hosted-v2")await import("./verify-hosted.mjs");

