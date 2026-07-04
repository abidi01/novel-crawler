const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("novelApp", {
  chooseOutput: () => ipcRenderer.invoke("choose-output"),
  getPreferences: () => ipcRenderer.invoke("get-preferences"),
  saveOutputDir: (outputDir) => ipcRenderer.invoke("save-output-dir", outputDir),
  savePreferences: (updates) => ipcRenderer.invoke("save-preferences", updates),
  startCrawl: (payload) => ipcRenderer.invoke("start-crawl", payload),
  pauseCrawl: () => ipcRenderer.invoke("pause-crawl"),
  resumeCrawl: () => ipcRenderer.invoke("resume-crawl"),
  cancelCrawl: () => ipcRenderer.invoke("cancel-crawl"),
  openAuthBrowser: (url) => ipcRenderer.invoke("open-auth-browser", url),
  searchNovel: (payload) => ipcRenderer.invoke("search-novel", payload),
  openPreview: (url) => ipcRenderer.invoke("open-preview", url),
  onCrawlEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("crawl-event", listener);
    return () => ipcRenderer.removeListener("crawl-event", listener);
  },
  onSearchEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("search-event", listener);
    return () => ipcRenderer.removeListener("search-event", listener);
  }
});
