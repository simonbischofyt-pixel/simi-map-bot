// Simi Map-Bot
// Prüft Epics öffentliche Island-API und schickt automatisch Nachrichten in Discord:
//  - neue Map von dir veröffentlicht  -> #map-codes (+ kurzer Hinweis in #map-updates)
//  - Titel oder Tags einer Map geändert -> #map-updates
// Läuft per GitHub Actions alle 15 Minuten, kostenlos, ohne eigenen Server.

import { readFile, writeFile } from "node:fs/promises";

const API = "https://api.fortnite.com/ecosystem/v1";
const CREATOR = (process.env.CREATOR_CODE || "simiat").toLowerCase();
const WEBHOOK_CODES = process.env.WEBHOOK_MAP_CODES;
const WEBHOOK_UPDATES = process.env.WEBHOOK_MAP_UPDATES;
const STATE_FILE = new URL("./state.json", import.meta.url);
const MAX_PAGES = 30; // max. 30.000 neueste Maps pro Durchlauf durchsuchen
const PAGE_SIZE = 1000; // Maximum der API

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(path) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(API + path, { headers: { accept: "application/json" } });
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    console.warn(`API ${res.status} bei ${path}, Versuch ${attempt}`);
    await sleep(2000 * attempt);
  }
  throw new Error(`API nicht erreichbar: ${path}`);
}

async function loadState() {
  try {
    return JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    return { newestSeenCode: null, islands: {} };
  }
}

async function postDiscord(webhook, payload) {
  if (!webhook) {
    console.log("(kein Webhook gesetzt) würde senden:", JSON.stringify(payload));
    return;
  }
  const res = await fetch(webhook + "?wait=true", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "Simi Map-Bot", allowed_mentions: { parse: [] }, ...payload }),
  });
  if (!res.ok) throw new Error(`Discord-Webhook Fehler ${res.status}: ${await res.text()}`);
  await sleep(1000); // Discord-Rate-Limit schonen
}

const islandUrl = (code) => `https://www.fortnite.com/@${CREATOR}/${code}`;
const tagLine = (tags = []) => (tags.length ? tags.map((t) => `\`${t}\``).join(" ") : "–");

function newMapEmbed(island) {
  return {
    embeds: [
      {
        title: `🆕 Neue Map: ${island.title}`,
        url: islandUrl(island.code),
        color: 0x1abc9c,
        description: `**Map-Code:** \`${island.code}\`\n\nIn Fortnite unter **Inselcode eingeben** einfügen oder auf den Titel klicken.`,
        fields: [{ name: "Tags", value: tagLine(island.tags) }],
        footer: { text: `Creator: ${CREATOR} · Erstellt in ${island.createdIn || "?"}` },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

function updateEmbed(island, before) {
  const changes = [];
  if (before.title !== island.title) changes.push(`**Name:** ~~${before.title}~~ → ${island.title}`);
  if (JSON.stringify(before.tags || []) !== JSON.stringify(island.tags || []))
    changes.push(`**Tags:** ${tagLine(island.tags)}`);
  return {
    embeds: [
      {
        title: `🔄 Map-Update: ${island.title}`,
        url: islandUrl(island.code),
        color: 0x3498db,
        description: `${changes.join("\n")}\n\n**Map-Code:** \`${island.code}\``,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

async function main() {
  const state = await loadState();
  const firstRun = state.newestSeenCode === null;

  // 1) Neueste Maps durchsuchen, bis wir die zuletzt gesehene erreichen
  let url = `/islands?size=${PAGE_SIZE}`;
  let newestThisRun = null;
  const newMine = [];
  outer: for (let page = 0; page < MAX_PAGES && url; page++) {
    const data = await getJson(url.replace(/^\/ecosystem\/v1/, ""));
    if (!data) break;
    for (const island of data.data) {
      if (!newestThisRun) newestThisRun = island.code;
      if (island.code === state.newestSeenCode) break outer;
      if ((island.creatorCode || "").toLowerCase() === CREATOR && !state.islands[island.code]) {
        newMine.push(island);
      }
    }
    url = data.links?.next;
  }
  if (newestThisRun) state.newestSeenCode = newestThisRun;

  // 2) Neue Maps melden (beim allerersten Lauf nur merken, nicht spammen)
  for (const island of newMine.reverse()) {
    state.islands[island.code] = { title: island.title, tags: island.tags || [] };
    if (firstRun) continue;
    console.log("Neue Map:", island.code, island.title);
    await postDiscord(WEBHOOK_CODES, newMapEmbed(island));
    await postDiscord(WEBHOOK_UPDATES, {
      content: `🆕 **${island.title}** ist jetzt live! Code: \`${island.code}\``,
    });
  }

  // 3) Bekannte Maps auf Änderungen prüfen (Titel, Tags)
  for (const [code, before] of Object.entries(state.islands)) {
    if (newMine.some((i) => i.code === code)) continue;
    const island = await getJson(`/islands/${code}`);
    if (!island) {
      console.log("Map nicht mehr öffentlich:", code);
      continue;
    }
    const changed =
      before.title !== island.title ||
      JSON.stringify(before.tags || []) !== JSON.stringify(island.tags || []);
    if (changed) {
      console.log("Update:", code, island.title);
      if (!firstRun && before.title !== undefined) await postDiscord(WEBHOOK_UPDATES, updateEmbed(island, before));
      state.islands[code] = { title: island.title, tags: island.tags || [] };
    }
  }

  // Einmal am Tag ändert sich der Stand -> Commit hält den Zeitplan auf GitHub aktiv
  state.lastCheckDay = new Date().toISOString().slice(0, 10);
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
  console.log(`Fertig. Bekannte Maps: ${Object.keys(state.islands).length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
