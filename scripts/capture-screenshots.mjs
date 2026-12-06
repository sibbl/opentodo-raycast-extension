#!/usr/bin/env node
/**
 * Automated Raycast Store screenshot pipeline (2000x1250 PNGs in metadata/).
 *
 * Isolates your real Raycast extension completely by building a temporary
 * `opentodo-demo` copy pointed at a local deterministic mock OpenTodo server,
 * capturing each command window via macOS CGWindowList + screencapture,
 * compositing onto a crisp 2000x1250 canvas with Pillow, and cleaning up.
 *
 * Usage:
 *   node scripts/capture-screenshots.mjs [--delay 1800] [--interactive] [--keep]
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const METADATA_DIR = path.join(REPO_ROOT, "metadata");
const DEMO_NAME = "opentodo-demo";
const DEMO_PORT = 18787;
const DEMO_URL = `http://127.0.0.1:${DEMO_PORT}`;

const args = process.argv.slice(2);
const interactive = args.includes("--interactive");
const keepDemo = args.includes("--keep");
const delayIdx = args.indexOf("--delay");
const RENDER_DELAY_MS = delayIdx !== -1 ? Number(args[delayIdx + 1]) || 1800 : 1800;

const SHOTS = [
  { file: "01-my-tasks.png", command: "my-tasks", label: "My Tasks (Today)" },
  { file: "02-notes.png", command: "notes", label: "Notes & Daily Note" },
  { file: "03-habits.png", command: "habits", label: "Habits Tracker" },
  { file: "04-switch-workspace.png", command: "switch-workspace", label: "Workspace Separation" },
  { file: "05-create-task.png", command: "create-task", label: "Create Task Form" },
  { file: "06-time-tracker.png", command: "time-tracker", label: "Time Tracking & Focus" },
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHealth(url, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`Demo server did not become ready at ${url}`);
}

function createIsolatedDemoCopy() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opentodo-demo-ext-"));
  fs.cpSync(path.join(REPO_ROOT, "src"), path.join(tmpDir, "src"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "assets"), path.join(tmpDir, "assets"), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, "tsconfig.json"), path.join(tmpDir, "tsconfig.json"));
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(tmpDir, "node_modules"));

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  pkg.name = DEMO_NAME;
  // Provide demo defaults so Raycast never prompts for credentials and never touches real `opentodo`
  pkg.preferences = (pkg.preferences || []).map((pref) => {
    if (pref.name === "serverUrl") return { ...pref, default: DEMO_URL };
    if (pref.name === "apiToken") return { ...pref, default: "ot_demo_screenshot_token" };
    if (pref.name === "defaultWorkspace") return { ...pref, default: "Personal" };
    return pref;
  });
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify(pkg, null, 2));
  return { tmpDir, author: pkg.author || "sibbl" };
}

function startRayDevelop(tmpDir) {
  return new Promise((resolve, reject) => {
    const rayBin = path.join(REPO_ROOT, "node_modules", ".bin", "ray");
    const child = spawn(rayBin, ["develop", "--non-interactive"], {
      cwd: tmpDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`ray develop timed out.\n${output}`));
    }, 45_000);

    const onData = (chunk) => {
      const text = chunk.toString();
      output += text;
      if (text.includes("built extension successfully")) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code && code !== 0) {
        reject(new Error(`ray develop exited with ${code}\n${output}`));
      }
    });
  });
}

function findRaycastWindowId() {
  const swiftCode = `
import CoreGraphics
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
  var bestId = 0
  var bestArea = 0.0
  for w in list {
    guard let owner = w[kCGWindowOwnerName as String] as? String, owner == "Raycast" else { continue }
    let layer = w[kCGWindowLayer as String] as? Int ?? -1
    if layer != 0 { continue }
    let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
    let width = bounds["Width"] as? Double ?? 0
    let height = bounds["Height"] as? Double ?? 0
    let area = width * height
    if width >= 500 && area > bestArea {
      bestArea = area
      bestId = w[kCGWindowNumber as String] as? Int ?? 0
    }
  }
  print(bestId)
}
`;
  const out = execFileSync("swift", ["-e", swiftCode], { encoding: "utf8" }).trim();
  const id = Number(out);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("Could not find an open Raycast window. Ensure Raycast is visible on screen.");
  }
  return id;
}

function frameToStoreCanvas(rawPngPath, outputPngPath) {
  const pyCode = `
import sys
from PIL import Image, ImageDraw, ImageFilter

raw_path, out_path = sys.argv[1], sys.argv[2]
W, H = 2000, 1250

# Sleek OpenTodo slate-to-deep-emerald gradient background
bg = Image.new("RGBA", (W, H))
draw = ImageDraw.Draw(bg)
c1 = (15, 23, 42)     # #0f172a OpenTodo slate
c2 = (6, 78, 59)      # #064e3b deep emerald
for y in range(H):
    t = y / (H - 1)
    r = int(c1[0] + (c2[0] - c1[0]) * t)
    g = int(c1[1] + (c2[1] - c1[1]) * t)
    b = int(c1[2] + (c2[2] - c1[2]) * t)
    draw.line([(0, y), (W, y)], fill=(r, g, b, 255))

win = Image.open(raw_path).convert("RGBA")
# Trim transparent outer margins from screencapture if present
bbox = win.getbbox()
if bbox:
    win = win.crop(bbox)

max_w, max_h = int(W * 0.84), int(H * 0.84)
scale = min(max_w / win.width, max_h / win.height, 2.0)
new_size = (max(1, int(win.width * scale)), max(1, int(win.height * scale)))
win = win.resize(new_size, Image.Resampling.LANCZOS)

x = (W - win.width) // 2
y = (H - win.height) // 2

# Soft drop shadow
shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
shadow_box = Image.new("RGBA", win.size, (0, 0, 0, 140))
shadow.paste(shadow_box, (x, y + 18), win.split()[3])
shadow = shadow.filter(ImageFilter.GaussianBlur(28))

composed = Image.alpha_composite(bg, shadow)
composed.paste(win, (x, y), win)
composed.convert("RGB").save(out_path, "PNG", optimize=True)
`;
  execFileSync("python3", ["-c", pyCode, rawPngPath, outputPngPath]);
}

async function main() {
  fs.mkdirSync(METADATA_DIR, { recursive: true });
  console.log(`1/5 Starting deterministic OpenTodo demo server at ${DEMO_URL}...`);
  const demoServer = spawn(process.execPath, [path.join(__dirname, "demo-server.mjs"), "--port", String(DEMO_PORT)], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  let tmpDir = null;
  let rayDev = null;

  const cleanup = () => {
    if (rayDev && !rayDev.killed) rayDev.kill("SIGTERM");
    if (!demoServer.killed) demoServer.kill("SIGTERM");
    if (!keepDemo) {
      if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
      const registeredDemo = path.join(os.homedir(), ".config", "raycast", "extensions", DEMO_NAME);
      if (fs.existsSync(registeredDemo)) fs.rmSync(registeredDemo, { recursive: true, force: true });
    }
  };

  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });

  try {
    await waitForHealth(DEMO_URL);
    console.log("2/5 Creating isolated opentodo-demo Raycast copy...");
    const copy = createIsolatedDemoCopy();
    tmpDir = copy.tmpDir;

    console.log("3/5 Registering opentodo-demo in Raycast...");
    rayDev = await startRayDevelop(tmpDir);
    await sleep(1000);

    if (interactive) {
      console.log("\nInteractive demo mode active!");
      console.log("Open these deep links or search 'OpenTodo' (demo) in Raycast and press Cmd+Shift+S:");
      for (const shot of SHOTS) {
        console.log(`  open "raycast://extensions/${copy.author}/${DEMO_NAME}/${shot.command}"`);
      }
      console.log("\nPress Ctrl+C when finished to clean up opentodo-demo.");
      await new Promise(() => {});
    }

    console.log("4/5 Capturing 2000x1250 Store screenshots into metadata/...");
    for (const shot of SHOTS) {
      const deepLink = `raycast://extensions/${copy.author}/${DEMO_NAME}/${shot.command}`;
      execFileSync("open", [deepLink]);
      await sleep(RENDER_DELAY_MS);

      const windowId = findRaycastWindowId();
      const rawPath = path.join(tmpDir, `raw-${shot.file}`);
      const outPath = path.join(METADATA_DIR, shot.file);
      execFileSync("screencapture", ["-x", "-o", "-l", String(windowId), rawPath]);
      frameToStoreCanvas(rawPath, outPath);
      console.log(`   ✓ ${shot.file} (${shot.label})`);
    }

    console.log("5/5 Cleaning up temporary opentodo-demo copy...");
  } finally {
    cleanup();
  }
  console.log(`\nDone! Screenshots saved to ${METADATA_DIR}`);
}

main().catch((err) => {
  console.error("Screenshot capture failed:", err.message || err);
  process.exit(1);
});
