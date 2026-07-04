const urlInput = document.querySelector("#urlInput");
const urlList = document.querySelector("#urlList");
const addUrlButton = document.querySelector("#addUrlButton");
const outputInput = document.querySelector("#outputInput");
const chooseOutputButton = document.querySelector("#chooseOutputButton");
const authButton = document.querySelector("#authButton");
const crawlForm = document.querySelector("#crawlForm");
const retryFailedInput = document.querySelector("#retryFailedInput");
const testModeInput = document.querySelector("#testModeInput");
const delayInput = document.querySelector("#delayInput");
const concurrencyInput = document.querySelector("#concurrencyInput");
const useScraperApiInput = document.querySelector("#useScraperApiInput");
const scraperApiKeyInput = document.querySelector("#scraperApiKeyInput");
const scraperRenderInput = document.querySelector("#scraperRenderInput");
const formatSelect = document.querySelector("#formatSelect");
const statusText = document.querySelector("#statusText");
const bookTitle = document.querySelector("#bookTitle");
const parserName = document.querySelector("#parserName");
const chapterCount = document.querySelector("#chapterCount");
const progressFill = document.querySelector("#progressFill");
const currentChapter = document.querySelector("#currentChapter");
const logList = document.querySelector("#logList");
const startButton = document.querySelector("#startButton");
const pauseButton = document.querySelector("#pauseButton");
const resumeButton = document.querySelector("#resumeButton");
const cancelButton = document.querySelector("#cancelButton");
const searchForm = document.querySelector("#searchForm");
const searchQueryInput = document.querySelector("#searchQueryInput");
const candidateLimitInput = document.querySelector("#candidateLimitInput");
const searchButton = document.querySelector("#searchButton");
const searchStatus = document.querySelector("#searchStatus");
const searchResults = document.querySelector("#searchResults");

let totalChapters = 0;
let activeQueueItem = null;
let queueCancelled = false;
let searchCompletedFromEvent = false;

function urlRows() {
  return [...urlList.querySelectorAll("[data-url-row]")];
}

function rowInput(row) {
  return row.querySelector("input[type='url']");
}

function rowStatus(row) {
  return row.querySelector(".url-status");
}

function setUrlRowStatus(row, status, message = "") {
  const labels = {
    idle: "等待",
    pending: "等待",
    running: "抓取中",
    success: "完成",
    error: "失败"
  };
  row.classList.remove("is-idle", "is-running", "is-success", "is-error");
  row.classList.add(status === "pending" ? "is-idle" : `is-${status}`);
  row.dataset.status = status;
  rowStatus(row).textContent = message || labels[status] || labels.idle;
}

function setUrlControlsDisabled(disabled) {
  urlRows().forEach((row) => {
    rowInput(row).disabled = disabled;
    const action = row.querySelector(".url-action");
    if (action) action.disabled = disabled;
  });
}

function setRunning(running) {
  startButton.disabled = running;
  pauseButton.disabled = !running;
  resumeButton.disabled = !running;
  cancelButton.disabled = !running;
  authButton.disabled = running;
  chooseOutputButton.disabled = running;
  retryFailedInput.disabled = running;
  testModeInput.disabled = running;
  useScraperApiInput.disabled = running;
  scraperApiKeyInput.disabled = running;
  scraperRenderInput.disabled = running;
  delayInput.disabled = running;
  concurrencyInput.disabled = running;
  formatSelect.disabled = running;
  setUrlControlsDisabled(running);
}

function addLog(message, kind = "info") {
  const item = document.createElement("div");
  item.className = `log-item ${kind}`;
  item.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  logList.append(item);
  logList.scrollTop = logList.scrollHeight;
}

function resetBookPanel() {
  totalChapters = 0;
  progressFill.style.width = "0";
  bookTitle.textContent = "未识别";
  parserName.textContent = "等待开始";
  chapterCount.textContent = "0 / 0";
  currentChapter.textContent = "准备开始";
}

function updateProgress(done, failed, total) {
  totalChapters = total || totalChapters;
  const value = totalChapters ? Math.round(((done + failed) / totalChapters) * 100) : 0;
  progressFill.style.width = `${value}%`;
  chapterCount.textContent = `${done} / ${totalChapters}`;
}

function numberValue(input, fallback) {
  const value = Number(input.value);
  return Number.isFinite(value) ? value : fallback;
}

function normalizeCandidateLimit(value) {
  if (value === undefined || value === null || String(value).trim() === "") return 10;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(50, Math.max(1, Math.floor(parsed)));
}

function providerLabel(provider) {
  const labels = {
    duckduckgo: "DuckDuckGo",
    bing: "Bing",
    "edge-search": "Edge 搜索"
  };
  if (provider) {
    const parts = String(provider).split("+").map((part) => labels[part] || part).filter(Boolean);
    if (parts.length) return parts.join(" + ");
  }
  return "搜索";
}

function searchStatusLabel(status) {
  if (status === "ok") return "已校验";
  if (status === "boundary") return "边界校验";
  if (status === "partial") return "待预览";
  if (status === "limited") return "受限";
  if (status === "failed") return "失败";
  return "未知";
}

function setSearchRunning(running) {
  searchButton.disabled = running;
  searchQueryInput.disabled = running;
  candidateLimitInput.disabled = running;
  searchButton.textContent = running ? "搜索中" : "搜索";
}

function createTextElement(tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function createSearchMeta(label, value, className = "") {
  const item = document.createElement("span");
  if (className) item.className = className;
  item.textContent = `${label}${value}`;
  return item;
}

function renderSearchResults(results) {
  searchResults.innerHTML = "";
  if (!results.length) {
    searchResults.append(createTextElement("div", "search-status", "没有找到可校验的候选。"));
    return;
  }

  results.forEach((result, index) => {
    const row = document.createElement("article");
    row.className = `search-result ${result.status || "failed"}`;

    const rank = createTextElement("span", "search-rank", String(index + 1));

    const main = document.createElement("div");
    const titleLine = document.createElement("div");
    titleLine.className = "search-title-line";
    const title = createTextElement(
      "span",
      "search-title",
      result.title || result.sourceTitle || result.site || "未识别书名"
    );
    const badge = createTextElement("span", `search-badge ${result.status || "failed"}`, searchStatusLabel(result.status));
    titleLine.append(title, badge);

    const site = createTextElement("div", "search-site", result.site || result.url || "未知网站");

    const meta = document.createElement("div");
    meta.className = "search-meta";
    meta.append(
      createSearchMeta("章节：", `有效 ${result.validChapterCount || 0} / 目录 ${result.listedChapterCount || 0}`, "chapter-score"),
      createSearchMeta("解析器：", result.parserId || "未识别"),
      createSearchMeta("作者：", result.author || "未知")
    );

    main.append(titleLine, site, meta);
    if (result.note) {
      main.append(createTextElement("div", "search-note", result.note));
    } else if (result.sourceSnippet) {
      main.append(createTextElement("div", "search-snippet", result.sourceSnippet));
    }

    const previewButton = document.createElement("button");
    previewButton.type = "button";
    previewButton.className = "secondary preview-button";
    previewButton.textContent = "打开预览";
    previewButton.disabled = !result.url;
    previewButton.addEventListener("click", async () => {
      previewButton.disabled = true;
      try {
        await window.novelApp.openPreview(result.url);
      } catch (error) {
        searchStatus.textContent = error.message || String(error);
      } finally {
        previewButton.disabled = false;
      }
    });

    row.append(rank, main, previewButton);
    searchResults.append(row);
  });
}

function applySearchResponse(response, { log = true } = {}) {
  const results = response && Array.isArray(response.results) ? response.results : [];
  renderSearchResults(results);
  if (response && response.partial) {
    searchStatus.textContent = results.length
      ? `已校验 ${response.completed || results.length}/${response.total || "?"}，当前显示 ${results.length} 个结果。`
      : `已校验 ${response.completed || 0}/${response.total || "?"}，暂时没有可展示结果。`;
    return;
  }

  searchStatus.textContent = results.length
    ? `搜索完成：${results.length} 个结果（${providerLabel(response.provider)}）。`
    : `未找到可校验结果（${providerLabel(response && response.provider)}）。`;
  if (log) addLog(searchStatus.textContent, results.length ? "info" : "error");
}

function createUrlRow() {
  const row = document.createElement("div");
  row.className = "url-row is-idle";
  row.dataset.urlRow = "";

  const input = document.createElement("input");
  input.type = "url";
  input.placeholder = "https://www.whtouch.com/63719.html";

  const removeButton = document.createElement("button");
  removeButton.type = "button";
  removeButton.className = "icon-button url-action";
  removeButton.title = "移除这个网址";
  removeButton.setAttribute("aria-label", "移除这个网址");
  removeButton.textContent = "-";
  removeButton.addEventListener("click", () => row.remove());

  const status = document.createElement("span");
  status.className = "url-status";
  status.textContent = "等待";

  row.append(input, removeButton, status);
  urlList.append(row);
  input.focus();
}

function queueItems() {
  return urlRows()
    .map((row, index) => ({
      row,
      index,
      url: rowInput(row).value.trim()
    }))
    .filter((item) => item.url);
}

function firstEnteredUrl() {
  const item = queueItems()[0];
  return item ? item.url : "";
}

function resetQueueStatuses(items) {
  const activeRows = new Set(items.map((item) => item.row));
  urlRows().forEach((row) => {
    setUrlRowStatus(row, activeRows.has(row) ? "pending" : "idle");
    row.removeAttribute("title");
  });
}

async function loadSavedPreferences() {
  try {
    const preferences = await window.novelApp.getPreferences();
    if (preferences) {
      if (preferences.lastOutputDir) outputInput.value = preferences.lastOutputDir;
      if (preferences.scraperApiKey) scraperApiKeyInput.value = preferences.scraperApiKey;
      useScraperApiInput.checked = !!preferences.useScraperApi;
      scraperRenderInput.checked = !!preferences.scraperRender;
    }
  } catch (error) {
    addLog(error.message || String(error), "error");
  }
}

async function syncPreferences() {
  await window.novelApp.savePreferences({
    scraperApiKey: scraperApiKeyInput.value.trim(),
    useScraperApi: useScraperApiInput.checked,
    scraperRender: scraperRenderInput.checked
  });
}

useScraperApiInput.addEventListener("change", syncPreferences);
scraperApiKeyInput.addEventListener("change", syncPreferences);
scraperRenderInput.addEventListener("change", syncPreferences);

addUrlButton.addEventListener("click", () => {
  createUrlRow();
});

chooseOutputButton.addEventListener("click", async () => {
  const selected = await window.novelApp.chooseOutput();
  if (selected) outputInput.value = selected;
});

authButton.addEventListener("click", async () => {
  const url = firstEnteredUrl();
  if (!url) {
    addLog("请先输入需要登录或验证的小说网址。", "error");
    return;
  }
  addLog("正在打开登录/验证浏览器。");
  await window.novelApp.openAuthBrowser(url);
});

candidateLimitInput.addEventListener("change", () => {
  candidateLimitInput.value = normalizeCandidateLimit(candidateLimitInput.value);
});

searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const query = searchQueryInput.value.trim();
  if (!query) {
    searchStatus.textContent = "请输入小说名。";
    searchQueryInput.focus();
    return;
  }

  const candidateLimit = normalizeCandidateLimit(candidateLimitInput.value);
  candidateLimitInput.value = candidateLimit;
  searchCompletedFromEvent = false;
  setSearchRunning(true);
  searchResults.innerHTML = "";
  searchStatus.textContent = `正在搜索并校验前 ${candidateLimit} 个去重网站。`;
  addLog(`开始搜索小说：${query}，校验网站数 ${candidateLimit}`);

  try {
    const response = await window.novelApp.searchNovel({
      query,
      candidateLimit,
      testMode: testModeInput.checked
    });
    if (!searchCompletedFromEvent) applySearchResponse(response);
  } catch (error) {
    searchStatus.textContent = error.message || String(error);
    addLog(searchStatus.textContent, "error");
  } finally {
    setSearchRunning(false);
  }
});

crawlForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!crawlForm.reportValidity()) return;

  const items = queueItems();
  if (items.length === 0) {
    addLog("请至少输入一个小说网址。", "error");
    return;
  }

  setRunning(true);
  queueCancelled = false;
  activeQueueItem = null;
  resetBookPanel();
  resetQueueStatuses(items);

  let successCount = 0;
  let failedCount = 0;
  statusText.textContent = items.length > 1 ? `批量任务运行中：0 / ${items.length}` : "任务运行中";

  try {
    for (let index = 0; index < items.length; index += 1) {
      if (queueCancelled) break;

      const item = items[index];
      activeQueueItem = item;
      resetBookPanel();
      setUrlRowStatus(item.row, "running", `${index + 1}/${items.length}`);
      statusText.textContent = items.length > 1
        ? `正在抓取第 ${index + 1} / ${items.length} 本`
        : "任务运行中";
      addLog(`开始抓取第 ${index + 1}/${items.length} 本：${item.url}`);

      try {
        const result = await window.novelApp.startCrawl({
          url: item.url,
          outputDir: outputInput.value,
          outputFormat: formatSelect.value,
          retryFailed: retryFailedInput.checked,
          testMode: testModeInput.checked,
          useScraperApi: useScraperApiInput.checked,
          scraperApiKey: scraperApiKeyInput.value.trim(),
          scraperRender: scraperRenderInput.checked,
          delayMs: numberValue(delayInput, 1200),
          concurrentChapters: numberValue(concurrencyInput, 3)
        });

        if (result && result.cancelled) {
          failedCount += 1;
          queueCancelled = true;
          setUrlRowStatus(item.row, "error", "已取消");
          break;
        }

        if (queueCancelled) {
          failedCount += 1;
          setUrlRowStatus(item.row, "error", "已取消");
          break;
        }

        successCount += 1;
        setUrlRowStatus(item.row, "success", "完成");
        item.row.title = result.outputPath || result.epubPath || "";
        addLog(`第 ${index + 1} 本完成：${result.outputPath || result.epubPath}`);
      } catch (error) {
        failedCount += 1;
        const message = error.message || String(error);
        setUrlRowStatus(item.row, "error", queueCancelled ? "已取消" : "失败");
        item.row.title = message;
        addLog(`第 ${index + 1} 本失败：${message}`, "error");
        if (queueCancelled) break;
      } finally {
        activeQueueItem = null;
      }
    }

    if (queueCancelled) {
      statusText.textContent = `批量任务已取消：成功 ${successCount} 本，失败 ${failedCount} 本`;
      currentChapter.textContent = "已取消后续任务";
    } else if (items.length > 1) {
      statusText.textContent = `批量任务完成：成功 ${successCount} 本，失败 ${failedCount} 本`;
      currentChapter.textContent = `批量任务完成：成功 ${successCount} 本，失败 ${failedCount} 本`;
    } else {
      statusText.textContent = failedCount ? "任务出错" : "任务完成";
    }
  } finally {
    setRunning(false);
    queueCancelled = false;
    activeQueueItem = null;
  }
});

pauseButton.addEventListener("click", () => window.novelApp.pauseCrawl());
resumeButton.addEventListener("click", () => window.novelApp.resumeCrawl());
cancelButton.addEventListener("click", () => {
  queueCancelled = true;
  window.novelApp.cancelCrawl();
});

if (window.novelApp.onSearchEvent) {
  window.novelApp.onSearchEvent((event) => {
    if (event && event.type === "results") {
      if (event.partial) {
        applySearchResponse(event, { log: false });
        return;
      }

      const alreadyCompleted = searchCompletedFromEvent;
      searchCompletedFromEvent = true;
      applySearchResponse(event, { log: !alreadyCompleted });
      setSearchRunning(false);
      return;
    }
    if (!event || !event.message) return;
    searchStatus.textContent = event.message;
    addLog(event.message, event.kind === "error" ? "error" : "info");
  });
}

window.novelApp.onCrawlEvent((event) => {
  if (event.type === "status") {
    statusText.textContent = event.message;
    addLog(event.message);
    if (activeQueueItem) activeQueueItem.row.title = event.message;
  }

  if (event.type === "book") {
    bookTitle.textContent = event.title || "未命名小说";
    parserName.textContent = event.parserId || "generic";
    totalChapters = event.total;
    updateProgress(0, 0, event.total);
    addLog(`已识别 ${event.total} 个章节。`);
    if (activeQueueItem) {
      activeQueueItem.row.title = event.title || activeQueueItem.url;
      setUrlRowStatus(activeQueueItem.row, "running", `0/${event.total}`);
    }
  }

  if (event.type === "chapter") {
    const workerLabel = event.workerId ? `页面 ${event.workerId}` : "页面";
    currentChapter.textContent = `${workerLabel} 正在抓取：${event.title}`;
  }

  if (event.type === "chapter-error") {
    addLog(`${event.title}：${event.error}`, "error");
  }

  if (event.type === "progress") {
    updateProgress(event.done, event.failed, event.total);
    if (activeQueueItem) {
      setUrlRowStatus(activeQueueItem.row, "running", `${event.done}/${event.total}`);
    }
  }

  if (event.type === "paused") {
    statusText.textContent = "已暂停";
    addLog("任务已暂停。");
  }

  if (event.type === "resumed") {
    statusText.textContent = "继续运行";
    addLog("任务继续运行。");
  }

  if (event.type === "cancelled") {
    statusText.textContent = "正在取消";
    addLog("已请求取消任务。");
  }

  if (event.type === "complete") {
    currentChapter.textContent = "文档生成完成";
    addLog(`导出完成：${event.outputPath || event.epubPath}`);
  }

  if (event.type === "auth-ready") {
    addLog(event.message);
  }

  if (event.type === "auth-saved") {
    addLog(event.message, event.verified ? "info" : "error");
  }
});

setRunning(false);
setSearchRunning(false);
candidateLimitInput.value = normalizeCandidateLimit(candidateLimitInput.value);
loadSavedPreferences();
