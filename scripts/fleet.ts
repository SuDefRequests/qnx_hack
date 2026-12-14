// Compiles (or checks) every machine of specifications/fleet.yaml into its generated directory.
//   node scripts/fleet.ts compile|check|list
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FLEET } from "../engine/src/fleet.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const command = process.argv[2] ?? "compile";
if (command === "list") {
  for (const m of FLEET) console.log([m.id, m.port, m.generated, m.build, m.targetDir, m.supervisorName].join("\t"));
  process.exit(0);
}
if (command !== "compile" && command !== "check") {
  console.error("usage: node scripts/fleet.ts compile|check|list");
  process.exit(2);
}
let failed = 0;
for (const m of FLEET) {
  const r = spawnSync(process.execPath, [join(root, "engine/src/cli/aionc.ts"), command, join(root, "specifications", m.spec), "--out", join(root, m.generated)], {
    stdio: "inherit",
  });
  if (r.status !== 0) failed += 1;
}
process.exit(failed ? 1 : 0);
