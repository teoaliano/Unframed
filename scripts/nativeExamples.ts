import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NATIVE_EXAMPLES } from "../packages/domain/src/native/examples.ts";

const folder = join(import.meta.dirname, "..", "apps", "ios", "Examples");
for (const [name, value] of Object.entries(NATIVE_EXAMPLES)) await writeFile(join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
