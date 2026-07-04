const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const { chromium } = require("playwright");
const { getParser } = require("../parsers");

/**
 * 2026年头部大厂都在用的行为模拟脚本
 * 包含：鼠标随机轨迹、贝塞尔曲线滚动、随机点击扰动
 */
async function simulateHumanBehavior(page) {
  try {
    // 1. 模拟随机滚动 (使用平滑步进)
    const scrollSteps = Math.floor(Math.random() * 5) + 3;
    for (let i = 0; i < scrollSteps; i++) {
      const distance = Math.floor(Math.random() * 300) + 100;
      await page.mouse.wheel(0, distance);
      await sleep(Math.random() * 800 + 200);
    }

    // 2. 模拟鼠标随机移动 (绕过特征检测)
    const viewport = page.viewportSize() || { width: 1280, height: 800 };
    const mouseSteps = Math.floor(Math.random() * 3) + 2;
    for (let i = 0; i < mouseSteps; i++) {
      const x = Math.floor(Math.random() * viewport.width);
      const y = Math.floor(Math.random() * viewport.height);
      await page.mouse.move(x, y, { steps: 10 });
      await sleep(Math.random() * 500 + 100);
    }

    // 3. 随机停留和微动
    if (Math.random() > 0.7) {
      await page.mouse.move(Math.random() * 100, Math.random() * 100, { steps: 5 });
    }
  } catch (e) {
    // 行为模拟不应阻断主流程
  }
}
const { CrawlStorage, ensureDir } = require("./storage");
const { mergeChapterPages } = require("./cleaner");
const { writeBook } = require("./exporter");
const https = require("https");
const http = require("http");

const VERIFY_PATTERNS = [
  /验证码/,
  /安全验证/,
  /人机验证/,
  /身份验证/,
  /滑块验证/,
  /访问太频繁/,
  /受不了啦/,
  /verify you are human/i,
  /are you a human/i,
  /robot check/i,
  /unusual traffic/i,
  /访问过于频繁/,
  /访问频率/,
  /访问受限/,
  /访问限制/,
  /请求过多/,
  /频率过高/,
  /触发风控/,
  /请稍后再试/,
  /请完成验证/,
  /请先登录/,
  /登录后/,
  /checking your browser/i,
  /cloudflare/i,
  /just a moment/i,
  /access denied/i,
  /too many requests/i,
  /405\s+Method\s+Not\s+Allowed/i,
  /Method\s+Not\s+Allowed/i,
  /Service\s+is\s+not\s+yet\s+available\s+in\s+your\s+country/i,
  /not\s+available\s+in\s+your\s+country/i,
  /访问已被阻断/,
  /拦截原因/,
  /来源国家/,
  /Web\s+server\s+is\s+returning\s+an\s+unknown\s+error/i,
  /\bError\s+code\s+52\d\b/i,
  /\b403\b/,
  /\b405\b/,
  /\b429\b/,
  /\b451\b/,
  /\b520\b/
];

const MIN_WORKERS = 1;
const MAX_WORKERS = 8;
const MIN_CHAPTER_CONTENT_LENGTH = 80;
const BLOCKED_RESOURCE_TYPES = new Set(["image", "media", "font"]);
const MAX_VERIFICATION_RECOVERIES = 2;
const VERIFICATION_RETRY_DELAY_MS = 3000;
const MAX_ADAPTIVE_DELAY_MS = 15000;
const VERIFICATION_STATUS_CODES = new Set([401, 403, 405, 429, 451, 503, 520, 521, 522, 523, 525, 526]);
const AUTH_CHECK_INTERVAL_MS = 800;
const AUTH_CHECK_TIMEOUT_MS = 180000;
const AUTH_STABLE_CLEAR_MS = 8000;
const CACHE_SAVE_CHAPTER_BATCH = 5;
const CACHE_SAVE_INTERVAL_MS = 2000;
const CHAPTER_LOAD_FALLBACK_TIMEOUT_MS = 1500;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeWorkerCount(value, isScraperApi = false) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 3;
  const max = isScraperApi ? 5 : MAX_WORKERS;
  return clamp(Math.floor(parsed), MIN_WORKERS, max);
}

function hostnameFor(url) {
  try {
    return new URL(url).hostname.replace(/[^\w.-]/g, "_");
  } catch {
    return "default";
  }
}

function cookieUrlsFor(...urls) {
  const values = new Set();
  for (const url of urls) {
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) continue;
      values.add(parsed.toString());
      values.add(parsed.origin);
    } catch {
      // Ignore invalid transient URLs.
    }
  }
  return [...values];
}

function isCloudflareChallengeUrl(url) {
  return /__cf_chl_|cf_chl_|\/cdn-cgi\/challenge-platform/i.test(String(url || ""));
}

function hasCloudflareClearance(cookies) {
  return (Array.isArray(cookies) ? cookies : []).some((cookie) => cookie && cookie.name === "cf_clearance");
}

function pathParts(url) {
  const value = new URL(url);
  const pathname = value.pathname.replace(/\/+$/, "");
  const slashIndex = pathname.lastIndexOf("/");
  const dir = pathname.slice(0, slashIndex + 1);
  const file = pathname.slice(slashIndex + 1);
  return {
    hostname: value.hostname,
    pathname,
    dir,
    stem: file.replace(/\.html?$/i, "")
  };
}

function findSystemBrowser() {
  const candidates = [
    process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  ].filter(Boolean);

  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function browserLaunchOptions(url, headless = false) {
  const options = {
    headless,
    viewport: { width: 1280, height: 860 },
    locale: "zh-CN",
    colorScheme: "dark",
    args: [
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-features=DnsOverHttps,UseDnsHttpsSvcbAlpn",
      "--no-sandbox",
      "--disable-infobars",
      "--window-position=0,0",
      "--ignore-certificate-errors",
      "--ignore-certificate-errors-spki-list",
      "--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    ]
  };
  const executablePath = findSystemBrowser();
  if (executablePath) options.executablePath = executablePath;
  return options;
}

function hasMeaningfulChapterContent(content) {
  return String(content || "").replace(/\s+/g, "").length >= MIN_CHAPTER_CONTENT_LENGTH;
}

function adaptiveDelayAfterVerification(currentDelayMs, originalDelayMs) {
  const base = Math.max(Number(currentDelayMs) || 0, Number(originalDelayMs) || 0, 1000);
  return Math.min(MAX_ADAPTIVE_DELAY_MS, Math.max(base * 2, base + 1500));
}

function adaptiveWorkerCountAfterVerification(currentWorkerCount) {
  return Math.max(MIN_WORKERS, Math.floor((Number(currentWorkerCount) || MIN_WORKERS) / 2));
}

class VerificationRequiredError extends Error {
  constructor(message, url) {
    super(message);
    this.name = "VerificationRequiredError";
    this.url = url;
  }
}

function isVerificationRequiredError(error) {
  return error instanceof VerificationRequiredError;
}

function chapterProgress(book) {
  return {
    done: book.chapters.filter((item) => item.status === "done" && hasMeaningfulChapterContent(item.content)).length,
    failed: book.chapters.filter((item) => item.status === "failed").length,
    total: book.chapters.length
  };
}

async function getSingleWorkPage(context) {
  const pages = context.pages();
  const page = pages[0] || await context.newPage();
  for (const extraPage of pages.slice(1)) {
    await extraPage.close().catch(() => {});
  }
  return page;
}

class NovelCrawler {
  constructor({ appDataDir, downloadsDir, onEvent, testMode = false }) {
    this.appDataDir = appDataDir;
    this.downloadsDir = downloadsDir;
    this.onEvent = onEvent || (() => {});
    this.testMode = testMode;
    this.paused = false;
    this.cancelled = false;
    this.authContext = null;
  }

  emit(type, payload = {}) {
    // 如果是 debug 类型的消息且没有开启测试模式，则忽略
    if (payload.level === "debug" && !this.testMode) {
      return;
    }
    this.onEvent({ type, ...payload, at: new Date().toISOString() });
  }

  debug(message, payload = {}) {
    this.emit("status", { message: `[DEBUG] ${message}`, level: "debug", ...payload });
  }

  pause() {
    this.paused = true;
    this.emit("paused");
  }

  resume() {
    this.paused = false;
    this.emit("resumed");
  }

  cancel() {
    this.cancelled = true;
    if (this.authContext) {
      this.authContext.close().catch(() => {});
    }
    this.emit("cancelled");
  }

  async waitIfPaused() {
    while (this.paused && !this.cancelled) {
      await sleep(300);
    }
    if (this.cancelled) throw new Error("任务已取消。");
  }

  async openAuthBrowser(url) {
    const sessionDir = this.sessionDir(url);
    await ensureDir(sessionDir);
    this.debug(`打开验证浏览器，Session目录: ${sessionDir}`);
    this.emit("auth-open", { url });
    const context = await chromium.launchPersistentContext(sessionDir, browserLaunchOptions(url, false));
    this.authContext = context;
    try {
      await this.restoreAuthState(context, url);
      const page = await getSingleWorkPage(context);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
      this.emit("auth-ready", {
        message: "请在打开的浏览器里完成登录或验证；等它回到小说页面并保持几秒，程序确认放行后会自动保存并关闭窗口。"
      });
      const result = await Promise.race([
        this.waitForAuthToPersist(context, page, url),
        context.waitForEvent("close").then(() => ({ verified: false, closed: true })).catch(() => ({ verified: false, closed: true }))
      ]);

      if (result.verified) {
        this.emit("auth-saved", {
          verified: true,
          message: `验证状态已保存（${result.cookieCount || 0} 个站点 Cookie），窗口将自动关闭。`
        });
        // 验证成功后，更新本地存储状态，防止子页面重复验证
        await this.saveAuthState(context, url).catch(() => {});
        await sleep(800);
      } else {
        this.emit("auth-saved", {
          verified: false,
          message: result.timeout
            ? "等待验证超时，未确认保存成功；可以重新打开验证窗口再试。"
            : "验证窗口已关闭，但程序还没确认页面已放行；如果下次仍要验证，请完成勾选后等页面正常打开再关闭。"
        });
      }
      return result;
    } finally {
      if (this.authContext === context) this.authContext = null;
      await context.close().catch(() => {});
    }
  }

  async restoreAuthState(context, url) {
    const statePath = this.storageStatePath(url);
    const raw = await fsp.readFile(statePath, "utf8").catch(() => "");
    if (!raw) return false;

    try {
      const state = JSON.parse(raw);
      const cookies = Array.isArray(state.cookies) ? state.cookies : [];
      if (cookies.length) {
        await context.addCookies(cookies).catch(() => {});
        return true;
      }
    } catch {
      return false;
    }

    return false;
  }

  async saveAuthState(context, url) {
    const statePath = this.storageStatePath(url);
    await ensureDir(path.dirname(statePath));
    const state = await context.storageState({ path: statePath });
    return {
      cookieCount: Array.isArray(state.cookies) ? state.cookies.length : 0,
      originCount: Array.isArray(state.origins) ? state.origins.length : 0
    };
  }

  async waitForAuthToPersist(context, page, url) {
    const startedAt = Date.now();
    let clearSince = 0;
    let sawCloudflareChallenge = false;
    let lastCookieCount = 0;

    while (Date.now() - startedAt < AUTH_CHECK_TIMEOUT_MS) {
      if (page.isClosed()) {
        return { verified: false, closed: true, cookieCount: lastCookieCount };
      }

      await page.waitForLoadState("domcontentloaded", { timeout: 1000 }).catch(() => {});
      const currentUrl = page.url() || url;
      const onChallengeUrl = isCloudflareChallengeUrl(currentUrl);
      const isCloudflareChallenge = await this.hasCloudflareChallenge(page);
      const isVerificationPage = isCloudflareChallenge || await this.isVerificationPage(page);
      const cookies = await context.cookies(cookieUrlsFor(url, currentUrl)).catch(() => []);
      lastCookieCount = cookies.length;
      sawCloudflareChallenge = sawCloudflareChallenge || onChallengeUrl || isCloudflareChallenge;

      const hasClearance = hasCloudflareClearance(cookies);
      const looksCleared = !onChallengeUrl && !isVerificationPage && (!sawCloudflareChallenge || hasClearance);
      clearSince = looksCleared ? (clearSince || Date.now()) : 0;

      if (clearSince && Date.now() - clearSince >= AUTH_STABLE_CLEAR_MS) {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
        await page.waitForLoadState("load", { timeout: 2500 }).catch(() => {});

        const recheckUrl = page.url() || url;
        const recheckCookies = await context.cookies(cookieUrlsFor(url, recheckUrl)).catch(() => []);
        const recheckPassed = !isCloudflareChallengeUrl(recheckUrl)
          && !(await this.isVerificationPage(page))
          && (!sawCloudflareChallenge || hasCloudflareClearance(recheckCookies));

        if (!recheckPassed) {
          clearSince = 0;
          lastCookieCount = recheckCookies.length;
          await sleep(AUTH_CHECK_INTERVAL_MS);
          continue;
        }

        const saved = await this.saveAuthState(context, url).catch(() => ({
          cookieCount: recheckCookies.length || lastCookieCount,
          originCount: 0
        }));
        return {
          verified: true,
          currentUrl: recheckUrl,
          cookieCount: saved.cookieCount || recheckCookies.length || lastCookieCount,
          originCount: saved.originCount || 0
        };
      }

      await sleep(AUTH_CHECK_INTERVAL_MS);
    }

    const saved = await this.saveAuthState(context, url).catch(() => ({
      cookieCount: lastCookieCount,
      originCount: 0
    }));
    return {
      verified: false,
      timeout: true,
      cookieCount: saved.cookieCount || lastCookieCount,
      originCount: saved.originCount || 0
    };
  }

  async start({
    url,
    outputDir,
    retryFailed = true,
    testMode = false,
    useScraperApi = false,
    scraperApiKey = "",
    scraperRender = false,
    delayMs = 1200,
    outputFormat = "epub",
    concurrentChapters = 3
  }) {
    if (!url) throw new Error("请输入小说网址。");
    this.testMode = testMode;
    this.useScraperApi = useScraperApi;
    this.scraperApiKey = scraperApiKey;
    this.scraperRender = scraperRender;

    if (this.useScraperApi) {
      this.debug(`任务启动 (ScraperAPI): ${url}, 并发限制: 5, 渲染: ${this.scraperRender}`);
      this.emit("status", { message: `ScraperAPI 加速模式已开启 (渲染: ${this.scraperRender ? "是" : "否"})` });
    } else {
      this.debug(`任务启动: ${url}, 并发: ${concurrentChapters}, 间隔: ${delayMs}ms`);
    }

    const workerCount = normalizeWorkerCount(concurrentChapters, this.useScraperApi);
    const sessionDir = this.sessionDir(url);
    const cacheDir = path.join(this.appDataDir, "crawl-cache");
    const parser = getParser(url);
    await ensureDir(sessionDir);
    await ensureDir(cacheDir);

    const storage = new CrawlStorage(cacheDir);
    let book = await storage.load(url);
    const parserVersion = parser.version || "";

    let verificationRecoveries = 0;
    let activeDelayMs = Number(delayMs) || 1200;
    let activeWorkerCount = workerCount;

    while (!this.cancelled) {
      let verificationError = null;
      const context = await chromium.launchPersistentContext(
        sessionDir,
        browserLaunchOptions(url, parser.crawlHeadless === true)
      );
      await this.prepareCrawlContext(context);
      await this.restoreAuthState(context, url);

      try {
      const page = await getSingleWorkPage(context);
      // 适度增加页面基础超时
      page.setDefaultTimeout(15000);
      this.emit("status", { message: `正在打开：${url}` });
      await this.goto(page, url, { waitForNetworkIdle: true });
      await this.assertNotVerificationPage(page);

      if (book && (book.parserId !== parser.id || (parserVersion && book.parserVersion !== parserVersion))) {
        this.emit("status", { message: "断点缓存已过期，正在重新识别目录。" });
        book = null;
      }

      if (!book) {
        this.emit("status", { message: `正在识别小说目录（${parser.name}）` });
        book = await parser.parseBook(page, url);
        if (parserVersion) book.parserVersion = parserVersion;
        await storage.save(url, book);
      } else {
        this.emit("status", { message: `已读取断点缓存：${book.title}` });
      }

      this.emit("book", {
        title: book.title,
        author: book.author,
        total: book.chapters.length,
        parserId: book.parserId
      });
      this.emit("progress", chapterProgress(book));

      const chaptersToFetch = book.chapters.filter((chapter) => {
        if (chapter.status === "done" && hasMeaningfulChapterContent(chapter.content)) return false;
        if (!retryFailed && chapter.status === "failed") return false;
        return true;
      });

      if (chaptersToFetch.length) {
        this.emit("status", {
          message: `开始并发抓取：${Math.min(activeWorkerCount, chaptersToFetch.length)} 个页面同时工作`
        });
        await this.fetchChaptersConcurrently({
          context,
          parser,
          book,
          chapters: chaptersToFetch,
          storage,
          sourceUrl: url,
          delayMs: activeDelayMs,
          workerCount: activeWorkerCount
        });
      }

      if (chapterProgress(book).done === 0) {
        throw new Error("没有章节抓取成功，文档未生成。");
      }

      const finalOutputDir = outputDir || this.downloadsDir;
      this.emit("status", { message: `正在生成 ${String(outputFormat).toUpperCase()}` });
      const outputPath = await writeBook(book, finalOutputDir, outputFormat);
      this.emit("complete", { outputPath, epubPath: outputPath });
      return { outputPath, epubPath: outputPath };
      } catch (error) {
        if (isVerificationRequiredError(error) && verificationRecoveries < MAX_VERIFICATION_RECOVERIES) {
          verificationError = error;
        } else if (isVerificationRequiredError(error)) {
          throw new Error("多次验证后仍检测到反爬或访问限制，请稍后再试，或手动降低并发和抓取速度。");
        } else {
          throw error;
        }
      } finally {
        await context.close().catch(() => {});
      }

      if (verificationError) {
        verificationRecoveries += 1;
        activeWorkerCount = adaptiveWorkerCountAfterVerification(activeWorkerCount);
        activeDelayMs = adaptiveDelayAfterVerification(activeDelayMs, delayMs);
        this.emit("status", {
          message: `检测到登录/验证/访问限制，正在自动打开验证浏览器（第 ${verificationRecoveries}/${MAX_VERIFICATION_RECOVERIES} 次）。`
        });
        await this.openAuthBrowser(verificationError.url || url);
        if (this.cancelled) throw new Error("任务已取消。");

        const retryDelayMs = VERIFICATION_RETRY_DELAY_MS * verificationRecoveries;
        this.emit("status", {
          message: `验证窗口已关闭，已自动降速为并发 ${activeWorkerCount}、间隔 ${activeDelayMs} 毫秒；${Math.round(retryDelayMs / 1000)} 秒后重试当前小说。`
        });
        await sleep(retryDelayMs);
      }
    }

    throw new Error("任务已取消。");
  }

  async fetchChaptersConcurrently({
    context,
    parser,
    book,
    chapters,
    storage,
    sourceUrl,
    delayMs,
    workerCount
  }) {
    const activeWorkers = Math.min(workerCount, chapters.length);
    let nextIndex = 0;
    let saveChain = Promise.resolve();
    let pendingSaveCount = 0;
    let lastSaveAt = Date.now();
    let workerError = null;

    const saveBookNow = async () => {
      pendingSaveCount = 0;
      lastSaveAt = Date.now();
      saveChain = saveChain
        .catch(() => {})
        .then(() => storage.save(sourceUrl, book));
      await saveChain;
    };

    const markBookChanged = async ({ force = false } = {}) => {
      pendingSaveCount += 1;
      const elapsedMs = Date.now() - lastSaveAt;
      if (!force && pendingSaveCount < CACHE_SAVE_CHAPTER_BATCH && elapsedMs < CACHE_SAVE_INTERVAL_MS) return;
      await saveBookNow();
    };

    const forceSaveBook = async () => {
      if (pendingSaveCount > 0) {
        await saveBookNow();
        return;
      }
      await saveChain.catch(() => {});
    };

    const nextChapter = () => {
      const chapter = chapters[nextIndex];
      nextIndex += 1;
      return chapter;
    };

    const runWorker = async (workerId) => {
      const page = await context.newPage();
      // 章节抓取页也适度增加超时
      page.setDefaultTimeout(12000);

      try {
        while (!this.cancelled && !workerError) {
          await this.waitIfPaused();
          const chapter = nextChapter();
          if (!chapter) break;

          await this.fetchChapterWithRetry(page, parser, chapter, delayMs, workerId);
          await markBookChanged({ force: chapter.status === "failed" });
          this.emit("progress", chapterProgress(book));
        }
      } catch (error) {
        workerError = workerError || error;
        await forceSaveBook().catch(() => {});
        throw error;
      } finally {
        await page.close().catch(() => {});
      }
    };

    const results = await Promise.allSettled(
      Array.from({ length: activeWorkers }, (_item, index) => runWorker(index + 1))
    );
    await forceSaveBook();

    const failedWorker = results.find((result) => result.status === "rejected");
    if (failedWorker) throw failedWorker.reason;
  }

  async prepareCrawlContext(context) {
    // 注入防指纹脚本
    await context.addInitScript(() => {
      // 抹除 navigator.webdriver
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      
      // 模拟常用插件
      Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] });
      
      // 抹除 WebGL 特征
      const getParameter = WebGLRenderingContext.prototype.getParameter;
      WebGLRenderingContext.prototype.getParameter = function(parameter) {
        if (parameter === 37445) return 'Intel Open Source Technology Center';
        if (parameter === 37446) return 'Mesa DRI Intel(R) HD Graphics 520 (Skylake GT2)';
        return getParameter.apply(this, arguments);
      };
    }).catch(() => {});

    await context.route("**/*", (route) => {
      const resourceType = route.request().resourceType();
      if (BLOCKED_RESOURCE_TYPES.has(resourceType)) {
        return route.abort().catch(() => {});
      }
      return route.continue().catch(() => {});
    }).catch(() => {});
  }

  async fetchChapterWithRetry(page, parser, chapter, delayMs, workerId) {
    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.fetchChapter(page, parser, chapter, delayMs, workerId);
        chapter.status = "done";
        chapter.error = "";
        return;
      } catch (error) {
        if (isVerificationRequiredError(error)) throw error;

        chapter.status = "failed";
        chapter.error = error.message || String(error);

        if (attempt < maxAttempts && !this.cancelled) {
          this.emit("status", {
            message: `第 ${workerId} 个页面重试：${chapter.title}`
          });
          await sleep(Math.max(600, Math.floor(delayMs / 2)));
          continue;
        }

        this.emit("chapter-error", {
          index: chapter.index,
          title: chapter.title,
          error: chapter.error
        });
      }
    }
  }

  async fetchChapter(page, parser, chapter, delayMs, workerId = 1) {
    page.setDefaultTimeout(12000);
    const pageTexts = [];
    const visited = new Set();
    const queue = [chapter.url];

    this.debug(`[Worker ${workerId}] 开始处理章节: ${chapter.title} (${chapter.url})`);

    while (queue.length) {
      await this.waitIfPaused();
      const pageUrl = queue.shift();
      if (!pageUrl || visited.has(pageUrl)) continue;
      visited.add(pageUrl);

      this.emit("chapter", {
        index: chapter.index,
        title: chapter.title,
        page: visited.size,
        workerId
      });

      if (this.useScraperApi) {
        const html = await this.fetchViaScraperApi(pageUrl);
        await page.setContent(html, { waitUntil: "domcontentloaded" });
      } else {
        await this.goto(page, pageUrl, { waitForLoad: false });
        await this.assertNotVerificationPage(page);
        // 在解析前增加行为模拟
        this.debug(`[Worker ${workerId}] 正在模拟人类行为...`);
        await simulateHumanBehavior(page);
      }
      
      const parsed = await this.parseChapterAfterDomReady(page, parser, chapter);
      if (visited.size === 1 && parsed.title && parsed.title.length < 120) chapter.title = parsed.title;
      if (parsed.content) pageTexts.push(parsed.content);

      const pageUrls = await parser.findChapterPages(page, chapter);
      for (const nextUrl of pageUrls) {
        if (!visited.has(nextUrl) && this.sameChapterUrl(chapter.url, nextUrl)) {
          queue.push(nextUrl);
        }
      }

      await sleep(delayMs);
    }

    chapter.pageUrls = [...visited];
    chapter.content = mergeChapterPages(pageTexts, chapter.title);
    if (!hasMeaningfulChapterContent(chapter.content)) {
      throw new Error(`正文为空或过短（少于 ${MIN_CHAPTER_CONTENT_LENGTH} 字），可能识别失败。`);
    }
  }

  async parseChapterAfterDomReady(page, parser, chapter) {
    let firstParsed = null;
    let firstError = null;

    try {
      firstParsed = await parser.parseChapter(page, chapter);
    } catch (error) {
      firstError = error;
    }

    if (firstParsed && hasMeaningfulChapterContent(firstParsed.content)) {
      return firstParsed;
    }

    await page.waitForLoadState("load", { timeout: CHAPTER_LOAD_FALLBACK_TIMEOUT_MS }).catch(() => {});
    await this.assertNotVerificationPage(page);

    try {
      const secondParsed = await parser.parseChapter(page, chapter) || {};
      const firstLength = String(firstParsed && firstParsed.content || "").replace(/\s+/g, "").length;
      const secondLength = String(secondParsed && secondParsed.content || "").replace(/\s+/g, "").length;
      if (secondLength >= firstLength) return secondParsed;
      return firstParsed;
    } catch (error) {
      if (firstParsed) return firstParsed;
      throw firstError || error;
    }
  }

  async goto(page, url, { waitForNetworkIdle = false, waitForLoad = true } = {}) {
    // 增加全局跳转超时到 60s
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    const status = response ? response.status() : 0;
    
    // 如果返回 403 或 503，通常是 Cloudflare 的拦截页面
    if (VERIFICATION_STATUS_CODES.has(status)) {
      // 在抛出错误前，给与 5 秒缓冲，让页面上的 JS 挑战（Turnstile）有机会加载并由我们自动点击
      await sleep(5000);
      if (!(await this.isVerificationPage(page))) {
        // 如果 5 秒后验证消失了，说明自动通过了，继续流程
        return response;
      }
      throw new VerificationRequiredError(`检测到 HTTP ${status} 访问限制。`, page.url());
    }

    // 针对各种验证页面的自动等待逻辑
    const verificationText = await page.evaluate(() => document.body.innerText).catch(() => "");
    if (VERIFICATION_STATUS_CODES.has(status) || 
        await this.hasCloudflareChallenge(page) || 
        /安全检测中|checking your browser|just a moment/i.test(verificationText)) {
      
      this.emit("status", { message: "检测到访问限制，正在等待自动验证或跳转..." });
      
      // 增加多次尝试的循环等待
      for (let i = 0; i < 6; i++) {
        await sleep(3000);
        const currentText = await page.evaluate(() => document.body.innerText).catch(() => "");
        const isStillBlocked = await this.isVerificationPage(page);
        
        if (!isStillBlocked && !/安全检测中|checking your browser|just a moment/i.test(currentText)) {
           this.emit("status", { message: "验证似乎已通过，继续加载..." });
           await page.waitForLoadState("load", { timeout: 10000 }).catch(() => {});
           return response;
        }
      }
      
      throw new VerificationRequiredError(`无法自动通过验证页 (Status: ${status})，请手动干预。`, page.url());
    }

    if (waitForNetworkIdle) {
      await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
      return response;
    }
    if (!waitForLoad) return response;
    await page.waitForLoadState("load", { timeout: 1500 }).catch(() => {});
    return response;
  }

  async hasCloudflareChallenge(page) {
    if (page.isClosed()) return false;
    if (isCloudflareChallengeUrl(page.url())) return true;

    // 2026年新型 Turnstile 检测逻辑：寻找阴影 DOM 中的挑战元素
    const hasChallengeFrame = await page.$$eval(
      "iframe[src], .cf-turnstile, input[name='cf-turnstile-response'], input[name='g-recaptcha-response'], #cf-chl-widget-multi",
      (nodes) => nodes.some((node) => {
        const src = node.getAttribute("src") || "";
        const className = node.getAttribute("class") || "";
        const name = node.getAttribute("name") || "";
        const id = node.getAttribute("id") || "";
        return /cloudflare|turnstile|challenge|captcha|recaptcha/i.test(`${src} ${className} ${name} ${id}`);
      })
    ).catch(() => false);
    if (hasChallengeFrame) return true;

    // 2026年 Turnstile 点击增强：模拟真实人类的点击犹豫和路径
    try {
      // 寻找 Turnstile 的 iframe
      const turnstileIframe = page.frameLocator('iframe[src*="cloudflarewebres.com"], iframe[src*="challenges.cloudflare.com"]').first();
      const checkbox = turnstileIframe.locator('#challenge-stage, .ctp-checksum-container, #content');
      
      if (await checkbox.isVisible()) {
        const box = await checkbox.boundingBox();
        if (box) {
          // 移动到按钮附近，模拟“寻找”过程
          await page.mouse.move(box.x + box.width / 2 + (Math.random() * 20 - 10), box.y + box.height / 2 + (Math.random() * 20 - 10), { steps: 5 });
          await sleep(Math.random() * 500 + 200);
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: Math.random() * 100 + 50 });
          
          // 点击后给与足够的等待时间让 Cloudflare 颁发 cf_clearance
          await sleep(2000);
        }
      }
    } catch (e) {}

    const title = await page.title().catch(() => "");
    const body = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
    const sample = `${title}\n${body.slice(0, 1000)}`;
    return /cloudflare|checking your browser|just a moment|正在进行安全验证|安全服务保护恶意自动程序/i.test(sample);
  }

  async isVerificationPage(page) {
    if (page.isClosed()) return false;
    if (await this.hasCloudflareChallenge(page)) return true;

    const title = await page.title().catch(() => "");
    const body = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
    const sample = `${title}\n${body.slice(0, 1000)}`;
    return VERIFY_PATTERNS.some((pattern) => pattern.test(sample));
  }

  async assertNotVerificationPage(page) {
    if (await this.isVerificationPage(page)) {
      throw new VerificationRequiredError("检测到登录、验证码或访问频率限制。", page.url());
    }
  }

  async fetchViaScraperApi(url) {
    if (!this.scraperApiKey) throw new Error("开启了 ScraperAPI 但未配置 API Key。");

    const apiUrl = new URL("http://api.scraperapi.com");
    apiUrl.searchParams.set("api_key", this.scraperApiKey);
    apiUrl.searchParams.set("url", url);
    if (this.scraperRender) {
      apiUrl.searchParams.set("render", "true");
    }

    this.debug(`[ScraperAPI] 正在抓取: ${url} (render=${!!this.scraperRender})`);

    return new Promise((resolve, reject) => {
      const client = apiUrl.protocol === "https:" ? https : http;
      const req = client.get(apiUrl.toString(), (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          if (res.statusCode === 200) {
            this.debug(`[ScraperAPI] 抓取成功: ${url}`);
            resolve(data);
          } else {
            const errorMsg = `ScraperAPI 返回错误码: ${res.statusCode}`;
            this.debug(`[ScraperAPI] 错误: ${errorMsg}`);
            if (res.statusCode === 403) reject(new Error("ScraperAPI Key 无效或额度已耗尽。"));
            else if (res.statusCode === 429) reject(new Error("触发了 ScraperAPI 的并发限制，请降低并发数。"));
            else reject(new Error(errorMsg));
          }
        });
      });

      req.on("error", (error) => {
        const errorMsg = `ScraperAPI 请求失败: ${error.message}`;
        this.debug(`[ScraperAPI] 错误: ${errorMsg}`);
        reject(new Error(errorMsg));
      });

      req.setTimeout(60000, () => {
        req.destroy();
        reject(new Error("ScraperAPI 请求超时 (60s)"));
      });
    });
  }

  sameChapterUrl(baseUrl, candidateUrl) {
    try {
      const base = pathParts(baseUrl);
      const candidate = pathParts(candidateUrl);
      if (base.hostname !== candidate.hostname) return false;
      if (candidate.pathname === base.pathname) return true;

      if (base.dir === candidate.dir) {
        const suffix = candidate.stem.slice(base.stem.length);
        return /^[_-]\d{1,4}$/.test(suffix);
      }

      const baseAsDir = `${base.pathname.replace(/\.html?$/i, "")}/`;
      if (candidate.dir === baseAsDir) {
        return /^\d{1,4}$/.test(candidate.stem) || /^index[_-]?\d{1,4}$/i.test(candidate.stem);
      }

      return false;
    } catch {
      return false;
    }
  }

  sessionDir(url) {
    return path.join(this.appDataDir, "browser-sessions", hostnameFor(url));
  }

  storageStatePath(url) {
    return path.join(this.sessionDir(url), "storage-state.json");
  }
}

module.exports = {
  findSystemBrowser,
  adaptiveDelayAfterVerification,
  adaptiveWorkerCountAfterVerification,
  hasMeaningfulChapterContent,
  isVerificationRequiredError,
  NovelCrawler,
  normalizeWorkerCount,
  VerificationRequiredError
};
