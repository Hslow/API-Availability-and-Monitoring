// Copies the built dashboard (dashboard/client/dist) into backend/public, which is where the
// backend serves the frontend from. Cross-platform (no `cp -r` / `xcopy` needed).
// Keeps backend/public/README.md (the attach-point note) and removes any previous build.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dashboard", "client", "dist");
const pub = path.join(root, "backend", "public");

if (!existsSync(path.join(dist, "index.html"))) {
  console.error("No build found at dashboard/client/dist. Run `npm run build --prefix dashboard/client` first.");
  process.exit(1);
}
mkdirSync(pub, { recursive: true });
for (const entry of readdirSync(pub)) {
  if (entry === "README.md") continue;
  rmSync(path.join(pub, entry), { recursive: true, force: true });
}
cpSync(dist, pub, { recursive: true });
console.log(`Dashboard copied into ${path.relative(root, pub)}/ (${readdirSync(pub).length} entries)`);
