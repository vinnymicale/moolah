// Chase Offers: add every offer on every credit card, then export them for Moolah.
// Build the bookmarklet URL with: npm run bookmarklet
(() => {
  "use strict";

  const SKIP_ACCOUNTS = /CHECKING|SAVINGS/i;
  const TRIGGER = '[data-testid="account-selector-trigger"]';
  const OPTION = 'li[role="option"][data-testid^="account-option-"]';
  const HUB_HASH = "#/dashboard/merchantOffers/offer-hub";
  const MAX_ATTEMPTS = 4;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = () => sleep(700 + 800 * Math.random());
  const onHub = () => /merchantOffers\/offer-hub/.test(location.hash);
  const tiles = () => [...document.querySelectorAll('[data-testid="commerce-tile"]')];
  const isAdded = (tile) => /Added/i.test(tile.getAttribute("aria-label") || "");
  const tileLines = (tile) =>
    (tile.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
  const merchantOf = (tile) => tileLines(tile)[0] || "";
  const squash = (el) => el.textContent.replace(/\s+/g, " ").trim();

  async function waitFor(check, timeout = 10000, every = 150) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try {
        if (check()) return true;
      } catch {}
      await sleep(every);
    }
    return false;
  }

  const hubReady = (timeout) => waitFor(() => onHub() && tiles().length > 0, timeout);

  async function returnToHub() {
    for (let i = 0; i < 2; i++) {
      if (onHub() && (await hubReady(2000))) return true;
      history.back();
      if (await hubReady(8000)) return true;
    }
    const base = location.hash.split("merchantOffers")[0];
    location.hash = base ? base + "merchantOffers/offer-hub" : HUB_HASH;
    return hubReady(15000);
  }

  // Tiles render lazily. Chase's loader sometimes pauses longer than one sleep,
  // so only stop after two passes in a row that add nothing.
  async function loadAllTiles() {
    let last = -1;
    let quiet = 0;
    for (let i = 0; i < 60 && quiet < 2; i++) {
      const before = tiles().length;
      if (before === last) quiet++;
      else quiet = 0;
      last = before;
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(600);
    }
    window.scrollTo(0, 0);
  }

  function addDays(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function parseExpiry(text) {
    const left = text.match(/(\d+)\s*days?\s*left/i);
    if (left) return addDays(Number(left[1]));
    if (/last day|expires today/i.test(text)) return addDays(0);
    if (/1 day left|expires tomorrow/i.test(text)) return addDays(1);
    const md = text.match(/(?:exp\w*\.?\s*)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i);
    if (md) {
      const now = new Date();
      let year = md[3] ? Number(md[3].length === 2 ? "20" + md[3] : md[3]) : now.getFullYear();
      const month = Number(md[1]);
      if (!md[3] && month < now.getMonth() + 1) year++;
      return `${year}-${String(month).padStart(2, "0")}-${String(md[2]).padStart(2, "0")}`;
    }
    return null;
  }

  function readOffer(tile, card) {
    const lines = tileLines(tile);
    const label = tile.getAttribute("aria-label") || "";
    const all = [...lines, label].join(" | ");
    const value =
      lines.find((l) => /%|\$\d|cash back|back$/i.test(l) && l !== lines[0]) ||
      (label.match(/(\d+% cash back|\$\d+[^,]* back)/i) || [])[1] ||
      "";
    return { merchant: lines[0] || "", value, card, expires: parseExpiry(all) };
  }

  function collect(card, offers) {
    for (const tile of tiles()) {
      const offer = readOffer(tile, card);
      if (offer.merchant) offers.set(`${card}::${offer.merchant}`, offer);
    }
  }

  // Two tiles can share a first text line, so budget attempts per merchant+value.
  const offerKey = (tile, card) => {
    const offer = readOffer(tile, card);
    return `${offer.merchant}::${offer.value}`;
  };

  async function addPass(log, card, offers, attempts) {
    if (!(await hubReady())) return { added: 0, stalled: true };
    await loadAllTiles();
    let added = 0;
    for (;;) {
      collect(card, offers);
      const pickable = (t) => !isAdded(t) && (attempts.get(offerKey(t, card)) || 0) < MAX_ATTEMPTS;
      let tile = tiles().find(pickable);
      if (!tile) {
        await loadAllTiles();
        tile = tiles().find(pickable);
        if (!tile) return { added, stalled: false };
      }
      const key = offerKey(tile, card);
      const name = merchantOf(tile);
      attempts.set(key, (attempts.get(key) || 0) + 1);
      log(`${card}: adding ${name} (${tiles().filter((t) => !isAdded(t)).length} left)`);
      tile.scrollIntoView({ block: "center" });
      await sleep(150);
      tile.click();
      const left = await waitFor(() => /offer-activated|offer-details/.test(location.hash) || !onHub());
      if (left) {
        await jitter();
        if (!(await returnToHub())) {
          log(`${card}: offers page did not come back after ${name}`);
          return { added, stalled: true };
        }
        await loadAllTiles();
        // A details-page visit isn't an add; only count it if the tile now says Added.
        const again = tiles().find((t) => offerKey(t, card) === key);
        if (again && isAdded(again)) added++;
      }
      await jitter();
    }
  }

  async function addAllOffers(log, card, offers) {
    const attempts = new Map();
    let added = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const pass = await addPass(log, card, offers, attempts);
      added += pass.added;
      if (!pass.stalled) break;
      if (attempt < 2) {
        log(`${card}: retrying after a stall`);
        const base = location.hash.split("merchantOffers")[0];
        location.hash = base ? base + "merchantOffers/offer-hub" : HUB_HASH;
        if (!(await hubReady(15000))) break;
      }
    }
    collect(card, offers);
    return { added, left: tiles().filter((t) => !isAdded(t)).length };
  }

  const optionsVisible = () => {
    const el = document.querySelector(OPTION);
    return !!el && el.getClientRects().length > 0;
  };

  async function openOptions() {
    if (!optionsVisible()) {
      const trigger = document.querySelector(TRIGGER);
      if (!trigger) return [];
      trigger.click();
      await waitFor(optionsVisible, 4000);
    }
    return [...document.querySelectorAll(OPTION)];
  }

  async function closeOptions() {
    document.querySelector('[data-testid="account-selector-sheet"] button[aria-label*="close" i]')?.click();
    await waitFor(() => !optionsVisible(), 3000);
  }

  const currentCard = () => document.querySelector(TRIGGER)?.innerText.replace(/\s+/g, " ") || "";

  async function selectCard(name) {
    const last4 = (name.match(/\d{4}/) || [])[0];
    if (last4 && currentCard().includes(last4)) return true;
    const option = (await openOptions()).find((o) => squash(o) === name);
    if (!option) {
      await closeOptions();
      return false;
    }
    const before = tiles().map(merchantOf).join("|");
    option.click();
    await waitFor(() => !last4 || currentCard().includes(last4), 8000);
    await waitFor(() => tiles().length > 0 && tiles().map(merchantOf).join("|") !== before, 8000);
    return hubReady();
  }

  const exportPayload = (offers) =>
    JSON.stringify({ source: "chase-offers", exportedAt: new Date().toISOString(), offers: [...offers.values()] });

  let running = false;
  let lastExport = null;

  async function run(log, showCopy) {
    if (running) return;
    if (!onHub()) return log("Open Chase Offers first");
    running = true;
    const summary = [];
    const offers = new Map();
    try {
      const cards = (await openOptions()).map(squash).filter((n) => !SKIP_ACCOUNTS.test(n));
      await closeOptions();
      for (const name of cards) {
        if (!(await selectCard(name))) {
          summary.push(`${name}: couldn't select`);
          continue;
        }
        const short = name.replace(/\s*\(.*/, "");
        const { added, left } = await addAllOffers(log, short, offers);
        summary.push(`${short}: +${added}${left > 0 ? ` (${left} stuck)` : ""}`);
      }
      lastExport = exportPayload(offers);
      log(`Done - ${summary.join(" · ")} · ${offers.size} offers`);
      showCopy();
      console.log("[ChaseOffers]\n" + summary.join("\n"));
    } catch (err) {
      console.error("[ChaseOffers]", err);
      log("Error - see console");
    } finally {
      running = false;
    }
  }

  async function copyExport(button) {
    if (!lastExport) return;
    try {
      await navigator.clipboard.writeText(lastExport);
      button.textContent = "Copied - paste into Moolah";
    } catch {
      console.log(lastExport);
      button.textContent = "Clipboard blocked - JSON is in the console";
    }
  }

  const existing = document.getElementById("cof-btn");
  if (existing) return existing.click();
  if (!document.body) return;

  const style = {
    position: "fixed",
    right: "20px",
    zIndex: 2147483647,
    padding: "10px 16px",
    borderRadius: "8px",
    border: "none",
    color: "#fff",
    font: "600 14px system-ui",
    boxShadow: "0 2px 8px rgba(0,0,0,.3)",
    cursor: "pointer",
    maxWidth: "360px",
  };
  const button = document.createElement("button");
  button.id = "cof-btn";
  button.textContent = "Add all offers";
  Object.assign(button.style, style, { bottom: "20px", background: "#117aca" });

  const copy = document.createElement("button");
  copy.id = "cof-copy";
  copy.textContent = "Copy for Moolah";
  Object.assign(copy.style, style, { bottom: "70px", background: "#222", display: "none" });
  copy.onclick = () => copyExport(copy);

  const log = (msg) => {
    button.textContent = msg;
    console.log("[ChaseOffers]", msg);
  };
  const showCopy = () => (copy.style.display = "block");
  button.onclick = () => run(log, showCopy);
  document.body.append(button, copy);
  run(log, showCopy);
})();
