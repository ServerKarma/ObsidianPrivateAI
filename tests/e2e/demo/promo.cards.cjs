const { chromium } = require('playwright');
const base = `<style>
*{margin:0;box-sizing:border-box}
body{width:1280px;height:720px;font-family:Inter,sans-serif;color:#f2f0f7;display:flex;align-items:center;justify-content:center;text-align:center}
.card{background:radial-gradient(1200px 700px at 50% 35%,#2a2140 0%,#17151d 60%,#121116 100%);width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;padding:0 110px}
h1{font-weight:700;font-size:68px;line-height:1.12;letter-spacing:-0.025em}
h1 em{font-style:normal;color:#b79cff}
p{font-size:30px;font-weight:500;color:#b9b4c7}
.tag{margin-top:18px;font-size:26px;font-weight:600;color:#f2f0f7;border:1.5px solid #6d55b8;background:rgba(124,58,237,.22);padding:12px 26px;border-radius:999px}
.cap{position:absolute;left:78px;top:548px;width:580px;background:rgba(124,58,237,.96);border-radius:16px;padding:18px 24px;text-align:left;box-shadow:0 10px 34px rgba(0,0,0,.5)}
.cap b{display:block;font-size:31px;font-weight:700;line-height:1.2;letter-spacing:-0.01em;color:#fff}
.cap span{display:block;margin-top:6px;font-size:22px;font-weight:500;color:#e6dcff}
</style>`;
const pages = {
  cardA: `<div class="card"><h1>Some notes are too personal<br>for <em>cloud AI</em>.</h1></div>`,
  cardD: `<div class="card"><h1>The AI runs on your laptop.<br><em>Your notes never leave it.</em></h1><div class="tag">Private Local AI &nbsp;·&nbsp; free plugin for Obsidian</div></div>`,
  cap1: `<div class="cap"><b>Talk through your journal</b><span>The AI runs on this laptop. No cloud.</span></div>`,
  cap2: `<div class="cap"><b>Find anything you once wrote down</b><span>Your notes never leave your machine.</span></div>`,
};
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  for (const [n, html] of Object.entries(pages)) {
    await p.setContent(base + html);
    await p.screenshot({ path: require('path').join(process.argv[2] || '.', n + '.png'), omitBackground: n.startsWith('cap') });
  }
  await b.close();
})();
