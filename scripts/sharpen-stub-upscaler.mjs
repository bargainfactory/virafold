// A stand-in for realesrgan-ncnn-vulkan, for testing the Sharpen helper's flow
// on a machine with no graphics card: it takes the same arguments and copies
// every frame from the -i folder to the -o folder unchanged (the helper's own
// encode step then fits them to Full HD). Point the helper at it with
//   VIRAFOLD_SHARPEN_UPSCALER=<path to this file>
// STUB_FAIL_ONCE=<marker file>: fail the first run in which the marker is
// absent and the folder holds frame 000000 of a later chunk (see the test).
import fs from "node:fs";
import path from "node:path";

const a = process.argv.slice(2);
const arg = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : "");
const inDir = arg("-i");
const outDir = arg("-o");
if (!inDir || !outDir || arg("-n") !== "realesr-animevideov3" || arg("-s") !== "2" || arg("-f") !== "jpg") {
  console.error(`stub upscaler: unexpected arguments: ${a.join(" ")}`);
  process.exit(2);
}
const marker = process.env.STUB_FAIL_ONCE;
if (marker && !fs.existsSync(marker) && /chunk-00002/.test(inDir)) {
  fs.writeFileSync(marker, "failed once");
  console.error("stub upscaler: vkAllocateMemory failed (pretend the graphics card ran out of memory)");
  process.exit(1);
}
for (const f of fs.readdirSync(inDir)) fs.copyFileSync(path.join(inDir, f), path.join(outDir, f));
