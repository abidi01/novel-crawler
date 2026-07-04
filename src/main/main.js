const path = require("path");
const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { NovelCrawler } = require("../core/crawler");
const { loadPreferences, saveLastOutputDir, savePreferences } = require("../core/preferences");
const { searchNovel } = require("../core/search");

let mainWindow;
let activeJob = null;

function isCancelledError(error) {
  return /任务已取消/.test(error && error.message || "");
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#f6f5f1",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.handle("choose-output", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  await saveLastOutputDir(app.getPath("userData"), result.filePaths[0]);
  return result.filePaths[0];
});

ipcMain.handle("get-preferences", async () => {
  return loadPreferences(app.getPath("userData"));
});

ipcMain.handle("save-output-dir", async (_event, outputDir) => {
  return saveLastOutputDir(app.getPath("userData"), outputDir);
});

ipcMain.handle("save-preferences", async (_event, updates) => {
  return savePreferences(app.getPath("userData"), updates);
});

ipcMain.handle("start-crawl", async (_event, payload) => {
  if (activeJob) throw new Error("已有任务正在运行，请先暂停或取消。");

  const crawler = new NovelCrawler({
    appDataDir: app.getPath("userData"),
    downloadsDir: payload.outputDir || app.getPath("downloads"),
    testMode: payload.testMode,
    onEvent: (event) => mainWindow.webContents.send("crawl-event", event)
  });

  activeJob = crawler;
  try {
    const result = await crawler.start(payload);
    if (result && result.outputPath) {
      await saveLastOutputDir(app.getPath("userData"), path.dirname(result.outputPath));
    }
    return result;
  } catch (error) {
    if (isCancelledError(error)) {
      return { cancelled: true };
    }
    throw error;
  } finally {
    activeJob = null;
  }
});

ipcMain.handle("pause-crawl", async () => {
  if (activeJob) activeJob.pause();
  return true;
});

ipcMain.handle("resume-crawl", async () => {
  if (activeJob) activeJob.resume();
  return true;
});

ipcMain.handle("cancel-crawl", async () => {
  if (activeJob) activeJob.cancel();
  return true;
});

ipcMain.handle("open-auth-browser", async (_event, url) => {
  const crawler = new NovelCrawler({
    appDataDir: app.getPath("userData"),
    downloadsDir: app.getPath("downloads"),
    onEvent: (event) => mainWindow.webContents.send("crawl-event", event)
  });
  await crawler.openAuthBrowser(url);
  return true;
});

ipcMain.handle("search-novel", async (_event, payload = {}) => {
  return searchNovel({
    query: payload.query,
    candidateLimit: payload.candidateLimit,
    testMode: payload.testMode,
    appDataDir: app.getPath("userData"),
    onEvent: (event) => mainWindow.webContents.send("search-event", event)
  });
});

ipcMain.handle("open-preview", async (_event, url) => {
  const targetUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    throw new Error("无效预览链接。");
  }
  await shell.openExternal(targetUrl);
  return true;
});
