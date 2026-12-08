// Runs on albumoftheyear.org: fetches release pages same-origin (so Cloudflare
// sees your normal browser session) and hands them to the background script.
const WORKERS = 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(2500 + Math.random() * 3500);

let panel; // the year picker, built on first use
let run = null; // state of the scrape in progress

function log(text) {
  if (panel) panel.log.textContent = text;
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
    log(`${state.title}\n${state.pages} pages saved, ${state.remaining} task(s) left this year\n` +
      Object.values(state.current).join("\n"));
    if (parsed.end || (task.maxPages && page >= task.maxPages)) return;
    await pause();
  }
}

function make(tag, style, text, parent) {
  const el = document.createElement(tag);
  el.style.cssText = style;
  if (text) el.textContent = text;
  parent?.appendChild(el);
  return el;
}

function buildPanel() {
  const root = make("div", "position:fixed;z-index:99999;bottom:12px;right:12px;width:360px;max-height:85vh;" +
    "overflow:auto;background:#111;color:#fff;font:12px monospace;padding:12px;border-radius:8px;text-align:left", "", document.body);
  const header = make("div", "display:flex;justify-content:space-between;margin-bottom:8px", "", root);
  make("b", "", "AOTY scraper", header);
  const button = (label, parent, onClick) => {
    const el = make("button", "font:inherit;padding:4px 8px;cursor:pointer;background:#333;color:#fff;border:1px solid #555;border-radius:4px", label, parent);
    el.type = "button";
    el.onclick = onClick;
    return el;
  };
  button("Hide", header, () => { root.style.display = "none"; });

  const tools = make("div", "display:flex;gap:6px;margin-bottom:8px", "", root);
  const list = make("div", "display:grid;grid-template-columns:repeat(3,1fr);gap:2px 8px;margin-bottom:8px", "", root);
  const boxes = new Map(); // year -> { input, note, info }
  const select = (wanted) => boxes.forEach((box) => { box.input.checked = wanted(box.info); });
  button("Incomplete", tools, () => select((y) => y.done < y.total || !y.ranked));
  button("2020s", tools, () => select((y) => y.year >= 2020));
  button("2010s", tools, () => select((y) => y.year >= 2010 && y.year < 2020));
  button("None", tools, () => select(() => false));

  const actions = make("div", "display:flex;gap:6px;margin-bottom:8px", "", root);
  const startButton = button("Start", actions, () => start());
  const stopButton = button("Stop", actions, () => {
    if (run) { run.stop = true; log("Stopping after the current pages..."); }
  });
  stopButton.disabled = true;
  const output = make("div", "white-space:pre-wrap", "", root);

  const refresh = async () => {
    const years = await browser.runtime.sendMessage({ op: "status" });
    for (const info of years) {
      let box = boxes.get(info.year);
      if (!box) {
        const label = make("label", "display:flex;gap:4px;align-items:center;cursor:pointer", "", list);
        const input = make("input", "margin:0", "", label);
        input.type = "checkbox";
        make("span", "", String(info.year), label);
        box = { input, note: make("span", "", "", label) };
        boxes.set(info.year, box);
      }
      box.info = info;
      const complete = info.done >= info.total && info.ranked;
      // All months scraped but no popularity ranking yet gets its own label
      box.note.textContent = complete ? "\u2713"
        : info.done >= info.total ? "no rank"
        : info.done ? `${Math.round(100 * info.done / info.total)}%` : "";
      box.note.style.color = complete ? "#6c6" : "#ca5";
    }
  };

  return {
    root,
    log: output,
    refresh,
    selected: () => [...boxes].filter(([, box]) => box.input.checked).map(([year]) => year).sort((a, b) => b - a),
    setRunning(running) {
      startButton.disabled = running;
      stopButton.disabled = !running;
    },
  };
}

async function scrapeYear(year, state) {
  const queue = await browser.runtime.sendMessage({ op: "plan", years: String(year), types: "lp,ep" });
  state.remaining = queue.length;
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
  // Wait for both workers even if one fails, so none is left running
  const results = await Promise.allSettled(Array.from({ length: WORKERS }, worker));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

// Scrapes the ticked years one after the other, newest first
async function start() {
  if (run) return;
  const years = panel.selected();
  if (!years.length) return log("Tick at least one year.");
  const state = { stop: false, pages: 0, remaining: 0, current: {}, title: "" };
  run = state;
  panel.setRunning(true);
  let finished = 0;
  try {
    for (const year of years) {
      if (state.stop) break;
      state.title = `Year ${year} (${finished + 1} of ${years.length})`;
      log(state.title);
      await scrapeYear(year, state);
      if (state.stop) break;
      // Publish after each year, so it shows in the app without waiting
      await browser.runtime.sendMessage({ op: "store", body: { sync: true } });
      finished++;
      await panel.refresh();
    }
    log(`${state.stop ? "Stopped" : "Done"}: ${finished} of ${years.length} year(s), ${state.pages} pages saved.` +
      (state.stop ? "\nPress Start to resume." : ""));
  } catch (e) {
    log(`Stopped: ${e.message}\nProgress is saved; press Start to resume.`);
  } finally {
    run = null;
    panel.setRunning(false);
    // Keep what was scraped before a stop or failure visible in the app
    await browser.runtime.sendMessage({ op: "store", body: { sync: true } }).catch(() => {});
    await panel.refresh().catch(() => {});
  }
}

// The toolbar button shows or hides the panel
async function togglePanel() {
  if (panel) {
    panel.root.style.display = panel.root.style.display === "none" ? "" : "none";
    return;
  }
  panel = buildPanel();
  try {
    await panel.refresh();
    log("Tick years, then press Start.");
  } catch (e) {
    log(`Can't load the year list: ${e.message}`);
    panel.root.addEventListener("click", () => panel.refresh().catch(() => {}), { once: true });
  }
}

browser.runtime.onMessage.addListener((msg) => {
  if (msg.op === "start") togglePanel();
});
