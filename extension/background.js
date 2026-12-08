// Talks to the local Next.js app (no CORS issue thanks to the host permission)
// on behalf of the content script, which does the actual fetching on AOTY.
const APIS = ["http://127.0.0.1:3000/api/scrape", "http://localhost:3000/api/scrape"];

browser.browserAction.onClicked.addListener((tab) => {
  browser.tabs.sendMessage(tab.id, { op: "start" }).catch(() => {
    // Not on albumoftheyear.org (or the tab wasn't reloaded after install).
    browser.tabs.create({ url: "https://www.albumoftheyear.org/" });
  });
});

browser.runtime.onMessage.addListener(async (msg) => {
  let res, lastError;
  for (const API of APIS) {
    try {
      const query = msg.op === "status" ? "status=1"
        : msg.op === "plan" ? `years=${msg.years}&types=${msg.types}` : null;
      res = query
        ? await fetch(`${API}?${query}`)
        : await fetch(API, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(msg.body),
          });
      break;
    } catch (e) {
      lastError = e;
    }
  }
  if (!res) {
    throw new Error(`Can't reach the app on 127.0.0.1:3000 or localhost:3000 (${lastError.message}). ` +
      `Is "npm run dev" running, and does http://127.0.0.1:3000/api/scrape load in Firefox?`);
  }
  if (!res.ok) throw new Error(`API ${res.status} `);
  return res.json();
});
