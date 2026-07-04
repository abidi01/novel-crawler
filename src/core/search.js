const { chromium } = require("playwright");
const { getParser } = require("../parsers");
const { chapterOrderValue } = require("../parsers/generic");
const { normalizeJjwxcBookUrl } = require("../parsers/jjwxc");
const {
  findSystemBrowser,
  hasMeaningfulChapterContent,
  isVerificationRequiredError,
  NovelCrawler,
  VerificationRequiredError
} = require("./crawler");

const DEFAULT_CANDIDATE_LIMIT = 10;
const MIN_CANDIDATE_LIMIT = 1;
const MAX_CANDIDATE_LIMIT = 50;
const MAX_SEARCH_RESULTS = 120;
const SEARCH_CHECK_CONCURRENCY = 2;
const SEARCH_RESULT_MULTIPLIER = 6;
const SEARCH_FETCH_TIMEOUT_MS = 15000;
const SEARCH_PAGE_TIMEOUT_MS = 8000;
const CANDIDATE_PAGE_TIMEOUT_MS = 18000;
const CANDIDATE_PARSE_TIMEOUT_MS = 8000;
const CANDIDATE_VALIDATION_TIMEOUT_MS = 30000;
const CHAPTER_VALIDATION_TIMEOUT_MS = 10000;
const BROWSER_CLOSE_TIMEOUT_MS = 3000;
const MIN_CANDIDATE_RELEVANCE_SCORE = 45;
const MIN_RESULT_RELEVANCE_SCORE = 40;
const MIN_RESULT_TITLE_MATCH_SCORE = 80;
const MIN_CANDIDATE_NOVEL_SCORE = 15;
const MIN_FULL_CHAPTER_TEXT_LENGTH = 500;
const QUICK_CATALOG_CHAPTER_LIMIT = 3000;
const SEARCH_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const LIMITED_STATUS_CODES = new Set([401, 403, 405, 429, 451, 503, 520, 521, 522, 523, 525, 526]);
const NOVEL_SIGNAL_PATTERN = /小说|章节|目录|全文|最新|阅读|作者|正文|书城|文学|连载|完结|笔趣|中文网|book|chapter|novel|read/i;
const SEARCH_NOVEL_SIGNAL_PATTERN = /小说|章节|目录|全文|最新章节|在线阅读|免费阅读|作者|作家|正文|完结|连载|起点|纵横|晋江|红袖|潇湘|书旗|QQ阅读|阅文|笔趣|中文网|书城|book|chapter|novel|read/i;
const NON_NOVEL_SEARCH_PATTERN = /动漫|动画|电视剧|电影|综艺|视频|高清|在线观看|正片|全集|第\d+集|腾讯视频|搜狐视频|优酷|爱奇艺|哔哩|bilibili|游戏|手游|端游|官网|官方网站|下载|礼包|充值|客服|公司|招聘|股票|world|mmorpg|pvp/i;
const PAYWALL_OR_TRIAL_PATTERN = /VIP|订阅|付费|购买|起点币|书币|登录|登陆|正版订阅|支持正版|章节试读|试读|试看|本章未完|继续阅读|请到.+阅读|客户端阅读|解锁|收费/i;
const VALIDATION_CONTENT_SELECTORS = [
  "#content",
  "#chaptercontent",
  "#htmlContent",
  "#txt",
  ".chaptercontent",
  ".chapter-content",
  ".read-content",
  ".article-content",
  ".book-content",
  ".entry-content",
  ".novel-content",
  ".booktxt",
  ".showtxt",
  ".text",
  "article",
  "main",
  "body"
];
const BLOCKED_PAGE_PATTERNS = [
  /405\s+Method\s+Not\s+Allowed/i,
  /\bMethod\s+Not\s+Allowed\b/i,
  /Service\s+is\s+not\s+yet\s+available\s+in\s+your\s+country/i,
  /not\s+available\s+in\s+your\s+country/i,
  /访问已被阻断/,
  /请求异常/,
  /拦截原因/,
  /来源国家/,
  /当前链接/,
  /您的\s*IP/,
  /Web\s+server\s+is\s+returning\s+an\s+unknown\s+error/i,
  /\bError\s+code\s+52\d\b/i,
  /\bHTTP\s+451\b/i,
  /\bHTTP\s+405\b/i
];

function timeout(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === "function") timer.unref();
  });
}

function closeBrowserInBackground(browser) {
  if (!browser) return;
  Promise.race([
    browser.close(),
    timeout(BROWSER_CLOSE_TIMEOUT_MS)
  ]).catch(() => {});
}

function normalizeCandidateLimit(value) {
  if (value === undefined || value === null || String(value).trim() === "") return DEFAULT_CANDIDATE_LIMIT;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return MIN_CANDIDATE_LIMIT;
  return Math.min(MAX_CANDIDATE_LIMIT, Math.max(MIN_CANDIDATE_LIMIT, Math.floor(parsed)));
}

function searchQueryForNovel(query) {
  const title = String(query || "").trim();
  return title ? `"${title}" 小说 全文 目录` : "";
}

function uniqueValues(values) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function novelTitleVariants(query) {
  const title = String(query || "").trim();
  const variants = [title];
  const swaps = [
    ["末世", "末日"],
    ["末日", "末世"]
  ];

  for (const [from, to] of swaps) {
    if (title.includes(from)) variants.push(title.replaceAll(from, to));
  }

  return uniqueValues(variants);
}

function searchQueryVariantsForNovel(query) {
  const variants = [];
  for (const title of novelTitleVariants(query)) {
    variants.push(`"${title}" 小说 全文 目录`);
    variants.push(`${title} 小说 最新章节 目录`);
    variants.push(`${title} 全文阅读`);
    variants.push(title);
  }
  return uniqueValues(variants);
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/&quot;/g, "\"")
    .replace(/&#34;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)));
}

function stripTags(value) {
  return decodeHtml(String(value || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function tryDecodeURIComponent(value) {
  const text = String(value || "");
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

function stripAnsi(value) {
  return String(value || "").replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
}

function friendlySearchError(error) {
  const message = stripAnsi(error && error.message ? error.message : error);
  if (/ERR_CONNECTION_CLOSED/i.test(message)) {
    return "站点主动断开连接，可能限制移动站或自动浏览器访问。";
  }
  if (/ERR_CONNECTION_RESET/i.test(message)) {
    return "站点重置了连接，可能存在访问频率限制或临时网络问题。";
  }
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(message)) {
    return "域名无法解析，站点可能暂时不可访问。";
  }
  if (/Timeout|timed out|超时/i.test(message)) {
    return "访问超时，站点响应过慢或限制了访问。";
  }
  return message;
}

function normalizeForMatch(value) {
  const decoded = tryDecodeURIComponent(decodeHtml(String(value || "")));
  return decoded
    .toLowerCase()
    .replace(/[^\da-z\u4e00-\u9fff]+/gi, "");
}

function candidateRelevanceScore(query, ...values) {
  const needle = normalizeForMatch(query);
  const haystack = normalizeForMatch(values.filter(Boolean).join(" "));
  if (!needle || !haystack) return 0;
  if (haystack.includes(needle)) return 100;

  const chars = [...new Set([...needle])];
  const charHits = chars.filter((char) => haystack.includes(char)).length;
  const charRatio = chars.length ? charHits / chars.length : 0;

  const fragments = [];
  for (let index = 0; index < needle.length - 1; index += 1) {
    fragments.push(needle.slice(index, index + 2));
  }
  const fragmentHits = fragments.filter((fragment) => haystack.includes(fragment)).length;
  const fragmentRatio = fragments.length ? fragmentHits / fragments.length : charRatio;

  return Math.round(charRatio * 45 + fragmentRatio * 55);
}

function hasNovelSignals(...values) {
  return values.some((value) => NOVEL_SIGNAL_PATTERN.test(String(value || "")));
}

function candidateNovelScore(candidate, url) {
  const host = siteForUrl(url || candidate && candidate.url || "").toLowerCase();
  const pathText = (() => {
    try {
      const parsed = new URL(url || candidate && candidate.url || "");
      return `${parsed.hostname} ${parsed.pathname}`;
    } catch {
      return String(url || candidate && candidate.url || "");
    }
  })();
  const text = [
    candidate && candidate.sourceTitle,
    candidate && candidate.sourceSnippet,
    pathText
  ].filter(Boolean).join(" ");

  let score = 0;
  if (SEARCH_NOVEL_SIGNAL_PATTERN.test(text)) score += 25;
  if (/小说|最新章节|全文|目录|正文|免费阅读|在线阅读|笔趣|起点|纵横|晋江|红袖|潇湘|书旗|QQ阅读|阅文|中文网|书城/i.test(text)) score += 30;
  if (/\/(book|chapter|read|novel|bqx|biqu|txt|xs[_-]?\d*)/i.test(pathText)) score += 20;
  if (/\.(?:com|net|org)\/(?:book|chapter|read|novel|bqx|biqu|txt|xs)/i.test(pathText)) score += 10;
  if (/qidian\.com|book\.qq\.com|chuangshi\.qq\.com|readnovel\.com|hongxiu\.com|xxsy\.net|shuqi\.com|zongheng\.com|jjwxc\.net|biqu|bige|69shu|uukanshu|piaotian/i.test(host)) score += 35;

  if (NON_NOVEL_SEARCH_PATTERN.test(text)) score -= 55;
  if (/v\.qq\.com|tv\.sohu\.com|youku\.com|iqiyi\.com|bilibili\.com|pvp\.wanmei\.com|wm\.4games\.com|pwrd\.com/i.test(host)) score -= 45;

  return score;
}

function blockedPageReasonFromText(text, status = 0) {
  const sample = String(text || "");
  if (!sample) {
    return LIMITED_STATUS_CODES.has(status) ? `检测到 HTTP ${status} 访问限制。` : "";
  }
  if (BLOCKED_PAGE_PATTERNS.some((pattern) => pattern.test(sample))) {
    if (/not\s+available\s+in\s+your\s+country|来源国家|拦截原因/i.test(sample)) {
      return "站点按地区或来源限制访问。";
    }
    if (/520|Web\s+server\s+is\s+returning\s+an\s+unknown\s+error/i.test(sample)) {
      return "站点返回 Cloudflare 520 错误页。";
    }
    if (/405\s+Method\s+Not\s+Allowed|Method\s+Not\s+Allowed/i.test(sample)) {
      return "站点返回 405 访问拦截页。";
    }
    return "站点返回访问限制页。";
  }
  if (LIMITED_STATUS_CODES.has(status) && !hasNovelSignals(sample)) {
    return `检测到 HTTP ${status} 访问限制。`;
  }
  return "";
}

async function detectBlockedPage(page, status = 0) {
  const title = await page.title().catch(() => "");
  const body = await page.locator("body").innerText({ timeout: 1500 }).catch(() => "");
  return blockedPageReasonFromText(`${title}\n${body.slice(0, 2000)}`, status);
}

function limitedSearchNote(error) {
  const message = friendlySearchError(error).replace(/[。.\s]*$/, "");
  return `${message || "受限/需验证"}，未参与高排名。`;
}

function siteForUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function normalizeUrlForDedupe(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|spm|from|src|source|ref)/i.test(key)) parsed.searchParams.delete(key);
    }
    parsed.pathname = parsed.pathname.replace(/\/+$/g, "") || "/";
    return `${parsed.hostname.replace(/^www\./i, "").toLowerCase()}${parsed.pathname}${parsed.search}`;
  } catch {
    return "";
  }
}

function normalizeCandidateUrlForKnownSites(url) {
  return normalizeJjwxcBookUrl(url) || url;
}

function looksLikeSearchNoise(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
    return [
      "bing.com",
      "microsoft.com",
      "google.com",
      "baidu.com",
      "duckduckgo.com",
      "yahoo.com"
    ].some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
  } catch {
    return true;
  }
}

function decodeBase64Url(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return Buffer.from(padded, "base64").toString("utf8");
}

function decodeBingRedirectUrl(href) {
  try {
    const parsed = new URL(href, "https://www.bing.com");
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    if (host !== "bing.com") return href;
    const raw = parsed.searchParams.get("u");
    if (!raw) return href;
    if (/^https?:\/\//i.test(raw)) return tryDecodeURIComponent(raw);
    const encoded = raw.startsWith("a1") ? raw.slice(2) : raw;
    const decoded = decodeBase64Url(encoded);
    return /^https?:\/\//i.test(decoded) ? decoded : href;
  } catch {
    return href;
  }
}

function decodeDuckDuckGoRedirectUrl(href) {
  try {
    const parsed = new URL(href, "https://duckduckgo.com");
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    if (host !== "duckduckgo.com") return href;
    const redirected = parsed.searchParams.get("uddg");
    if (redirected) return tryDecodeURIComponent(redirected);
    return parsed.href;
  } catch {
    return href;
  }
}

function decodeGoogleRedirectUrl(href) {
  try {
    const parsed = new URL(href, "https://www.google.com");
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    if (host !== "google.com" && !host.endsWith(".google.com")) return href;
    const redirected = parsed.searchParams.get("q") || parsed.searchParams.get("url");
    if (redirected && /^https?:\/\//i.test(redirected)) return tryDecodeURIComponent(redirected);
    return parsed.href;
  } catch {
    return href;
  }
}

function decodeSearchRedirectUrl(href) {
  const raw = String(href || "").trim();
  const bingDecoded = decodeBingRedirectUrl(raw);
  const duckDecoded = decodeDuckDuckGoRedirectUrl(bingDecoded);
  return decodeGoogleRedirectUrl(duckDecoded);
}

function createDedupeStats(rawCount) {
  return {
    raw: rawCount,
    kept: 0,
    duplicate: 0,
    lowRelevance: 0,
    nonHttp: 0,
    searchNoise: 0
  };
}

function describeDedupeStats(stats) {
  if (!stats) return "";
  return `原始 ${stats.raw}，保留 ${stats.kept}，重复 ${stats.duplicate}，低相关 ${stats.lowRelevance}，搜索跳转/噪声 ${stats.searchNoise}，无效链接 ${stats.nonHttp}`;
}

function dedupeCandidates(candidates, limit, query = "", stats = null) {
  const seen = new Set();
  const result = [];
  for (const candidate of candidates) {
    const decodedUrl = decodeSearchRedirectUrl(candidate.url || "");
    const url = normalizeCandidateUrlForKnownSites(decodedUrl);
    if (!/^https?:\/\//i.test(url)) {
      if (stats) stats.nonHttp += 1;
      continue;
    }
    if (looksLikeSearchNoise(url)) {
      if (stats) stats.searchNoise += 1;
      continue;
    }
    const relevanceScore = query
      ? candidateRelevanceScore(query, candidate.sourceTitle, candidate.sourceSnippet, decodedUrl, url)
      : 100;
    if (query && relevanceScore < MIN_CANDIDATE_RELEVANCE_SCORE) {
      if (stats) stats.lowRelevance += 1;
      continue;
    }
    const novelScore = candidateNovelScore(candidate, url);
    if (query && novelScore < MIN_CANDIDATE_NOVEL_SCORE) {
      if (stats) stats.lowRelevance += 1;
      continue;
    }
    const key = normalizeUrlForDedupe(url);
    if (!key || seen.has(key)) {
      if (stats) stats.duplicate += 1;
      continue;
    }
    seen.add(key);
    result.push({
      url,
      site: siteForUrl(url),
      sourceTitle: candidate.sourceTitle || "",
      sourceSnippet: candidate.sourceSnippet || "",
      relevanceScore,
      novelScore
    });
    if (stats) stats.kept += 1;
    if (result.length >= limit) break;
  }
  return result;
}

async function fetchText(url, options = {}) {
  const { timeoutMs = SEARCH_FETCH_TIMEOUT_MS, ...fetchOptions } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const response = await fetch(url, {
    ...fetchOptions,
    signal: controller.signal,
    headers: {
      "User-Agent": SEARCH_USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      ...(fetchOptions.headers || {})
    }
  }).finally(() => clearTimeout(timer));
  if (!response.ok) {
    throw new Error(`搜索请求失败：HTTP ${response.status}`);
  }
  return response.text();
}

function parseBingHtmlResults(html) {
  const blocks = String(html || "").match(/<li[^>]+class="[^"]*\bb_algo\b[^"]*"[\s\S]*?<\/li>/gi) || [];
  const candidates = [];

  for (const block of blocks) {
    const link = block.match(/<h2[^>]*>[\s\S]*?<a[^>]+href=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/i)
      || block.match(/<a[^>]+href=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const snippet = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    candidates.push({
      url: decodeHtml(link[2]),
      sourceTitle: stripTags(link[3]),
      sourceSnippet: snippet ? stripTags(snippet[1]) : ""
    });
  }

  return candidates;
}

async function searchWithBing(query, desiredCount, onEvent = () => {}) {
  const targetCount = Math.min(MAX_SEARCH_RESULTS, Math.max(desiredCount, DEFAULT_CANDIDATE_LIMIT));
  const results = [];

  for (const variant of searchQueryVariantsForNovel(query)) {
    if (results.length >= targetCount) break;
    onEvent({ type: "status", message: `Bing 搜索关键词：${variant}` });
    const params = new URLSearchParams({
      q: variant,
      count: "10",
      mkt: "zh-CN",
      setlang: "zh-CN"
    });
    const html = await fetchText(`https://www.bing.com/search?${params.toString()}`, {
      timeoutMs: SEARCH_PAGE_TIMEOUT_MS
    }).catch(() => "");
    results.push(...parseBingHtmlResults(html));
  }

  return results;
}

function parseDuckDuckGoHtmlResults(html) {
  const blocks = String(html || "").match(/<div[^>]+class="[^"]*\bresult\b[^"]*"[\s\S]*?(?=<div[^>]+class="[^"]*\bresult\b|<\/body>|$)/gi) || [];
  const candidates = [];

  for (const block of blocks) {
    const link = block.match(/<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]+href=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/i)
      || block.match(/<a[^>]+href=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const snippet = block.match(/<a[^>]+class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
      || block.match(/<div[^>]+class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    candidates.push({
      url: decodeDuckDuckGoRedirectUrl(decodeHtml(link[2])),
      sourceTitle: stripTags(link[3]),
      sourceSnippet: snippet ? stripTags(snippet[1]) : ""
    });
  }

  return candidates;
}

async function searchWithDuckDuckGo(query, desiredCount) {
  const targetCount = Math.min(MAX_SEARCH_RESULTS, Math.max(desiredCount, DEFAULT_CANDIDATE_LIMIT));
  const results = [];

  for (const variant of searchQueryVariantsForNovel(query)) {
    if (results.length >= targetCount) break;
    const params = new URLSearchParams({
      q: variant,
      kl: "cn-zh"
    });
    const html = await fetchText(`https://duckduckgo.com/html/?${params.toString()}`, {
      timeoutMs: SEARCH_PAGE_TIMEOUT_MS
    }).catch(() => "");
    results.push(...parseDuckDuckGoHtmlResults(html));
  }

  return results;
}

async function isSearchVerificationPage(page) {
  const text = await page.evaluate(() => document.body ? document.body.innerText : "").catch(() => "");
  return /最后一步|请解决以下难题|captcha|verify you are human|solve.*puzzle/i.test(text);
}

async function searchWithBrowserFallback({ browser, query, desiredCount, onEvent = () => {} }) {
  const targetCount = Math.min(MAX_SEARCH_RESULTS, Math.max(desiredCount, DEFAULT_CANDIDATE_LIMIT));
  const results = [];
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    locale: "zh-CN",
    userAgent: SEARCH_USER_AGENT
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);

  try {
    for (const variant of searchQueryVariantsForNovel(query)) {
      if (results.length >= targetCount) break;
      onEvent({ type: "status", message: `Edge 搜索关键词：${variant}` });

      const bingParams = new URLSearchParams({
        q: variant,
        count: "10",
        mkt: "zh-CN",
        setlang: "zh-CN"
      });
      await page.goto(`https://www.bing.com/search?${bingParams.toString()}`, {
        waitUntil: "domcontentloaded",
        timeout: SEARCH_PAGE_TIMEOUT_MS
      }).catch(() => null);
      await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
      if (await isSearchVerificationPage(page)) {
        onEvent({ type: "status", message: "Bing 自动浏览器搜索触发验证页，无法从页面提取结果。" });
      } else {
        results.push(...await page.$$eval("li.b_algo", (nodes) => nodes.map((node) => {
          const link = node.querySelector("h2 a") || node.querySelector("a[href]");
          const snippet = node.querySelector("p");
          return {
            url: link ? link.href : "",
            sourceTitle: link ? link.textContent.trim() : "",
            sourceSnippet: snippet ? snippet.textContent.trim() : ""
          };
        })).catch(() => []));
      }

      if (results.length >= targetCount) break;

      const duckParams = new URLSearchParams({
        q: variant,
        kl: "cn-zh"
      });
      await page.goto(`https://duckduckgo.com/html/?${duckParams.toString()}`, {
        waitUntil: "domcontentloaded",
        timeout: SEARCH_PAGE_TIMEOUT_MS
      }).catch(() => null);
      await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
      results.push(...await page.$$eval(".result", (nodes) => nodes.map((node) => {
        const link = node.querySelector(".result__a") || node.querySelector("a[href]");
        const snippet = node.querySelector(".result__snippet");
        return {
          url: link ? link.href : "",
          sourceTitle: link ? link.textContent.trim() : "",
          sourceSnippet: snippet ? snippet.textContent.trim() : ""
        };
      })).catch(() => []));
    }
  } finally {
    await context.close().catch(() => {});
  }

  return results;
}

function titleMatchScore(query, ...values) {
  const needle = String(query || "").replace(/\s+/g, "").toLowerCase();
  if (!needle) return 0;
  let best = 0;
  for (const value of values) {
    const haystack = String(value || "").replace(/\s+/g, "").toLowerCase();
    if (!haystack) continue;
    if (haystack === needle) best = Math.max(best, 100);
    else if (haystack.includes(needle)) best = Math.max(best, 80);
    else if (needle.includes(haystack)) best = Math.max(best, 40);
  }
  return best;
}

function strongTitleMatchScore(query, ...values) {
  const needle = normalizeForMatch(query);
  if (!needle) return 0;
  let best = 0;
  for (const value of values) {
    const haystack = normalizeForMatch(value);
    if (!haystack) continue;
    if (haystack === needle) best = Math.max(best, 100);
    else if (haystack.includes(needle)) best = Math.max(best, 90);
    else if (
      needle.includes(haystack)
      && haystack.length >= Math.max(4, Math.ceil(needle.length * 0.85))
    ) {
      best = Math.max(best, 80);
    }
  }
  return best;
}

function searchBackedTitleMatchScore({ query, bookTitle, candidate, listedChapterCount, resultUrl }) {
  const parsedTitleScore = strongTitleMatchScore(query, bookTitle);
  const sourceTitleScore = strongTitleMatchScore(query, candidate && candidate.sourceTitle);
  if (parsedTitleScore >= MIN_RESULT_TITLE_MATCH_SCORE) return parsedTitleScore;

  const sourceRelevanceScore = candidate && candidate.relevanceScore
    || candidateRelevanceScore(
      query,
      candidate && candidate.sourceTitle,
      candidate && candidate.sourceSnippet,
      candidate && candidate.url
    );
  const hasSearchBackedNovelSignal = listedChapterCount > 0
    || hasNovelSignals(bookTitle, candidate && candidate.sourceTitle, candidate && candidate.sourceSnippet, resultUrl);

  if (
    sourceTitleScore >= MIN_RESULT_TITLE_MATCH_SCORE
    && sourceRelevanceScore >= MIN_CANDIDATE_RELEVANCE_SCORE
    && hasSearchBackedNovelSignal
  ) {
    return sourceTitleScore;
  }

  return parsedTitleScore;
}

function resultTitleForCandidate(query, bookTitle, candidate, strongTitleScore) {
  const cleanQuery = String(query || "").trim();
  const normalizedQuery = normalizeForMatch(cleanQuery);
  const normalizedBookTitle = normalizeForMatch(bookTitle);
  const normalizedSourceTitle = normalizeForMatch(candidate && candidate.sourceTitle);
  const parsedTitleScore = strongTitleMatchScore(query, bookTitle);
  if (parsedTitleScore >= MIN_RESULT_TITLE_MATCH_SCORE && normalizedBookTitle === normalizedQuery) {
    return bookTitle;
  }
  if (
    cleanQuery
    && strongTitleScore >= MIN_RESULT_TITLE_MATCH_SCORE
    && normalizedQuery
    && (
      normalizedBookTitle.includes(normalizedQuery)
      || normalizedSourceTitle.includes(normalizedQuery)
    )
  ) {
    return cleanQuery;
  }
  if (strongTitleScore >= MIN_RESULT_TITLE_MATCH_SCORE) {
    return cleanQuery || (candidate && candidate.sourceTitle) || bookTitle || "";
  }
  return bookTitle || (candidate && candidate.sourceTitle) || "";
}

function extractAdvertisedChapterCount(...values) {
  const text = values.map((value) => String(value || "")).filter(Boolean).join("\n");
  if (!text) return 0;

  const counts = [];
  const patterns = [
    /目录\s*[（(]\s*(\d{1,5})\s*章\s*[）)]/gi,
    /目录\s*[·:：]?\s*共\s*(\d{1,5})\s*章/gi,
    /共\s*(\d{1,5})\s*章/gi,
    /已更新\s*(\d{1,5})\s*章/gi,
    /全书共\s*(\d{1,5})\s*章/gi,
    /(\d{1,5})\s*章\s*(?:完结|连载|已完结|目录)/gi
  ];

  for (const pattern of patterns) {
    let match = pattern.exec(text);
    while (match) {
      const count = Number(match[1]);
      if (Number.isInteger(count) && count > 0 && count <= 20000) counts.push(count);
      match = pattern.exec(text);
    }
  }

  return counts.length ? Math.max(...counts) : 0;
}

function resolveListedChapterCount(parsedChapterCount, fallbackChapterCount = 0, advertisedChapterCount = 0) {
  const observedCount = Math.max(parsedChapterCount || 0, fallbackChapterCount || 0);
  const advertisedCount = advertisedChapterCount || 0;
  if (advertisedCount > 0) {
    if (!observedCount) return advertisedCount;
    if (advertisedCount >= observedCount || observedCount <= Math.ceil(advertisedCount * 1.05)) {
      return advertisedCount;
    }
  }
  return Math.max(observedCount, advertisedCount);
}

function maxChapterOrderCount(chapters) {
  if (!Array.isArray(chapters)) return 0;
  const orders = chapters
    .map((chapter) => chapterOrderValue(chapter && chapter.title))
    .filter((order) => Number.isInteger(order) && order > 0);
  return orders.length ? Math.max(...orders) : 0;
}

function sortSnapshotChapters(chapters) {
  if (!Array.isArray(chapters)) return [];
  const withOrder = chapters.map((chapter, originalIndex) => ({
    chapter,
    originalIndex,
    order: chapterOrderValue(chapter && chapter.title)
  }));
  const orderedCount = withOrder.filter((item) => Number.isInteger(item.order)).length;
  if (orderedCount < 2) return chapters;

  return withOrder
    .sort((a, b) => {
      if (!Number.isInteger(a.order) && !Number.isInteger(b.order)) return a.originalIndex - b.originalIndex;
      if (!Number.isInteger(a.order)) return 1;
      if (!Number.isInteger(b.order)) return -1;
      return a.order - b.order || a.originalIndex - b.originalIndex;
    })
    .map((item, index) => ({
      ...item.chapter,
      index
    }));
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function compactChapterText(value) {
  return String(value || "").replace(/\s+/g, "");
}

function chapterContentStats(content) {
  const text = String(content || "");
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const compact = compactChapterText(text);
  return {
    length: compact.length,
    paragraphCount: lines.filter((line) => compactChapterText(line).length >= 40).length,
    cjkCount: (compact.match(/[\u4e00-\u9fff]/g) || []).length,
    punctuationCount: (text.match(/[。！？；，、,.!?;:]/g) || []).length
  };
}

function classifyChapterContent({ content, bodyText = "" }) {
  const stats = chapterContentStats(content);
  const combinedText = `${content || ""}\n${bodyText || ""}`;
  const hasPaywallSignal = PAYWALL_OR_TRIAL_PATTERN.test(combinedText);

  if (!stats.length) {
    return {
      valid: false,
      limited: hasPaywallSignal,
      length: 0,
      reason: hasPaywallSignal ? "章节页显示登录、VIP 或付费提示，没有抓到完整正文。" : "章节页未抓到正文。"
    };
  }

  if (hasPaywallSignal && stats.length < MIN_FULL_CHAPTER_TEXT_LENGTH * 2) {
    return {
      valid: false,
      limited: true,
      length: stats.length,
      reason: "章节正文像试看片段，页面包含 VIP、付费或登录提示。"
    };
  }

  if (stats.length < MIN_FULL_CHAPTER_TEXT_LENGTH) {
    return {
      valid: false,
      limited: hasPaywallSignal,
      length: stats.length,
      reason: `章节正文过短（${stats.length} 字），疑似试读、摘要或解析片段。`
    };
  }

  const hasNovelStructure = stats.paragraphCount >= 2
    || stats.punctuationCount >= 8
    || stats.cjkCount >= MIN_FULL_CHAPTER_TEXT_LENGTH - 50;
  if (!hasNovelStructure) {
    return {
      valid: false,
      limited: hasPaywallSignal,
      length: stats.length,
      reason: "章节正文结构不像完整小说正文。"
    };
  }

  return {
    valid: true,
    limited: false,
    length: stats.length,
    reason: ""
  };
}

async function extractValidationContent(page) {
  return page.evaluate((selectors) => {
    const compact = (value) => String(value || "").replace(/\s+/g, "");
    const scoreText = (node, selector) => {
      const text = (node.innerText || node.textContent || "").trim();
      const length = compact(text).length;
      if (!length) return null;
      const linkTextLength = Array.from(node.querySelectorAll("a"))
        .map((link) => compact(link.innerText || link.textContent || ""))
        .join("").length;
      const linkRatio = length ? linkTextLength / length : 1;
      const paragraphCount = text.split(/\n+/).filter((line) => compact(line).length >= 40).length;
      const punctuationCount = (text.match(/[。！？；，、,.!?;:]/g) || []).length;
      const selectorBonus = selector === "body" ? 0 : 300;
      const score = length + paragraphCount * 120 + punctuationCount * 12 + selectorBonus - linkTextLength * 2;
      return { text, length, linkRatio, score, selector };
    };

    const candidates = [];
    for (const selector of selectors) {
      for (const node of Array.from(document.querySelectorAll(selector)).slice(0, 8)) {
        const scored = scoreText(node, selector);
        if (scored) candidates.push(scored);
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const best = candidates.find((item) => item.selector !== "body" || item.linkRatio < 0.45)
      || candidates.find((item) => item.linkRatio < 0.6)
      || candidates[0];
    return best ? best.text : "";
  }, VALIDATION_CONTENT_SELECTORS).catch(() => "");
}

function uniqueIndexes(indexes, length) {
  const seen = new Set();
  return indexes
    .map((index) => Math.floor(Number(index)))
    .filter((index) => Number.isFinite(index) && index >= 0 && index < length)
    .filter((index) => {
      if (seen.has(index)) return false;
      seen.add(index);
      return true;
    });
}

function validationHasTime(deadline) {
  return !deadline || Date.now() + 800 < deadline;
}

function checkedValidCount(checks) {
  return [...checks.values()].filter((item) => item && item.valid).length;
}

function checkedHasTimeout(checks) {
  return [...checks.values()].some((item) => item && item.timedOut);
}

function checkedHasLimited(checks) {
  return [...checks.values()].some((item) => item && item.limited);
}

async function validateChapterAt({ crawler, context, parser, chapter, deadline }) {
  if (chapter.status === "done" && hasMeaningfulChapterContent(chapter.content)) {
    return {
      index: chapter.index,
      title: chapter.title,
      ...classifyChapterContent({ content: chapter.content })
    };
  }

  if (!validationHasTime(deadline)) {
    return {
      index: chapter.index,
      title: chapter.title,
      valid: false,
      limited: false,
      timedOut: true,
      length: 0,
      reason: "章节抽检时间不足，未继续打开。"
    };
  }

  const page = await context.newPage();
  page.setDefaultTimeout(Math.min(8000, Math.max(1500, deadline ? deadline - Date.now() : CHAPTER_VALIDATION_TIMEOUT_MS)));
  const copy = {
    ...chapter,
    pageUrls: [],
    content: "",
    status: "pending",
    error: ""
  };

  try {
    const availableMs = Math.max(1, Math.min(CHAPTER_VALIDATION_TIMEOUT_MS, deadline ? deadline - Date.now() : CHAPTER_VALIDATION_TIMEOUT_MS));
    if (!chapter.url) {
      return {
        index: chapter.index,
        title: chapter.title,
        valid: false,
        limited: false,
        length: 0,
        reason: "章节没有可打开的链接。"
      };
    }

    const gotoState = await Promise.race([
      page.goto(chapter.url, { waitUntil: "domcontentloaded", timeout: availableMs }).then(
        (response) => ({ kind: "ok", status: response ? response.status() : 0 }),
        (error) => ({ kind: "error", error })
      ),
      timeout(availableMs).then(() => ({ kind: "timeout" }))
    ]);
    if (gotoState.kind === "timeout") {
      return {
        index: chapter.index,
        title: chapter.title,
        valid: false,
        limited: false,
        timedOut: true,
        length: 0,
        reason: "章节页打开超时。"
      };
    }

    await page.waitForLoadState("networkidle", { timeout: 800 }).catch(() => {});
    const quickBodyText = await page.locator("body").innerText({ timeout: 500 }).catch(() => "");
    const blockedReason = gotoState.kind === "ok"
      ? await detectBlockedPage(page, gotoState.status).catch(() => "")
      : "";
    const verificationError = await crawler.assertNotVerificationPage(page).then(() => null, (error) => error);
    if (isVerificationRequiredError(verificationError)) {
      return {
        index: chapter.index,
        title: chapter.title,
        valid: false,
        limited: true,
        length: 0,
        reason: limitedSearchNote(verificationError)
      };
    }

    const quickContent = await extractValidationContent(page);
    const quickClassified = classifyChapterContent({ content: quickContent, bodyText: quickBodyText });
    if (quickClassified.valid || quickClassified.length || quickClassified.limited || blockedReason) {
      return {
        index: chapter.index,
        title: chapter.title,
        ...quickClassified,
        limited: quickClassified.limited || Boolean(blockedReason),
        reason: blockedReason && !quickClassified.valid
          ? `${blockedReason} ${quickClassified.reason || "章节正文不可用。"}`
          : quickClassified.reason
      };
    }

    if (!validationHasTime(deadline)) {
      return {
        index: chapter.index,
        title: chapter.title,
        valid: false,
        limited: false,
        timedOut: true,
        length: 0,
        reason: "章节轻量抽检未抓到正文，剩余时间不足。"
      };
    }

    const fallbackMs = Math.max(1, Math.min(CHAPTER_VALIDATION_TIMEOUT_MS, deadline ? deadline - Date.now() : CHAPTER_VALIDATION_TIMEOUT_MS));
    const fetchPromise = crawler.fetchChapter(page, parser, copy, 0, `search-${(chapter.index || 0) + 1}`).then(
      () => ({ kind: "ok" }),
      (error) => ({ kind: "error", error })
    );
    fetchPromise.catch(() => {});

    const state = await Promise.race([
      fetchPromise,
      timeout(fallbackMs).then(() => ({ kind: "timeout" }))
    ]);
    const bodyText = await page.locator("body").innerText({ timeout: 500 }).catch(() => "");

    if (state.kind === "timeout") {
      return {
        index: chapter.index,
        title: chapter.title,
        valid: false,
        limited: PAYWALL_OR_TRIAL_PATTERN.test(bodyText),
        timedOut: true,
        length: compactChapterText(copy.content).length,
        reason: "章节页打开或解析超时。"
      };
    }

    const classified = classifyChapterContent({ content: copy.content, bodyText });
    if (state.kind === "ok") {
      return {
        index: chapter.index,
        title: copy.title || chapter.title,
        ...classified
      };
    }

    if (isVerificationRequiredError(state.error)) {
      return {
        index: chapter.index,
        title: chapter.title,
        valid: false,
        limited: true,
        length: classified.length,
        reason: limitedSearchNote(state.error)
      };
    }

    if (classified.length || classified.reason) {
      return {
        index: chapter.index,
        title: chapter.title,
        ...classified
      };
    }

    return {
      index: chapter.index,
      title: chapter.title,
      valid: false,
      limited: false,
      length: 0,
      reason: friendlySearchError(state.error)
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function estimateValidChapterCount({ crawler, context, parser, book }) {
  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  const listedChapterCount = chapters.length;
  const deadline = Date.now() + CANDIDATE_VALIDATION_TIMEOUT_MS;
  const checks = new Map();

  const check = async (index) => {
    if (checks.has(index)) return checks.get(index);
    const result = await validateChapterAt({ crawler, context, parser, chapter: chapters[index], deadline });
    checks.set(index, result);
    return result;
  };

  const partialResult = (note) => ({
    validChapterCount: checkedValidCount(checks),
    validationStatus: checkedHasLimited(checks) ? "limited" : "partial",
    note
  });

  if (listedChapterCount === 0) {
    return { validChapterCount: 0, validationStatus: "partial", note: "未识别到目录章节。" };
  }

  let first = await check(0);
  let shortOpeningNote = "";
  if (!first.valid && !first.limited && listedChapterCount > 1) {
    for (const fallbackIndex of uniqueIndexes([1, 2, 3], listedChapterCount)) {
      if (!validationHasTime(deadline)) break;
      const fallback = await check(fallbackIndex);
      if (fallback.valid && (first.length || 0) >= 120) {
        first = {
          ...first,
          valid: true,
          shortAccepted: true
        };
        checks.set(0, first);
        shortOpeningNote = `首章较短（${first.length || 0} 字），但后续章节正文完整；`;
        break;
      }
    }
  }

  if (!first.valid) {
    return {
      validChapterCount: 0,
      validationStatus: first.limited ? "limited" : "partial",
      note: `目录可见，但首章没有完整正文：${first.reason || "正文不可用"}`
    };
  }

  if (listedChapterCount === 1) {
    return { validChapterCount: 1, validationStatus: "ok", note: "" };
  }

  const lastIndex = listedChapterCount - 1;
  const last = await check(lastIndex);
  if (last.timedOut) {
    return partialResult("首章已验证，但末章抽检超时，未按目录数计入有效章节。");
  }

  if (last.valid) {
    const sampleIndexes = uniqueIndexes([
      Math.floor(listedChapterCount / 2),
      Math.floor(listedChapterCount / 3),
      Math.floor((listedChapterCount * 2) / 3)
    ], listedChapterCount).filter((index) => index !== 0 && index !== lastIndex);

    for (const index of sampleIndexes) {
      if (!validationHasTime(deadline)) {
        return partialResult("首尾章节可读，但中间章节抽检时间不足，未按目录数计入有效章节。");
      }
      const sample = await check(index);
      if (!sample.valid) {
        return partialResult(`首尾可读，但第 ${index + 1} 章不完整：${sample.reason || "正文不可用"}`);
      }
    }

    return {
      validChapterCount: listedChapterCount,
      validationStatus: "boundary",
      note: `${shortOpeningNote}已打开首章、末章和中间抽样章节，正文都像完整章节，按连续目录判定有效。`
    };
  }

  let low = 0;
  let high = lastIndex;
  while (high - low > 1) {
    if (!validationHasTime(deadline)) {
      return partialResult("章节边界校验超时，未按目录数计入有效章节。");
    }
    const mid = Math.floor((low + high) / 2);
    const midResult = await check(mid);
    if (midResult.valid) low = mid;
    else high = mid;
  }

  const boundaryIndexes = uniqueIndexes([low - 1, low, low + 1, high, high + 1, lastIndex], listedChapterCount);
  for (const index of boundaryIndexes) {
    if (!validationHasTime(deadline)) {
      return partialResult("章节边界复核超时，未按目录数计入有效章节。");
    }
    await check(index);
  }

  const lowResult = checks.get(low);
  const nextResult = checks.get(low + 1);
  const tailResult = checks.get(lastIndex);
  if (checkedHasTimeout(checks)) {
    return partialResult("章节抽检存在超时，未按目录数计入有效章节。");
  }
  if (lowResult && lowResult.valid && nextResult && !nextResult.valid && tailResult && !tailResult.valid) {
    return {
      validChapterCount: low + 1,
      validationStatus: nextResult.limited || tailResult.limited ? "limited" : "boundary",
      note: `已用二分法定位正文边界：前 ${low + 1} 章像完整正文，后续章节疑似受限、试看或解析失败。`
    };
  }

  return partialResult("章节可读状态不连续，无法快速推断真实有效章节数。");
}

async function estimateValidChapterCountWithinTimeout(args) {
  const validationPromise = estimateValidChapterCount(args);
  validationPromise.catch(() => {});
  return Promise.race([
    validationPromise.then(
      (validation) => ({ kind: "ok", validation }),
      (error) => ({ kind: "error", error })
    ),
    timeout(CANDIDATE_VALIDATION_TIMEOUT_MS).then(() => ({ kind: "timeout" }))
  ]);
}

function fallbackValidationFromParsedBook({ listedChapterCount, note }) {
  return {
    validChapterCount: 0,
    validationStatus: "partial",
    note: note || (listedChapterCount > 0
      ? "目录已识别，但正文没有完成校验，未计入有效章节。"
      : "未识别到可校验章节。")
  };
}

async function parseBookWithinTimeout({ parser, page, sourceUrl }) {
  const parsePromise = parser.parseBook(page, sourceUrl);
  parsePromise.catch(() => {});
  return Promise.race([
    parsePromise.then(
      (book) => ({ kind: "ok", book }),
      (error) => ({ kind: "error", error })
    ),
    timeout(CANDIDATE_PARSE_TIMEOUT_MS).then(() => ({ kind: "timeout" }))
  ]);
}

async function quickCatalogSnapshot(page, sourceUrl, parserId) {
  const snapshot = await page.evaluate((chapterLimit) => {
    const chapterUnitCodes = new Set([0x7ae0, 0x8282, 0x56de, 0x5377, 0x96c6, 0x90e8, 0x7bc7]);
    const isQuickChapterTitle = (value) => {
      const compact = String(value || "").replace(/\s+/g, "");
      if (/chapter\d+/i.test(compact)) return true;
      if (compact.charCodeAt(0) !== 0x7b2c) return false;
      return Array.from(compact.slice(0, 18)).some((char) => chapterUnitCodes.has(char.charCodeAt(0)));
    };
    const titleNode = document.querySelector("h1, h2, .book-title, .bookname, .novel-title, .title");
    const title = (titleNode && titleNode.textContent || document.title || "").replace(/\s+/g, " ").trim();
    const pageText = (document.body && document.body.innerText || "").slice(0, 30000);
    const seen = new Set();
    const chapters = [];

    for (const link of Array.from(document.querySelectorAll("a[href]"))) {
      const text = (link.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 80 || !isQuickChapterTitle(text)) continue;
      let url = "";
      try {
        url = new URL(link.getAttribute("href"), location.href).href;
      } catch {
        continue;
      }
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      chapters.push({
        index: chapters.length,
        title: text,
        url,
        pageUrls: [],
        content: "",
        status: "pending",
        error: ""
      });
      if (chapters.length >= chapterLimit) break;
    }

    return { title, pageText, chapters };
  }, QUICK_CATALOG_CHAPTER_LIMIT).catch(() => null);

  if (!snapshot || !Array.isArray(snapshot.chapters) || snapshot.chapters.length < 5) return null;
  snapshot.chapters = sortSnapshotChapters(snapshot.chapters);

  if (snapshot.chapters.length < 100) {
    const catalogUrl = await page.evaluate(() => {
      const pattern = /查看所有章节|所有章节|全部章节|完整目录|章节目录|章节列表|目录列表|小说目录|更多章节|查看更多章节/i;
      for (const link of Array.from(document.querySelectorAll("a[href]"))) {
        const text = (link.textContent || "").replace(/\s+/g, " ").trim();
        if (!text || !pattern.test(text)) continue;
        const href = link.getAttribute("href");
        if (!href) continue;
        try {
          return new URL(href, location.href).href;
        } catch {
          return null;
        }
      }
      return null;
    }).catch(() => null);

      if (catalogUrl && catalogUrl !== sourceUrl) {
      try {
        await page.goto(catalogUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
        await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
        const catalogSnapshot = await page.evaluate((chapterLimit) => {
          const chapterUnitCodes = new Set([0x7ae0, 0x8282, 0x56de, 0x5377, 0x96c6, 0x90e8, 0x7bc7]);
          const isQuickChapterTitle = (value) => {
            const compact = String(value || "").replace(/\s+/g, "");
            if (/chapter\d+/i.test(compact)) return true;
            if (compact.charCodeAt(0) !== 0x7b2c) return false;
            return Array.from(compact.slice(0, 18)).some((char) => chapterUnitCodes.has(char.charCodeAt(0)));
          };
          const title = (document.querySelector("h1, h2, .book-title, .bookname, .novel-title, .title")?.textContent || document.title || "").replace(/\s+/g, " ").trim();
          const pageText = (document.body && document.body.innerText || "").slice(0, 30000);
          const seen = new Set();
          const chapters = [];

          for (const link of Array.from(document.querySelectorAll("a[href]"))) {
            const text = (link.textContent || "").replace(/\s+/g, " ").trim();
            if (!text || text.length > 80 || !isQuickChapterTitle(text)) continue;
            let url = "";
            try {
              url = new URL(link.getAttribute("href"), location.href).href;
            } catch {
              continue;
            }
            if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
            seen.add(url);
            chapters.push({
              index: chapters.length,
              title: text,
              url,
              pageUrls: [],
              content: "",
              status: "pending",
              error: ""
            });
            if (chapters.length >= chapterLimit) break;
          }

          return { title, pageText, chapters };
        }, QUICK_CATALOG_CHAPTER_LIMIT).catch(() => null);

        if (catalogSnapshot && Array.isArray(catalogSnapshot.chapters) && catalogSnapshot.chapters.length > snapshot.chapters.length) {
          snapshot.title = catalogSnapshot.title || snapshot.title;
          snapshot.pageText = catalogSnapshot.pageText || snapshot.pageText;
          snapshot.chapters = sortSnapshotChapters(catalogSnapshot.chapters);
          sourceUrl = catalogUrl;
        }
      } catch {
        // ignore catalog navigation failures and continue with current snapshot
      }
    }
  }

  return {
    title: snapshot.title || "Untitled novel",
    author: "",
    description: "",
    sourceUrl,
    parserId,
    listedChapterCount: resolveListedChapterCount(
      snapshot.chapters.length,
      maxChapterOrderCount(snapshot.chapters),
      extractAdvertisedChapterCount(snapshot.title, snapshot.pageText)
    ),
    chapters: snapshot.chapters
  };
}

async function visibleChapterSnapshot(page, sourceUrl, parserId) {
  const snapshot = await page.evaluate((chapterLimit) => {
    const chapterUnitCodes = new Set([0x7ae0, 0x8282, 0x56de, 0x5377, 0x96c6, 0x90e8, 0x7bc7]);
    const isQuickChapterTitle = (value) => {
      const compact = String(value || "").replace(/\s+/g, "");
      if (/chapter\d+/i.test(compact)) return true;
      if (compact.charCodeAt(0) !== 0x7b2c) return false;
      return Array.from(compact.slice(0, 18)).some((char) => chapterUnitCodes.has(char.charCodeAt(0)));
    };
    const titleNode = document.querySelector("h1, h2, .book-title, .bookname, .novel-title, .title");
    const title = (titleNode && titleNode.textContent || document.title || "").replace(/\s+/g, " ").trim();
    const pageText = (document.body && document.body.innerText || "").slice(0, 30000);
    const seen = new Set();
    const chapters = [];

    for (const link of Array.from(document.querySelectorAll("a[href]"))) {
      const text = (link.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 80 || !isQuickChapterTitle(text)) continue;
      let url = "";
      try {
        url = new URL(link.getAttribute("href"), location.href).href;
      } catch {
        continue;
      }
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      chapters.push({
        index: chapters.length,
        title: text,
        url,
        pageUrls: [],
        content: "",
        status: "pending",
        error: ""
      });
      if (chapters.length >= chapterLimit) break;
    }

    return { title, pageText, chapters };
  }, QUICK_CATALOG_CHAPTER_LIMIT).catch(() => null);

  if (!snapshot || !Array.isArray(snapshot.chapters) || snapshot.chapters.length < 5) return null;
  snapshot.chapters = sortSnapshotChapters(snapshot.chapters);

  return {
    title: snapshot.title || "Untitled novel",
    author: "",
    description: "",
    sourceUrl,
    parserId,
    listedChapterCount: resolveListedChapterCount(
      snapshot.chapters.length,
      maxChapterOrderCount(snapshot.chapters),
      extractAdvertisedChapterCount(snapshot.title, snapshot.pageText)
    ),
    chapters: snapshot.chapters
  };
}

async function inspectCandidate({ browser, candidate, query, appDataDir, testMode = false }) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    locale: "zh-CN",
    userAgent: SEARCH_USER_AGENT
  });
  const crawler = new NovelCrawler({
    appDataDir,
    downloadsDir: appDataDir,
    testMode
  });

  try {
    await crawler.prepareCrawlContext(context);
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const response = await page.goto(candidate.url, { waitUntil: "domcontentloaded", timeout: CANDIDATE_PAGE_TIMEOUT_MS });
    const status = response ? response.status() : 0;
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    const blockedReason = await detectBlockedPage(page, status);
    const pageTextForCount = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");

    const finalUrl = page.url() || candidate.url;
    const parser = getParser(finalUrl);
    let book = await quickCatalogSnapshot(page, finalUrl, parser.id || "generic");
    if (!book) {
      book = await visibleChapterSnapshot(page, finalUrl, parser.id || "generic");
    }
    if (!book) {
      const parsedState = await parseBookWithinTimeout({ parser, page, sourceUrl: finalUrl });
      if (parsedState.kind !== "ok") {
        const resultUrl = page.url() || finalUrl;
        const listedChapterCount = extractAdvertisedChapterCount(
          pageTextForCount,
          candidate.sourceTitle,
          candidate.sourceSnippet
        );
        const strongTitleScore = searchBackedTitleMatchScore({
          query,
          bookTitle: "",
          candidate,
          listedChapterCount,
          resultUrl
        });
        const parseNote = parsedState.kind === "timeout"
          ? "目录解析超时，已保留搜索结果供预览。"
          : `${friendlySearchError(parsedState.error)}。已保留搜索结果供预览。`;
        const note = blockedReason ? `${blockedReason} ${parseNote}` : parseNote;
        return {
          title: resultTitleForCandidate(query, "", candidate, strongTitleScore),
          author: "",
          url: resultUrl,
          site: siteForUrl(resultUrl),
          parserId: parser.id || "generic",
          listedChapterCount,
          validChapterCount: 0,
          status: blockedReason ? "limited" : "partial",
          note,
          sourceTitle: candidate.sourceTitle,
          sourceSnippet: candidate.sourceSnippet,
          matchScore: Math.max(strongTitleScore, titleMatchScore(query, candidate.sourceTitle))
        };
      }
      book = parsedState.book || {};
    }

    const resultUrl = book.sourceUrl || page.url() || finalUrl;
    const parsedChapterCount = Array.isArray(book.chapters) ? book.chapters.length : 0;
    const advertisedChapterCount = extractAdvertisedChapterCount(
      pageTextForCount,
      book.title,
      book.description,
      candidate.sourceTitle,
      candidate.sourceSnippet
    );
    let listedChapterCount = resolveListedChapterCount(
      parsedChapterCount,
      Math.max(book.listedChapterCount || 0, maxChapterOrderCount(book.chapters)),
      advertisedChapterCount
    );
    const blockedSinglePage = !!blockedReason && parsedChapterCount <= 1 && advertisedChapterCount === 0;
    if (blockedSinglePage) {
      listedChapterCount = 0;
    }
    if (blockedReason && listedChapterCount === 0) {
      throw new VerificationRequiredError(blockedReason, page.url());
    }

    let resultStatus = blockedReason ? "limited" : "ok";
    let validation = null;
    const validationState = await estimateValidChapterCountWithinTimeout({ crawler, context, parser, book });
    if (validationState.kind === "ok") {
      validation = validationState.validation;
      resultStatus = validation.validationStatus || resultStatus;
      if (blockedSinglePage) {
        resultStatus = "limited";
        validation = {
          ...validation,
          validChapterCount: 0,
          note: blockedReason
        };
      } else if (blockedReason) {
        resultStatus = "limited";
        validation = {
          ...validation,
          note: validation.note || `${blockedReason} 已识别目录，但正文仍以章节页校验结果为准。`
        };
      }
    } else if (validationState.kind === "timeout") {
      resultStatus = blockedReason ? "limited" : "partial";
      validation = fallbackValidationFromParsedBook({
        listedChapterCount,
        note: "目录已识别，但章节正文校验超时，未按目录数量计入有效章节。"
      });
    } else if (isVerificationRequiredError(validationState.error)) {
      resultStatus = "limited";
      validation = fallbackValidationFromParsedBook({
        listedChapterCount,
        note: `${limitedSearchNote(validationState.error)} 目录可见，但正文未通过校验。`
      });
    } else {
      resultStatus = blockedReason ? "limited" : "partial";
      validation = fallbackValidationFromParsedBook({
        listedChapterCount,
        note: `${friendlySearchError(validationState.error)}。目录可见，但正文未通过校验。`
      });
    }
    if (validation.validChapterCount === 0 && listedChapterCount === 0) {
      await crawler.assertNotVerificationPage(page);
    }
    const strongTitleScore = searchBackedTitleMatchScore({
      query,
      bookTitle: book.title,
      candidate,
      listedChapterCount,
      resultUrl
    });
    const matchScore = Math.max(
      strongTitleScore,
      titleMatchScore(query, book.title, candidate.sourceTitle)
    );
    const sourceRelevanceScore = candidate.relevanceScore
      || candidateRelevanceScore(query, candidate.sourceTitle, candidate.sourceSnippet, candidate.url);
    const pageRelevanceScore = candidateRelevanceScore(query, book.title, book.author, resultUrl);
    const relevanceScore = Math.max(sourceRelevanceScore, pageRelevanceScore);
    const appearsNovel = listedChapterCount > 2
      || hasNovelSignals(book.title, candidate.sourceTitle, candidate.sourceSnippet, finalUrl);

    if (
      strongTitleScore < MIN_RESULT_TITLE_MATCH_SCORE
      || relevanceScore < MIN_RESULT_RELEVANCE_SCORE
      || !appearsNovel
    ) {
      return {
        title: book.title || candidate.sourceTitle || "",
        author: book.author || "",
        url: resultUrl,
        site: siteForUrl(resultUrl),
        parserId: book.parserId || parser.id || "generic",
        listedChapterCount,
        validChapterCount: 0,
        status: "failed",
        note: "页面内容与搜索词不匹配，已跳过。",
        sourceTitle: candidate.sourceTitle,
        sourceSnippet: candidate.sourceSnippet,
        matchScore,
        irrelevant: true
      };
    }

    const resultTitle = resultTitleForCandidate(query, book.title, candidate, strongTitleScore);
    return {
      title: resultTitle,
      author: book.author || "",
      url: resultUrl,
      site: siteForUrl(resultUrl),
      parserId: book.parserId || parser.id || "generic",
      listedChapterCount,
      validChapterCount: validation.validChapterCount,
      status: resultStatus,
      note: validation.note,
      sourceTitle: candidate.sourceTitle,
      sourceSnippet: candidate.sourceSnippet,
      matchScore
    };
  } catch (error) {
    const limited = isVerificationRequiredError(error);
    const note = limited ? limitedSearchNote(error) : friendlySearchError(error);
    const strongTitleScore = strongTitleMatchScore(query, candidate.sourceTitle);
    return {
      title: resultTitleForCandidate(query, "", candidate, strongTitleScore),
      author: "",
      url: candidate.url,
      site: candidate.site || siteForUrl(candidate.url),
      parserId: "",
      listedChapterCount: 0,
      validChapterCount: 0,
      status: limited ? "limited" : "failed",
      note,
      sourceTitle: candidate.sourceTitle,
      sourceSnippet: candidate.sourceSnippet,
      matchScore: Math.max(strongTitleScore, titleMatchScore(query, candidate.sourceTitle))
    };
  } finally {
    await context.close().catch(() => {});
  }
}

function sortSearchResults(results) {
  const statusRank = { ok: 0, boundary: 1, partial: 2, limited: 3, failed: 4 };
  const sorted = results.filter((result) => !result.irrelevant).sort((a, b) => {
    const rankDiff = (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
    if (rankDiff) return rankDiff;
    if (b.validChapterCount !== a.validChapterCount) return b.validChapterCount - a.validChapterCount;
    if ((b.matchScore || 0) !== (a.matchScore || 0)) return (b.matchScore || 0) - (a.matchScore || 0);
    return (b.listedChapterCount || 0) - (a.listedChapterCount || 0);
  });

  const seen = new Set();
  return sorted
    .filter((result) => {
      const normalizedUrl = normalizeCandidateUrlForKnownSites(result.url || "");
      const key = normalizeUrlForDedupe(normalizedUrl);
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ matchScore, ...result }) => result);
}

async function launchCrawlerBrowser() {
  const executablePath = findSystemBrowser();
  return chromium.launch({
    headless: true,
    executablePath: executablePath || undefined,
    args: [
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-features=DnsOverHttps,UseDnsHttpsSvcbAlpn"
    ]
  });
}

function appendProvider(provider, nextProvider) {
  return provider ? `${provider}+${nextProvider}` : nextProvider;
}

async function collectSearchCandidates(query, candidateLimit, onEvent = () => {}, browser = null, testMode = false) {
  const desiredCount = normalizeCandidateLimit(candidateLimit);
  const searchCount = Math.min(MAX_SEARCH_RESULTS, desiredCount * SEARCH_RESULT_MULTIPLIER);
  const rawResults = [];
  let provider = "";

  onEvent({ type: "status", message: `正在搜索：${query}` });
  const variants = searchQueryVariantsForNovel(query);
  if (variants.length > 1) {
    onEvent({ type: "status", message: `将尝试 ${variants.length} 组关键词，包括近似书名。` });
  }

  const duckResults = await searchWithDuckDuckGo(query, searchCount).catch(() => []);
  if (duckResults.length) {
    provider = "duckduckgo";
    rawResults.push(...duckResults);
    onEvent({ type: "status", message: `DuckDuckGo 返回 ${duckResults.length} 条原始结果。` });
  }

  const duckStats = createDedupeStats(rawResults.length);
  const duckCandidates = dedupeCandidates(rawResults, desiredCount, query, duckStats);
  if (rawResults.length) {
    onEvent({ type: "status", message: `DuckDuckGo 候选过滤：${describeDedupeStats(duckStats)}。` });
  }
  if (duckCandidates.length >= desiredCount) {
    return {
      provider,
      candidates: duckCandidates
    };
  }

  const bingResults = await searchWithBing(query, searchCount, onEvent).catch(() => []);
  if (bingResults.length) {
    provider = appendProvider(provider, "bing");
    rawResults.push(...bingResults);
    onEvent({ type: "status", message: `Bing 返回 ${bingResults.length} 条原始结果。` });
  }

  const bingStats = createDedupeStats(rawResults.length);
  const bingCandidates = dedupeCandidates(rawResults, desiredCount, query, bingStats);
  if (rawResults.length) {
    onEvent({ type: "status", message: `Bing 候选过滤：${describeDedupeStats(bingStats)}。` });
  }
  const enoughBingCandidates = bingCandidates.length >= Math.max(1, Math.ceil(desiredCount * 0.8));
  if (bingCandidates.length >= desiredCount || enoughBingCandidates) {
    return {
      provider,
      candidates: bingCandidates
    };
  }

  if (browser) {
    onEvent({ type: "status", message: "搜索候选仍不足，正在启动 Edge 进行深度搜索..." });
    const browserResults = await searchWithBrowserFallback({ browser, query, desiredCount: searchCount, onEvent });
    rawResults.push(...browserResults);
    provider = appendProvider(provider, "edge-search");
    onEvent({ type: "status", message: `Edge 搜索返回 ${browserResults.length} 条原始结果。` });
  }

  const browserStats = createDedupeStats(rawResults.length);
  const candidates = dedupeCandidates(rawResults, desiredCount, query, browserStats);
  if (rawResults.length > 0) {
    onEvent({ type: "status", message: `搜索候选过滤：${describeDedupeStats(browserStats)}。` });
  }

    onEvent({
      type: "status",
      message: `已找到 ${candidates.length} 个相关去重候选，开始校验。`
    });
    if (testMode) {
      onEvent({
        type: "status",
        level: "debug",
        message: `[DEBUG] 搜索提供者: ${provider}, 候选列表: ${candidates.map(c => c.site).join(", ")}`
      });
    }

  return {
    provider,
    candidates
  };
}

async function searchNovel({ query, candidateLimit = DEFAULT_CANDIDATE_LIMIT, testMode = false, appDataDir, onEvent = () => {} }) {
  const normalizedQuery = String(query || "").trim();
  if (!normalizedQuery) throw new Error("请输入小说名。");

  const normalizedLimit = normalizeCandidateLimit(candidateLimit);
  onEvent({ type: "status", message: `开始搜索小说：${normalizedQuery}，校验网站数 ${normalizedLimit}。` });
  const browser = await launchCrawlerBrowser();

  try {
    const { provider, candidates } = await collectSearchCandidates(normalizedQuery, normalizedLimit, onEvent, browser, testMode);
    if (candidates.length === 0) {
      onEvent({ type: "status", message: "没有找到与小说名相关的候选网站，可核对书名后重试。" });
      const response = { query: normalizedQuery, provider, results: [] };
      onEvent({
        type: "results",
        message: "搜索完成：0 个可展示结果。",
        ...response
      });
      return response;
    }

    const inspected = new Array(candidates.length);
    let completedCount = 0;
    await mapLimit(candidates, SEARCH_CHECK_CONCURRENCY, async (candidate, index) => {
      onEvent({
        type: "status",
        message: `正在校验 ${index + 1}/${candidates.length}：${candidate.site || candidate.url}`
      });
      const result = await inspectCandidate({ browser, candidate, query: normalizedQuery, appDataDir, testMode });
      if (testMode) {
        onEvent({
          type: "status",
          level: "debug",
          message: `[DEBUG] 校验详情 (${index + 1}): ${result.site}, 状态: ${result.status}, 章节数: ${result.validChapterCount}, 解析器: ${result.parserId}`
        });
      }
      inspected[index] = result;
      completedCount += 1;
      onEvent({
        type: "status",
        message: `校验完成 ${index + 1}/${candidates.length}：${result.site || candidate.site || candidate.url}，有效 ${result.validChapterCount || 0} / 目录 ${result.listedChapterCount || 0}`
      });

      const partialResults = sortSearchResults(inspected.filter(Boolean));
      onEvent({
        type: "results",
        partial: completedCount < candidates.length,
        completed: completedCount,
        total: candidates.length,
        message: completedCount < candidates.length
          ? `已校验 ${completedCount}/${candidates.length}，正在更新排序。`
          : `校验完成 ${completedCount}/${candidates.length}，正在收尾。`,
        query: normalizedQuery,
        provider,
        results: partialResults
      });
      return result;
    });
    const results = sortSearchResults(inspected.filter(Boolean));
    onEvent({ type: "status", message: "搜索结果已排序完成。" });
    const response = {
      query: normalizedQuery,
      provider,
      results
    };
    onEvent({
      type: "results",
      message: `搜索校验完成：${results.length} 个可展示结果。`,
      ...response
    });
    return response;
  } finally {
    closeBrowserInBackground(browser);
  }
}

module.exports = {
  candidateRelevanceScore,
  blockedPageReasonFromText,
  dedupeCandidates,
  detectBlockedPage,
  decodeSearchRedirectUrl,
  inspectCandidate,
  normalizeCandidateLimit,
  parseBingHtmlResults,
  parseDuckDuckGoHtmlResults,
  searchNovel,
  searchWithBing,
  searchQueryForNovel,
  searchQueryVariantsForNovel,
  strongTitleMatchScore,
  sortSearchResults
};
