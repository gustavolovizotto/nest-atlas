// Installs the dependencies of the fixture apps the test suite maps.
// Each directory is a separate install on purpose: the matrix ones pin a NestJS major or an
// HTTP platform, and must not see packages hoisted from a neighbour.
import { execSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const matrix = join(root, "fixtures-matrix");
const targets = [
  join(root, "fixtures"),
  ...readdirSync(matrix, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(matrix, entry.name)),
];

for (const dir of targets) {
  const command = existsSync(join(dir, "package-lock.json")) ? "npm ci" : "npm install";
  console.log(`\n> ${command} in ${dir}`);
  execSync(`${command} --no-audit --no-fund`, { cwd: dir, stdio: "inherit" });
}
