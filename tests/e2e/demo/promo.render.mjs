// Cuts the raw promo recording into the 15 second README demo.
//   1. DEMO=promo xvfb-run -a -s "-screen 0 1280x720x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
//   2. node tests/e2e/demo/promo.render.mjs
// Step 1 records the real plugin in real Obsidian (scripted model) to demo-out/promo-raw.mp4
// and writes demo-out/marks.json. Step 2 adds the title cards and captions with ffmpeg and
// writes demo-out/promo.mp4 and img/readme/private-ai.gif. Needs ffmpeg and Playwright's Chromium.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..");
const out = path.join(root, "demo-out");
const raw = path.join(out, "promo-raw.mp4");
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "inherit"] }).toString();

run("node", [path.join(here, "promo.cards.cjs"), out]);

// Marks are wall-clock times; the recording ends at "stop", so its start is stop minus its length.
const marks = JSON.parse(fs.readFileSync(path.join(out, "marks.json"), "utf8"));
const length = Number(run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", raw]));
const t = (name) => (marks[name] - marks.stop) / 1000 + length;
const f = (n) => n.toFixed(2);
const q1 = t("q1type") - 0.1, q1send = t("q1send"), q1done = t("q1done");
const q2 = t("q2type") - 0.1, q2done = t("q2done");

const filter = [
    "[0:v]fps=30,format=yuv420p,fade=t=out:st=1.5:d=0.2[a]",
    `[1:v]trim=${f(q1)}:${f(q1send)},setpts=PTS-STARTPTS,fps=30[q1a]`,
    `[2:v]trim=${f(q1send)}:${f(q1done - 1.15)},setpts=(PTS-STARTPTS)/1.25,fps=30[q1b]`,
    `[3:v]trim=${f(q1done - 1.15)}:${f(q1done + 0.25)},setpts=PTS-STARTPTS,fps=30[q1c]`,
    "[q1a][q1b][q1c]concat=n=3:v=1[q1]",
    "[q1][6:v]overlay=0:0:shortest=1,fade=t=in:st=0:d=0.2,format=yuv420p[s1]",
    `[4:v]trim=${f(q2)}:${f(q2done + 0.35)},setpts=PTS-STARTPTS,fps=30[q2]`,
    "[q2][7:v]overlay=0:0:shortest=1,format=yuv420p[s2]",
    "[5:v]fps=30,format=yuv420p,fade=t=in:st=0:d=0.25[d]",
    "[a][s1][s2][d]concat=n=4:v=1[v]",
].join(";");
const still = (name, seconds) => ["-loop", "1", "-framerate", "30", "-t", String(seconds), "-i", path.join(out, `${name}.png`)];
const mp4 = path.join(out, "promo.mp4");
run("ffmpeg", ["-y", "-loglevel", "error", ...still("cardA", 1.7), "-i", raw, "-i", raw, "-i", raw, "-i", raw,
    ...still("cardD", 3.3), ...still("cap1", 6), ...still("cap2", 6),
    "-filter_complex", filter, "-map", "[v]", "-c:v", "libx264", "-crf", "18", "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4]);
const gif = path.join(root, "img", "readme", "private-ai.gif");
run("ffmpeg", ["-y", "-loglevel", "error", "-i", mp4, "-vf",
    "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=200:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle", gif]);
const seconds = Number(run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp4]));
console.log(`${mp4} and ${gif}: ${seconds.toFixed(1)} s`);
if (seconds > 15) throw new Error("the demo must stay at 15 seconds or less");
