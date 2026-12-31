import {build} from 'esbuild';
import {gzipSync} from 'node:zlib';
import {mkdirSync,writeFileSync,cpSync,copyFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createRequire} from 'node:module';

// The PDF loader uses createRequire at runtime. Keep the native module and the
// sibling PDF worker together even when Vercel prunes optional pnpm symlinks.
const pdf=createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.mjs");
const canvas=createRequire(pdf).resolve("@napi-rs/canvas");
const resolveCanvas=createRequire(canvas);
resolveCanvas("@napi-rs/canvas");
const native=Object.keys(resolveCanvas.cache)
  .find(f=>f.endsWith(".node")&&f.includes("canvas"));
if(!native)throw Error("No native PDF canvas for this build platform");
const root=".margin-build/pdf";
mkdirSync(root,{recursive:true});
for(const file of ["pdf.mjs","pdf.worker.mjs"])copyFileSync(join(dirname(pdf),file),join(root,file));
cpSync(dirname(canvas),join(root,"canvas"),{recursive:true});
copyFileSync(native,join(root,"canvas",native.split(/[\\/]/).at(-1)));
const canvasBinding=createRequire(import.meta.url)("../.margin-build/pdf/canvas");
if(!canvasBinding.DOMMatrix||!canvasBinding.Path2D)throw Error("Incomplete PDF runtime");

// Bundle only the inference and storage runtime. PDF extraction and OAuth live in Next.
const result=await build({
  entryPoints:['scripts/catalog-cloud.ts'],bundle:true,platform:'node',target:'node22',
  format:'cjs',minify:true,write:false,external:['pdfjs-dist','@napi-rs/canvas'],
  legalComments:'inline',
});
mkdirSync('.margin-build',{recursive:true});
writeFileSync('.margin-build/worker.gz',gzipSync(result.outputFiles[0].contents));
if(process.env.VERCEL_ENV==="preview" && process.env.VERCEL_GIT_COMMIT_REF==="release/margin-hosted-v2")await import("./verify-hosted.mjs");
