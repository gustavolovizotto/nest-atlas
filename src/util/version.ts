import * as fs from "node:fs";
import * as path from "node:path";

/** Version of this package, read from its package.json (two levels up from src/util and dist/util). */
export function toolVersion(): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}
