// Runs on albumoftheyear.org: fetches release pages same-origin (so Cloudflare
// sees your normal browser session) and hands them to the background script.
const WORKERS = 2;
const DEFAULT_YEARS = String(new Date().getFullYear());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(2500 + Math.random() * 3500);

let running = false;
let box;

function log(text) {
  if (!box) {
    box = document.createElement("div");
    box.style.cssText = "position:fixed;z-index:99999;bottom:12px;right:12px;max-width:380px;" +
      "background:#111;color:#fff;font:12px monospace;padding:10px;border-radius:6px;white-space:pre-wrap";
    document.body.appendChild(box);
  }
  box.textContent = text;
}

// A content script's own fetch isn't treated like the page's requests (Firefox
// withholds the Cloudflare clearance from it), so fetch through the page itself.
async function pageFetch(url) {
  const pageWindow = window.wrappedJSObject || window;
  const res = await pageWindow.fetch(url);
  const text = await res.text();
  return {
    ok: res.ok,
    status: res.status,
    text: String(text),
    challenged: res.headers.get("cf-mitigated") === "challenge",
  };
}

// Covers are lazy-loaded, so the real address is usually in data-src
function coverUrl(el) {
  const img = el.querySelector("img");
  const url = img?.getAttribute("data-src") || img?.getAttribute("src") || "";
  return url.startsWith("https://") ? url : null;
}

// Number of user ratings, shown as "(1,234)" or "(12k)" beside the user score
function ratingCount(el) {
  const row = [...el.querySelectorAll(".ratingRow")].find((r) => /user/i.test(r.textContent));
  const match = row?.textContent.match(/\(\s*([\d.,]+)\s*(k?)\s*\)/i);
  if (!match) return null;
  return Math.round(Number(match[1].replace(/,/g, "")) * (match[2] ? 1000 : 1));
}

function parsePage(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const albums = [...doc.querySelectorAll("div.albumBlock")].map((el) => ({
    artist: el.querySelector("div.artistTitle")?.textContent ?? "",
    album_name: el.querySelector("div.albumTitle")?.textContent ?? "",
    image_url: coverUrl(el),
    ratings: ratingCount(el),
  })).filter((a) => a.artist && a.album_name);
  return { albums, end: !!doc.querySelector("div.large-font"), title: doc.title };
}

async function scrapeMonth(task, state) {
  const popular = task.month === "popularity";
  let previousPage = "";
  const num = String(["january","february","march","april","may","june","july","august",
    "september","october","november","december"].indexOf(task.month) + 1).padStart(2, "0");
  for (let page = task.startPage; !state.stop; page++) {
    const path = popular ? "" : `${task.month}-${num}/`;
    const url = `${location.origin}/${task.year}/releases/${path}${page}/?type=${task.type}`;
    let res, html, parsed;
    // Cloudflare sometimes throttles a burst: back off and retry before giving up.
    for (let attempt = 0; ; attempt++) {
      try {
        res = await pageFetch(url);
        html = res.text;
      } catch (e) {
        throw new Error(`Fetching ${url} from AOTY failed (${e.message}).`);
      }
      parsed = parsePage(html);
      const challenged = parsed.title === "Just a moment..." || res.challenged;
      if (res.ok && !challenged) break;
      if (attempt === 3) {
        throw new Error(`Blocked by Cloudflare (HTTP ${res.status}, title "${parsed.title}") on ${url}. Open the site in this tab, wait a minute, reload and click again; it resumes.`);
      }
      const wait = 30 * (attempt + 1);
      log(`Throttled (HTTP ${res.status}); waiting ${wait}s before retrying ${url}`);
      await sleep(wait * 1000);
    }
    if (!parsed.end && parsed.albums.length === 0) {
      throw new Error(`Unexpected empty page at ${url}; stopping so nothing wrong is recorded.`);
    }
    if (popular) {
      // If the site ignored the page number, don't store page 1 several times
      const names = parsed.albums.map((a) => a.artist + a.album_name).join("|");
      if (names && names === previousPage) {
        throw new Error(`${url} returned the same albums as the page before.`);
      }
      previousPage = names;
    }
    await browser.runtime.sendMessage({
      op: "store",
      body: { type: task.type, year: task.year, month: task.month, page, albums: parsed.albums, end: parsed.end },
    });
    state.pages++;
    state.current[task.type + task.month + task.year] = `${task.type} ${task.month} ${task.year} p${page}`;
    log(`Scraping... ${state.pages} pages saved, ${state.remaining} month(s) left\n` +
      Object.values(state.current).join("\n"));
    if (parsed.end || (task.maxPages && page >= task.maxPages)) return;
    await pause();
  }
}

async function start() {
  if (running) return;
  running = true;
  const state = { stop: false, pages: 0, remaining: 0, current: {} };
  try {
    const years = prompt("Years to scrape (comma separated)", DEFAULT_YEARS);
    if (!years) return;
    const plan = await browser.runtime.sendMessage({ op: "plan", years, types: "lp,ep" });
    state.remaining = plan.length;
    log(`${plan.length} month(s) to scrape.`);
    const queue = [...plan];
    const worker = async () => {
      while (queue.length && !state.stop) {
        const task = queue.shift();
        try {
          await scrapeMonth(task, state);
        } catch (e) {
          state.stop = true;
          throw e;
        }
        state.remaining--;
        delete state.current[task.type + task.month + task.year];
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, worker));
    await browser.runtime.sendMessage({ op: "store", body: { sync: true } });
    log(`Done: ${state.pages} pages saved and DBs synced to public/data.`);
  } catch (e) {
    log(`Stopped: ${e.message}\nProgress is saved; click again to resume.`);
  } finally {
    running = false;
  }
}

browser.runtime.onMessage.addListener((msg) => {
  if (msg.op === "start") start();
});
