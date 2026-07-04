const fs = require("fs/promises");
const path = require("path");

function preferencesPath(appDataDir) {
  return path.join(appDataDir, "preferences.json");
}

function normalizeScraperApiKey(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return "";
  return trimmed === "e958f7b69cf01e0fe9283d7ed1acd51c" ? "" : trimmed;
}

async function pathExists(value) {
  if (!value) return false;
  try {
    const stat = await fs.stat(value);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function loadPreferences(appDataDir) {
  try {
    const data = JSON.parse(await fs.readFile(preferencesPath(appDataDir), "utf8"));
    return {
      lastOutputDir: (await pathExists(data.lastOutputDir)) ? data.lastOutputDir : "",
      scraperApiKey: normalizeScraperApiKey(data.scraperApiKey),
      useScraperApi: !!data.useScraperApi,
      scraperRender: !!data.scraperRender
    };
  } catch {
    return {
      lastOutputDir: "",
      scraperApiKey: "",
      useScraperApi: false,
      scraperRender: false
    };
  }
}

async function savePreferences(appDataDir, updates) {
  await fs.mkdir(appDataDir, { recursive: true });
  const current = await loadPreferences(appDataDir);
  const preferences = { ...current, ...updates };
  await fs.writeFile(preferencesPath(appDataDir), JSON.stringify(preferences, null, 2), "utf8");
  return preferences;
}

async function saveLastOutputDir(appDataDir, lastOutputDir) {
  return savePreferences(appDataDir, { lastOutputDir });
}

module.exports = {
  loadPreferences,
  preferencesPath,
  saveLastOutputDir,
  savePreferences
};
