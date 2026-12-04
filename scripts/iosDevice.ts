import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "./buildWeb.ts";

const TEAM = "N2X3SV5FDD";
const APP_ID = "com.teoaliano.unframed.ios.dev";
const APP_NAME = "Unframed Dev";

type Device = { udid: string; name: string; state: string };

if (process.platform !== "darwin") {
  console.error("pnpm ios:device needs a Mac with Xcode.");
  process.exit(1);
}

const iosDir = join(repoRoot, "apps", "ios");
const derived = join(iosDir, ".build", "device");
const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: iosDir, stdio: "inherit" });

const has = (command: string) => {
  try {
    execFileSync("which", [command], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const devices = (): Device[] => {
  const out = join(tmpdir(), `unframed-devices-${process.pid}.json`);
  execFileSync("xcrun", ["devicectl", "list", "devices", "--quiet", "--json-output", out], { stdio: "ignore" });
  const listed = JSON.parse(readFileSync(out, "utf8")).result.devices as Array<{
    hardwareProperties: { udid?: string; platform?: string; reality?: string };
    deviceProperties: { name?: string };
    connectionProperties: { tunnelState?: string; pairingState?: string };
  }>;
  rmSync(out, { force: true });
  return listed
    .filter((d) => d.hardwareProperties.platform === "iOS" && d.hardwareProperties.reality === "physical" && d.hardwareProperties.udid)
    .map((d) => ({ udid: d.hardwareProperties.udid!, name: d.deviceProperties.name ?? "device", state: d.connectionProperties.tunnelState ?? "unknown" }));
};

if (!has("xcodegen")) {
  console.error("Install XcodeGen first: brew install xcodegen");
  process.exit(1);
}

const wanted = process.env.UNFRAMED_IOS_DEVICE;
const all = devices();
const device = wanted
  ? all.find((d) => d.udid === wanted || d.name === wanted)
  : (all.find((d) => d.state === "connected") ?? all.find((d) => d.state !== "unavailable"));
if (!device) {
  console.error("No iPhone or iPad is reachable. Plug it in with a cable, unlock it, tap Trust, and turn on Developer Mode in Settings, Privacy & Security.");
  if (all.length) console.error(`Known devices: ${all.map((d) => `${d.name} (${d.state})`).join(", ")}. Pick one with UNFRAMED_IOS_DEVICE=<name>.`);
  process.exit(1);
}

console.log(`Building ${APP_NAME} for ${device.name}`);
run("xcodegen", ["generate", "--quiet"]);
run("xcodebuild", [
  "-project", "Unframed.xcodeproj",
  "-scheme", "Unframed",
  "-configuration", "Debug",
  "-destination", `id=${device.udid}`,
  "-derivedDataPath", derived,
  "-allowProvisioningUpdates",
  "-allowProvisioningDeviceRegistration",
  "-quiet",
  `DEVELOPMENT_TEAM=${TEAM}`,
  "CODE_SIGN_STYLE=Automatic",
  `PRODUCT_BUNDLE_IDENTIFIER=${APP_ID}`,
  `PRODUCT_DISPLAY_NAME=${APP_NAME}`,
  "build",
]);

const app = join(derived, "Build", "Products", "Debug-iphoneos", "Unframed.app");
if (!existsSync(app)) throw new Error(`xcodebuild did not write ${app}.`);
console.log(`Installing on ${device.name}`);
run("xcrun", ["devicectl", "device", "install", "app", "--device", device.udid, app]);
run("xcrun", ["devicectl", "device", "process", "launch", "--device", device.udid, APP_ID]);
console.log(`${APP_NAME} is on ${device.name}. If it does not open, trust the developer in Settings, General, VPN & Device Management.`);
