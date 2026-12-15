import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const htmlPath = path.resolve(process.cwd(), "index.html");
const outPath = path.resolve(process.cwd(), "src", "index-html.ts");
const html = readFileSync(htmlPath, "utf8");
writeFileSync(
  outPath,
  `// Auto-generated from index.html by scripts/embed-html.mjs\nexport const INDEX_HTML = ${JSON.stringify(html)};\n`,
  "utf8"
);
