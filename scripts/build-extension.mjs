import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mode = process.argv[2] ?? "prelaunch";
if (process.argv.length > 3 || !["prelaunch", "local"].includes(mode)) throw Error("Choose prelaunch or local mode");
const target = await mkdtemp(join(tmpdir(), "pony-pay-extension-"));
await cp(new URL("../extension/", import.meta.url), target, { recursive: true });
if (mode === "local") {
  const file = join(target, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  manifest.name = "Pony Cash (Local Development)";
  manifest.host_permissions = ["http://127.0.0.1/*"];
  manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages
    .replace("connect-src 'none'", "connect-src http://127.0.0.1:3000");
  await writeFile(file, JSON.stringify(manifest, null, 2) + "\n");
  await writeFile(join(target, "config.js"), 'export const origin = "http://127.0.0.1:3000";\n');
}
console.log(target);
