// Builds public/index.html: the super-admin page with the shared manual
// library and the PDF extractor inlined, so the deployed app is one file.
//   node build.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { mainFile } from "./main-repo.mjs";
const here = new URL(".", import.meta.url);
const read = f => readFileSync(new URL(f, here), "utf8");
const strip = s => s.replace(/^if \(typeof module[^\n]*\n?/m, "");
let html = read("src/index.html");
html = html.replace("/*__MANUAL_CORE__*/", () => strip(read("manual-core.cjs")));
/* corrections.json goes in too, so a new edition read in the browser gets
   the same spelling fixes the master was built with. */
const corrections = existsSync(mainFile("corrections.json")) ? readFileSync(mainFile("corrections.json"), "utf8") : "null";
html = html.replace("/*__PDF_EXTRACT__*/", () => `const DEFAULT_CORRECTIONS = ${corrections.replace(/<\//g, "<\\/")};\n` +
  (existsSync(new URL("pdf-extract.cjs", here)) ? strip(read("pdf-extract.cjs")) : ""));
mkdirSync(new URL("public/", here), { recursive: true });
writeFileSync(new URL("public/index.html", here), html);
console.log(`public/index.html ${(html.length / 1024).toFixed(0)} KB`);
