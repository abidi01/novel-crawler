const { absoluteUrl, getTitle, looksLikeChapterTitle, normalizeText, uniqueByUrl } = require("./helpers");
const { cleanText, normalizeWhitespace } = require("../core/cleaner");

const CONTENT_SELECTORS = [
  "#content",
  "#chaptercontent",
  "#htmlContent",
  "#txt",
  "#article",
  "#read-content",
  "#bookcontent",
  "#BookText",
  "#bookText",
  ".chaptercontent",
  ".txt",
  ".txtnav",
  ".content",
  ".chapter-content",
  ".read-content",
  ".read-content-area",
  ".article-content",
  ".book-content",
  ".entry-content",
  ".novel-content",
  ".novelcontent",
  ".booktxt",
  ".showtxt",
  ".read",
  ".reader",
  ".article",
  ".text",
  ".nr",
  ".yd_text2",
  ".page-content",
  ".post-content",
  "article",
  "main"
];

const TITLE_SELECTORS = [
  ".book-info h1",
  ".book-info h2",
  ".novel-info h1",
  ".novel-info h2",
  ".novel_info h1",
  ".novel_info h2",
  ".book-detail h1",
  ".book-detail h2",
  ".detail h1",
  ".detail h2",
  ".info h1",
  ".info h2",
  ".bookname h1",
  ".bookname h2",
  "h1",
  "h2",
  ".book-title",
  ".novel-title",
  ".article-title",
  ".chapter-title",
  ".title",
  "#title"
];

const BAD_TITLE_PATTERNS = [
  /^首页$/,
  /^目录$/,
  /^正文$/,
  /^阅读$/,
  /^登录$/,
  /小说网$/,
  /文学网$/,
  /中文网$/,
  /阅读网$/,
  /书城$/,
  /Method Not Allowed/i,
  /Error code \d+/i,
  /^Web server is returning/i,
  /not available in your country/i,
  /访问已被阻断/,
  /_/
];

const AUTHOR_PATTERNS = [
  /作者[：:]\s*([^\n\r]+)/,
  /文\s*[/／]\s*([^\n\r]+)/,
  /\n([^\n\r]{1,40})\s+著/
];

const READ_ENTRY_PATTERN = /全文阅读|免费阅读|开始阅读|立即阅读|在线阅读|阅读正文|点击阅读|进入阅读|继续阅读/;
const READ_ENTRY_BAD_PATTERN = /首页|目录|收藏夹|浏览历史|帮助|登录|注册|返回|上一页|下一页/;
const CATALOG_ENTRY_PATTERN = /查看所有章节|所有章节|全部章节|完整目录|章节目录|章节列表|正文目录|目录列表|小说目录|更多章节|查看更多章节/;
const CATALOG_ENTRY_BAD_PATTERN = /首页|分类|排行|登录|注册|书架|收藏|收藏夹|浏览历史|帮助|推荐|广告|上一页|下一页|返回|切换排序/;

function stripSiteSuffix(title) {
  return normalizeWhitespace(title)
    .replace(/\s*[-_|]\s*[^-_|]*?(小说网|中文网|阅读网|书城|文学网).*$/i, "")
    .replace(/\s*最新章节.*$/, "")
    .replace(/\s*小说全文.*$/, "")
    .replace(/\s*全文免费阅读.*$/, "")
    .replace(/\s*[（(]\s*第\s*\d+\s*页\s*[）)]\s*$/, "")
    .replace(/\s*第\s*\d+\s*页\s*$/, "")
    .replace(/\s*章节目录.*$/, "")
    .replace(/\s*目录\s*$/, "")
    .replace(/\s*免费阅读.*$/, "")
    .replace(/\s*全文阅读.*$/, "")
    .trim();
}

function isGoodTitle(title) {
  const value = stripSiteSuffix(title);
  return value.length >= 2 && value.length <= 80 && !BAD_TITLE_PATTERNS.some((pattern) => pattern.test(value));
}

function titleFromDelimitedText(text) {
  const raw = normalizeWhitespace(text);
  if (!raw) return "";

  const quoted = raw.match(/[《「『【]\s*([^》」』】]{2,80})\s*[》」』】]/);
  if (quoted && isGoodTitle(quoted[1])) return stripSiteSuffix(quoted[1]);

  const parts = raw
    .split(/\s*(?:[>＞»›/]|[-_|—–]+)\s*/g)
    .map((part) => normalizeWhitespace(part))
    .filter(Boolean);
  if (parts.length < 2) return "";

  const catalogIndex = parts.findIndex((part) => /章节目录|章节列表|全部章节|正文目录|目录列表|小说目录|目录$/.test(part));
  if (catalogIndex >= 0) {
    const after = parts[catalogIndex + 1];
    if (isGoodTitle(after)) return stripSiteSuffix(after);

    const before = parts[catalogIndex - 1];
    if (isGoodTitle(before)) return stripSiteSuffix(before);
  }

  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (isGoodTitle(parts[index])) return stripSiteSuffix(parts[index]);
  }

  return "";
}

async function findBreadcrumbTitle(page) {
  const texts = await page.$$eval(
    "nav, .breadcrumb, .breadcrumbs, .crumb, .crumbs, .path, .position, .location, .route, .book-path, .booknav, .catalog, .catalog-header, .chapter-path",
    (nodes) => nodes.map((node) => (node.innerText || node.textContent || "").trim())
  ).catch(() => []);

  // 这里的 body 文本抓取在某些复杂页面可能很慢，尝试进一步压低并限制量
  const bodyStart = await page.evaluate(() => document.body.innerText.slice(0, 5000)).catch(() => "");
    if (bodyStart) {
        texts.push(...bodyStart.split(/\n+/).slice(0, 10));
    }

    for (const text of texts) {
    const compact = normalizeWhitespace(text);
    if (!compact || compact.length > 260) continue;
    if (!/[>＞»›/]|章节目录|章节列表|目录/.test(compact)) continue;
    const title = titleFromDelimitedText(compact);
    if (title) return title;
  }

  return "";
}

async function findTitle(page, fallback = "") {
  // 批量获取标题候选文本
  const titleTexts = await page.$$eval(TITLE_SELECTORS.join(","), (nodes) => 
    nodes.map(n => (n.innerText || "").trim())
  ).catch(() => []);

  for (const text of titleTexts) {
    if (isGoodTitle(text)) return stripSiteSuffix(text);
    const delimitedTitle = titleFromDelimitedText(text);
    if (delimitedTitle) return delimitedTitle;
  }
  const breadcrumbTitle = await findBreadcrumbTitle(page);
  if (breadcrumbTitle) return breadcrumbTitle;

  const pageTitle = fallback || await getTitle(page);
  const delimitedPageTitle = titleFromDelimitedText(pageTitle);
  if (delimitedPageTitle) return delimitedPageTitle;

  const cleaned = stripSiteSuffix(pageTitle);
  return cleaned || "Untitled novel";
}

function cleanAuthorName(value) {
  return normalizeText(value)
    .replace(/\s*(更新时间|最新章节|字数|状态|推荐投票|投票推荐|加入书架|加入书签|返回书页|返回目录|章节目录|直达底部.*|开始阅读|立即阅读|手机阅读|手机访问|收藏|评论).*$/, "")
    .replace(/[，,。；;：:|/\\\-]+$/g, "")
    .trim()
    .slice(0, 60);
}

async function findAuthor(page) {
  const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
  for (const pattern of AUTHOR_PATTERNS) {
    const match = body.match(pattern);
    if (match && match[1]) {
      const author = cleanAuthorName(match[1]);
      if (author) return author;
    }
  }
  return "";
}

function linkScore(link, baseUrl) {
  const text = normalizeText(link.text);
  const url = absoluteUrl(link.href, baseUrl);
  if (!text || !url) return null;

  // 1. 基础过滤：排除明显的导航词（精确匹配或包含）
  const cleanTextValue = text.replace(/\s+/g, "");
  if (/^(首页|分类|排行|登录|注册|书架|收藏|最近阅读|历史|帮助|手机版|客户端|上一页|下一页|返回|搜索|书库|顶部|底部|留言|简介|投票|推荐|新书)$/.test(cleanTextValue)) return null;
  if (cleanTextValue.length < 1 || cleanTextValue.length > 100) return null;
  if (/(小说网|文学网|中文网|阅读网|书城)$/.test(cleanTextValue)) return null;

  let score = 0;
  
  // 2. 核心特征：符合章节标题格式 (第X章, 123.章节名等)
  if (looksLikeChapterTitle(text)) {
    score += 15;
  }
  
  // 3. 统计学特征：常见的链接长度分布
  if (cleanTextValue.length >= 2 && cleanTextValue.length <= 40) score += 2;

  // 4. URL 结构特征：放宽匹配，只要包含数字路径或 html
  if (/\/(chapter|read|kan|book|novel|content|html|page|xs_\d+)\//i.test(url)) score += 5;
  if (/\d+/.test(url)) score += 3;
  if (/\.html?($|[?#])/i.test(url)) score += 2;
  
  // 5. 纯数字或简短文本（章节号）
  if (/^\d+(\s+|$)/.test(cleanTextValue)) score += 5;

  // 这里的门槛要能过滤掉大多数无意义链接，但放行所有潜在章节
  if (score < 6) return null;
  
  return { title: text, url, score };
}

function readEntryScore(link, baseUrl) {
  const text = normalizeText(link.text);
  const url = absoluteUrl(link.href, baseUrl);
  if (!text || !url) return null;
  if (!READ_ENTRY_PATTERN.test(text)) return null;
  if (READ_ENTRY_BAD_PATTERN.test(text.replace(READ_ENTRY_PATTERN, ""))) return null;

  let score = 20;
  if (/全文阅读/.test(text)) score += 8;
  if (/开始阅读|立即阅读|在线阅读|阅读正文/.test(text)) score += 6;
  if (/read|chapter|book|novel|txt|info/i.test(url)) score += 3;
  if (/\d/.test(url)) score += 2;
  if (/\.html?($|[?#])/i.test(url)) score += 1;

  return { title: text, url, score };
}

function normalizeComparableUrl(url) {
  try {
    const value = new URL(url);
    value.hash = "";
    return value.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function pathnameParts(url) {
  const value = new URL(url);
  const pathname = value.pathname.replace(/\/+$/, "");
  const slashIndex = pathname.lastIndexOf("/");
  const dir = pathname.slice(0, slashIndex + 1);
  const file = pathname.slice(slashIndex + 1);
  const stem = file.replace(/\.html?$/i, "");
  return {
    hostname: value.hostname,
    pathname,
    dir,
    file,
    stem
  };
}

function isSameChapterPaginationUrl(baseUrl, candidateUrl) {
  try {
    const base = pathnameParts(baseUrl);
    const candidate = pathnameParts(candidateUrl);
    const baseHostname = base.hostname.replace(/^m\./, "");
    const candidateHostname = candidate.hostname.replace(/^m\./, "");
    if (baseHostname !== candidateHostname) return false;
    if (base.pathname === candidate.pathname) return true;

    if (base.dir === candidate.dir) {
      const suffix = candidate.stem.slice(base.stem.length);
      return /^[_-]\d{1,4}$/i.test(suffix);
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

function isPaginationControlText(text) {
  return /^(?:下一页|下页|next|›|>>?|尾页|末页|last)$/i.test(text.trim());
}

async function findPaginationLinks(page, sourceUrl) {
  const pageUrl = page.url() || sourceUrl;
  const anchors = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
    href: node.getAttribute("href"),
    text: (node.innerText || node.textContent || "").trim()
  }))).catch(() => []);

  const sameHost = (item) => {
    try {
      const target = new URL(item.url).hostname.replace(/^m\./, "");
      const current = new URL(pageUrl).hostname.replace(/^m\./, "");
      return target === current;
    } catch {
      return false;
    }
  };

  const normalized = anchors
    .map((link) => ({ url: absoluteUrl(link.href, pageUrl), text: normalizeText(link.text) }))
    .filter((item) => item.url && sameHost(item));

  const lastPage = normalized.find((item) => /尾页|末页|last/i.test(item.text));
  const nextPage = normalized.find((item) => /下一页|下页|next|›|>>?/i.test(item.text));
  const numberedPages = normalized
    .map((item) => {
      const match = item.text.match(/^\s*([0-9]{1,3})\s*$/);
      return match ? { page: Number(match[1]), url: item.url } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.page - b.page)
    .map((item) => item.url);

  return {
    nextPageUrl: nextPage?.url,
    lastPageUrl: lastPage?.url,
    numberedPageUrls: numberedPages
  };
}

async function extractChapterLinksFromPage(page, sourceUrl) {
  const pageUrl = page.url() || sourceUrl;
  const sameHost = (item) => {
    try {
      const target = new URL(item.url).hostname.replace(/^m\./, "");
      const current = new URL(pageUrl).hostname.replace(/^m\./, "");
      return target === current;
    } catch {
      return false;
    }
  };
  const scoreLinks = (links) => links
    .map((link) => linkScore(link, pageUrl))
    .filter(Boolean)
    .filter(sameHost);

  const blocks = (await findChapterContainers(page))
    .map((block) => ({
      ...scoreChapterBlock(block),
      scoredLinks: scoreLinks(block.links)
    }))
    .filter((block) => block.scoredLinks.length >= 2 && block.score > 0);

  const catalogBlocks = blocks
    .filter((block) => block.kind === "catalog")
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const latestBlocks = blocks
    .filter((block) => block.kind === "latest")
    .sort((a, b) => b.score - a.score || a.index - b.index);

  let selected = [];
  if (catalogBlocks.length) {
    selected = catalogBlocks.slice(0, 2).flatMap((block) => block.scoredLinks);
  } else if (latestBlocks.length) {
    selected = latestBlocks.slice(0, 2).flatMap((block) => block.scoredLinks);
  }

  if (!selected.length) {
    const anchors = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
      href: node.getAttribute("href"),
      text: (node.textContent || "").trim()
    }))).catch(() => []);
    selected = scoreLinks(anchors);

    if (selected.length < 2) {
      const potentialChapters = anchors.map((link) => {
        const text = normalizeText(link.text);
        const url = absoluteUrl(link.href, pageUrl);
        if (!text || !url) return null;
        const clean = text.replace(/\s+/g, "");
        if (clean.length < 1 || clean.length > 80) return null;
        if (/^(首页|分类|排行|书库|书架|登录|注册|留言|搜索|底部|顶部|最新章节|最近更新)$/i.test(clean)) return null;
        if (sameHost({ url }) && (/\.html?($|[?#])/.test(url) || /\/\d+($|[?#/])/.test(url) || /\/xs_\d+\//.test(url))) {
          return { title: text, url, score: 5 };
        }
        return null;
      }).filter(Boolean);

      if (potentialChapters.length >= 2) {
        selected = potentialChapters;
      }
    }
  }

  return sortChaptersNaturally(uniqueByChapterIdentity(uniqueByUrl(selected)));
}

async function collectPaginatedChapterLinks(page, sourceUrl) {
  const pages = [];
  const extraPages = [];
  let currentPage = page;
  let currentUrl = page.url() || sourceUrl;
  const visited = new Set([currentUrl]);
  let iteration = 0;

  while (currentPage && iteration < 12) {
    pages.push({ page: currentPage, url: currentUrl });
    const { nextPageUrl } = await findPaginationLinks(currentPage, currentUrl);
    if (!nextPageUrl || visited.has(nextPageUrl)) break;
    visited.add(nextPageUrl);
    const nextPage = await page.context().newPage();
    nextPage.setDefaultTimeout(9000);
    await nextPage.goto(nextPageUrl, { waitUntil: "domcontentloaded", timeout: 9000 }).catch(() => null);
    await nextPage.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
    currentPage = nextPage;
    currentUrl = nextPageUrl;
    extraPages.push(nextPage);
    iteration += 1;
  }

  const allChapters = [];
  for (const item of pages) {
    const chapters = await extractChapterLinksFromPage(item.page, item.url);
    allChapters.push(...chapters);
  }

  await Promise.all(extraPages.map((p) => p.close().catch(() => {})));
  return sortChaptersNaturally(uniqueByChapterIdentity(uniqueByUrl(allChapters)));
}

function catalogEntryScore(link, baseUrl) {
  const text = normalizeText(link.text);
  const url = absoluteUrl(link.href, baseUrl);
  if (!text || !url || text.length > 100) return null;
  
  // 针对特定站点的目录路径模式提升权重 (例如 /xs_1/66333)
  if (/\/xs_\d+\/\d+$/.test(new URL(url).pathname)) {
      return { title: text, url, score: 100 };
  }

  if (!CATALOG_ENTRY_PATTERN.test(text)) return null;
  if (CATALOG_ENTRY_BAD_PATTERN.test(text.replace(CATALOG_ENTRY_PATTERN, ""))) return null;
  if (normalizeComparableUrl(url) === normalizeComparableUrl(baseUrl)) return null;

  let score = 30;
  if (/查看所有章节|所有章节|全部章节|完整目录/.test(text)) score += 25;
  if (/章节目录|章节列表|正文目录|目录列表|小说目录/.test(text)) score += 18;
  if (/更多章节|查看更多章节/.test(text)) score += 12;
  if (/catalog|dir|list|chapter|read/i.test(url)) score += 8;
  if (/\d/.test(url)) score += 4;

  return { title: text, url, score };
}

async function findCatalogEntryLinks(page, sourceUrl) {
  const pageUrl = page.url() || sourceUrl;
  const anchors = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
    href: node.getAttribute("href"),
    text: [
      node.textContent || "",
      node.getAttribute("title") || "",
      node.getAttribute("aria-label") || ""
    ].filter(Boolean).join(" ")
  }))).catch(() => []);

    const sameHost = (item) => {
    try {
      const target = new URL(item.url).hostname.replace(/^m\./, "");
      const current = new URL(pageUrl).hostname.replace(/^m\./, "");
      return target === current;
    } catch {
      return false;
    }
  };

  return uniqueByUrl(anchors
    .map((link) => catalogEntryScore(link, pageUrl))
    .filter(Boolean)
    .filter(sameHost))
    .sort((a, b) => b.score - a.score);
}

function parseChineseNumber(value) {
  const raw = String(value || "").trim();
  if (/^\d+$/.test(raw)) return Number.parseInt(raw, 10);

  const digits = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9
  };
  const units = { 十: 10, 百: 100, 千: 1000 };
  if (!/[十百千万]/.test(raw)) {
    const numeric = Array.from(raw)
      .map((char) => digits[char])
      .filter((digit) => digit !== undefined)
      .join("");
    return numeric ? Number.parseInt(numeric, 10) : null;
  }

  let result = 0;
  let section = 0;
  let number = 0;

  for (const char of raw) {
    if (Object.prototype.hasOwnProperty.call(digits, char)) {
      number = digits[char];
      continue;
    }

    if (char === "万") {
      section += number;
      result += (section || 1) * 10000;
      section = 0;
      number = 0;
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(units, char)) {
      section += (number || 1) * units[char];
      number = 0;
    }
  }

  const parsed = result + section + number;
  return parsed > 0 ? parsed : null;
}

function chapterOrderValue(title) {
  const compact = normalizeText(title).replace(/\s+/g, "");
  const chapterNo = compact.match(/第([一二三四五六七八九十百千万零〇两\d]+)[章节回集卷部篇]/);
  if (chapterNo) return parseChineseNumber(chapterNo[1]);

  const leadingNo = compact.match(/^([一二三四五六七八九十百千万零〇两\d]{1,8})[、.．\-]/);
  if (leadingNo) return parseChineseNumber(leadingNo[1]);

  return null;
}

function sortChaptersNaturally(items) {
  const withOrder = items.map((item, originalIndex) => ({
    item,
    originalIndex,
    order: chapterOrderValue(item.title)
  }));
  const numberedCount = withOrder.filter((item) => item.order !== null).length;
  if (numberedCount < 2) return items;

  return withOrder
    .sort((a, b) => {
      if (a.order === null || b.order === null) return a.originalIndex - b.originalIndex;
      return a.order - b.order || a.originalIndex - b.originalIndex;
    })
    .map((item) => item.item);
}

function normalizeChapterIdentity(title) {
  const compact = normalizeText(title)
    .replace(/\s+/g, "")
    .replace(/[《》「」『』【】[\]（）(){}.,，。:：;；!！?？'"“”‘’]/g, "");
  const order = chapterOrderValue(compact);
  if (order !== null) return `no:${order}`;
  return `title:${compact}`;
}

function uniqueByChapterIdentity(items) {
  const seenUrls = new Set();
  const seenTitles = new Set();
  const result = [];

  for (const item of items) {
    const urlKey = item.url.replace(/#.*$/, "").replace(/\/+$/, "");
    const titleKey = normalizeChapterIdentity(item.title);
    if (seenUrls.has(urlKey) || seenTitles.has(titleKey)) continue;
    seenUrls.add(urlKey);
    seenTitles.add(titleKey);
    result.push(item);
  }

  return result;
}

function scoreChapterBlock(block) {
  const text = normalizeText(`${block.heading || ""} ${block.text || ""}`);
  const catalog = /章节目录|章节列表|全部章节|正文目录|目录列表|小说目录|目录/.test(text);
  const latest = /最新章节|最近更新|最新更新/.test(text);
  const bad = /好书推荐|相关推荐|小说分类|主题标签|最新小说|热门小说|排行|书架|登录|注册|广告|书荒/.test(text);

  let score = block.links.length * 4;
  
  // 增加对纯链接列表的友好度，尤其是 <ul> <li> 结构
  if (block.tagName === "UL" || block.tagName === "DL") score += 20;

  if (catalog) score += 100;
  if (latest) score += 45;
  if (bad) score -= 140;
  
  // 如果文本中包含大量日期格式（2023-01-01 或 01-01），极大概率是目录
  if (/\d{2,4}-\d{1,2}-\d{1,2}/.test(block.text)) score += 80;

  if (block.text.length > 3000) score -= 40;

  return {
    ...block,
    kind: catalog ? "catalog" : latest ? "latest" : "plain",
    score
  };
}

async function findChapterContainers(page) {
  return page.$$eval("section, article, dl, ul, ol, table, .chapter-list, .chapterlist, .listmain, #list, .book-list, .booklist, .book-chapter, .chapter, .box, .panel, .card, .content, #content, .book-info, div", (nodes) => (
    nodes.map((node, index) => {
      const headingNode = node.querySelector("h1,h2,h3,h4,.title,.hd,.header,.caption");
      const heading = headingNode ? (headingNode.textContent || "").trim() : "";
      const links = Array.from(node.querySelectorAll("a[href]")).map((link) => ({
        href: link.getAttribute("href"),
        text: (link.textContent || "").trim()
      }));
      return {
        index,
        tagName: node.tagName,
        heading,
        text: (node.textContent || "").trim().slice(0, 4000),
        links
      };
    }).filter((block) => block.links.length >= 2 && block.links.length <= 2500)
  )).catch(() => []);
}

async function findChapterLinks(page, sourceUrl) {
  const pageUrl = page.url() || sourceUrl;
  const sameHost = (item) => {
    try {
      const target = new URL(item.url).hostname.replace(/^m\./, "");
      const current = new URL(pageUrl).hostname.replace(/^m\./, "");
      return target === current;
    } catch {
      return false;
    }
  };
  const scoreLinks = (links) => links
    .map((link) => linkScore(link, pageUrl))
    .filter(Boolean)
    .filter(sameHost);

  const blocks = (await findChapterContainers(page))
    .map((block) => ({
      ...scoreChapterBlock(block),
      scoredLinks: scoreLinks(block.links)
    }))
    .filter((block) => block.scoredLinks.length >= 2 && block.score > 0);

  const catalogBlocks = blocks
    .filter((block) => block.kind === "catalog")
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const latestBlocks = blocks
    .filter((block) => block.kind === "latest")
    .sort((a, b) => b.score - a.score || a.index - b.index);

  let selected = [];
  if (catalogBlocks.length) {
    selected = catalogBlocks.slice(0, 2).flatMap((block) => block.scoredLinks);
  } else if (latestBlocks.length) {
    selected = latestBlocks.slice(0, 2).flatMap((block) => block.scoredLinks);
  }

  if (!selected.length) {
    const anchors = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
      href: node.getAttribute("href"),
      text: (node.textContent || "").trim()
    }))).catch(() => []);
    selected = scoreLinks(anchors);
    
    // 关键修复：保底逻辑要更激进但合理
    if (selected.length < 2) {
        const potentialChapters = anchors.map(link => {
            const text = normalizeText(link.text);
            const url = absoluteUrl(link.href, pageUrl);
            if (!text || !url) return null;
            const clean = text.replace(/\s+/g, "");
            if (clean.length < 1 || clean.length > 80) return null;
            
            // 排除绝对的导航词
            if (/^(首页|分类|排行|书库|书架|登录|注册|留言|搜索|底部|顶部|最新章节|最近更新)$/.test(clean)) return null;
            
            // 只要链接同站且包含数字路径或 html，极大可能是章节
            // 比如 m.1qxs.com/xs_1/123/456 或 m.1qxs.com/read/123.html
            if (sameHost({url}) && (/\.html?($|[?#])/.test(url) || /\/\d+($|[?#/])/.test(url) || /\/xs_\d+\//.test(url))) {
                return { title: text, url, score: 5 };
            }
            return null;
        }).filter(Boolean);
        
        if (potentialChapters.length >= 2) {
            selected = potentialChapters;
        }
    }
  }

  if (selected.length > 0) {
    const pagination = await findPaginationLinks(page, pageUrl);
    if (pagination.nextPageUrl && selected.length < 120) {
      const paginated = await collectPaginatedChapterLinks(page, pageUrl);
      if (paginated.length > selected.length) {
        selected = paginated;
      }
    }
  }

  return sortChaptersNaturally(uniqueByChapterIdentity(uniqueByUrl(selected)))
    .map((item, index) => ({
      index,
      title: item.title,
      url: item.url,
      pageUrls: [],
      content: "",
      status: "pending",
      error: ""
    }));
}

function chapterOrderStats(chapters) {
  const orders = chapters
    .map((chapter) => chapterOrderValue(chapter.title))
    .filter((order) => order !== null);

  if (!orders.length) {
    return {
      count: chapters.length,
      orderCount: 0,
      min: null,
      max: null,
      span: 0
    };
  }

  return {
    count: chapters.length,
    orderCount: orders.length,
    min: Math.min(...orders),
    max: Math.max(...orders),
    span: Math.max(...orders) - Math.min(...orders) + 1
  };
}

function shouldTryCatalogEntry(chapters) {
  if (chapters.length < 10) return true;

  const stats = chapterOrderStats(chapters);
  if (stats.orderCount < 2) return false;
  if (stats.min > 1) return true;
  return stats.span > chapters.length + 3;
}

function isBetterChapterList(candidate, current) {
  if (!candidate || candidate.length < 2) return false;
  if (!current || current.length < 2) return true;
  
  // 如果新列表显著更长（超过20%），通常更好
  if (candidate.length > current.length * 1.2) return true;

  const candidateStats = chapterOrderStats(candidate);
  const currentStats = chapterOrderStats(current);
  
  // 如果当前列表没有数字顺序，而新列表有，则新列表更好
  if (currentStats.orderCount < 2 && candidateStats.orderCount >= 2) return true;
  if (candidateStats.orderCount < 2) return candidate.length > current.length;

  // 覆盖范围判断：新列表是否包含了更早或更晚的章节
  const startsEarlier = candidateStats.min < currentStats.min;
  const endsLater = candidateStats.max > currentStats.max;
  
  if (startsEarlier || endsLater) return true;
  
  return candidate.length > current.length;
}

async function restorePage(page, url) {
  if (!url || normalizeComparableUrl(page.url()) === normalizeComparableUrl(url)) return;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 12000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
}

async function findChaptersViaCatalogEntry(page, sourceUrl, currentChapters) {
  if (!shouldTryCatalogEntry(currentChapters)) return [];

  const originalUrl = page.url() || sourceUrl;
  const entries = await findCatalogEntryLinks(page, sourceUrl);
  let best = [];

  for (const entry of entries.slice(0, 1)) {
    try {
      await page.goto(entry.url, { waitUntil: "domcontentloaded", timeout: 5000 });
      await page.waitForLoadState("networkidle", { timeout: 500 }).catch(() => {});
      const chapters = await findChapterLinks(page, entry.url);

      if (isBetterChapterList(chapters, currentChapters) && (!best.length || isBetterChapterList(chapters, best))) {
        best = chapters;
      }

      if (best.length > currentChapters.length) return best;
    } catch {
      await restorePage(page, originalUrl);
    }
  }

  if (!best.length) await restorePage(page, originalUrl);
  return best;
}

async function findReadEntryLinks(page, sourceUrl, bookTitle = "") {
  const pageUrl = page.url() || sourceUrl;
  const anchors = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
    href: node.getAttribute("href"),
    text: (node.textContent || "").trim(),
    title: node.getAttribute("title") || "",
    ariaLabel: node.getAttribute("aria-label") || ""
  }))).catch(() => []);

  const sameHost = (item) => {
    try {
      const target = new URL(item.url).hostname.replace(/^m\./, "");
      const current = new URL(pageUrl).hostname.replace(/^m\./, "");
      return target === current;
    } catch {
      return false;
    }
  };

  const entries = anchors
    .map((link) => readEntryScore({
      href: link.href,
      text: [link.text, link.title, link.ariaLabel].filter(Boolean).join(" ")
    }, pageUrl))
    .filter(Boolean)
    .filter(sameHost)
    .sort((a, b) => b.score - a.score);

  return uniqueByUrl(entries).slice(0, 1).map((item, index) => ({
    index,
    title: bookTitle || item.title,
    url: item.url,
    pageUrls: [],
    content: "",
    status: "pending",
    error: ""
  }));
}

function scoreTextBlock(text, linkTextLength = 0) {
  const clean = normalizeWhitespace(text);
  const lines = clean.split("\n").map((line) => line.trim()).filter(Boolean);
  const paragraphLines = lines.filter((line) => line.length >= 18);
  const linkRatio = clean.length ? linkTextLength / clean.length : 1;
  const navPenalty = lines.filter((line) => /上一章|下一章|目录|登录|注册|推荐|排行|书架/.test(line)).length * 80;
  const compact = clean.replace(/\s+/g, "");
  const cjkCount = (compact.match(/[\u4e00-\u9fff]/g) || []).length;
  const punctuationCount = (clean.match(/[。！？；，、“”]/g) || []).length;
  return {
    text: clean,
    score: clean.length + paragraphLines.length * 120 - linkTextLength * 3 - navPenalty,
    linkRatio,
    paragraphCount: paragraphLines.length,
    cjkCount,
    punctuationCount
  };
}

function hasReliableTextBlock(scored) {
  return (scored.text.length > 120 && scored.paragraphCount >= 2)
    || (scored.text.length > 500 && scored.paragraphCount >= 1 && scored.linkRatio < 0.25)
    || (scored.text.length > 180 && scored.cjkCount > 120 && scored.punctuationCount >= 4 && scored.linkRatio < 0.45);
}

async function findBestTextBlock(page) {
  // 预先抓取所有潜在容器的文本，减少 Playwright 命令往返
  const allTexts = await page.$$eval(CONTENT_SELECTORS.join(","), (nodes) => 
    nodes.map(n => (n.innerText || "").trim())
  ).catch(() => []);

  for (const text of allTexts) {
    const scored = scoreTextBlock(text, 0);
    if (hasReliableTextBlock(scored)) return scored.text;
  }
  const candidates = await page.$$eval("article, main, section, div, td, p", (nodes) => nodes.map((node) => {
    const text = (node.innerText || "").trim();
    const linkText = Array.from(node.querySelectorAll("a"))
      .map((link) => (link.innerText || "").trim())
      .join("\n");
    return { text, linkTextLength: linkText.length };
  })).catch(() => []);

  const scored = candidates
    .map((item) => scoreTextBlock(item.text, item.linkTextLength))
    .filter((item) => hasReliableTextBlock(item) && item.linkRatio < 0.35)
    .sort((a, b) => b.score - a.score);

  return scored[0] ? scored[0].text : "";
}

async function findContentText(page) {
  const text = await findBestTextBlock(page);
  return text || "";
}

async function findChapterHeading(page, fallbackTitle) {
  const title = await findTitle(page, fallbackTitle);
  if (title && title !== "Untitled novel") return title;
  return fallbackTitle || "Untitled chapter";
}

const genericParser = {
  id: "generic",
  version: "14",
  name: "Generic parser",
  match() {
    return true;
  },

  async parseBook(page, sourceUrl) {
    const pageTitle = await getTitle(page);
    const bookTitle = await findTitle(page, pageTitle);
    const author = await findAuthor(page);
    let chapters = await findChapterLinks(page, sourceUrl);
    const catalogChapters = await findChaptersViaCatalogEntry(page, sourceUrl, chapters);
    if (isBetterChapterList(catalogChapters, chapters)) chapters = catalogChapters;

    if (chapters.length >= 2) {
      return {
        title: bookTitle,
        author,
        description: "",
        sourceUrl,
        parserId: this.id,
        parserVersion: this.version,
        chapters
      };
    }

    const readEntries = await findReadEntryLinks(page, sourceUrl, bookTitle);
    if (readEntries.length) {
      return {
        title: bookTitle,
        author,
        description: "",
        sourceUrl,
        parserId: this.id,
        parserVersion: this.version,
        chapters: readEntries
      };
    }

    const chapterTitle = await findChapterHeading(page, bookTitle);
    const content = cleanText(await findContentText(page), chapterTitle);
    const reliable = content.length >= 80;
    return {
      title: chapterTitle,
      author,
      description: "",
      sourceUrl,
      parserId: this.id,
      parserVersion: this.version,
      chapters: [{
        index: 0,
        title: chapterTitle,
        url: sourceUrl,
        pageUrls: [],
        content,
        status: reliable ? "done" : "pending",
        error: reliable ? "" : "No reliable content block was detected"
      }]
    };
  },

  async parseChapter(page, chapter) {
    const title = await findChapterHeading(page, chapter.title);
    const rawText = await findContentText(page);
    const finalTitle = isGoodTitle(title) ? title : chapter.title;
    const content = cleanText(rawText, chapter.title || finalTitle);
    return {
      title: finalTitle,
      content: content.length >= 80 ? content : ""
    };
  },

  async findChapterPages(page, chapter) {
    const pageUrl = page.url() || chapter.url;
    const links = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
      href: node.getAttribute("href"),
      text: (node.textContent || "").trim(),
      title: node.getAttribute("title") || "",
      rel: node.getAttribute("rel") || "",
      className: node.getAttribute("class") || "",
      id: node.getAttribute("id") || ""
    }))).catch(() => []);

    const pageLinks = links
      .map((item) => {
        const url = absoluteUrl(item.href, pageUrl);
        const label = normalizeText([item.text, item.title, item.rel].filter(Boolean).join(" "));
        const context = (item.className + " " + item.id).toLowerCase();
        return { url, label, context };
      })
      .filter((item) => {
        if (!item.url || item.url === pageUrl) return false;
        
        // 1. 文本特征识别
        if (/下一页|下页|继续阅读|继续看|后页|下—页|下-页|next/i.test(item.label)) return true;
        if (/^第?\s*\d+\s*页?$/.test(item.label) || /^\d{1,4}$/.test(item.label)) return true;
        
        // 2. 元素特征识别 (CSS类名或ID包含next/page等)
        if (item.label.length < 10 && /(next|page|paging)/i.test(item.context)) {
            if (isSameChapterPaginationUrl(chapter.url, item.url)) return true;
        }

        // 3. URL模式匹配
        return isSameChapterPaginationUrl(chapter.url, item.url);
      })
      .map((item) => item.url);

    return [...new Set([chapter.url, ...pageLinks])];
  }
};

module.exports = {
  chapterOrderValue,
  findBestTextBlock,
  findBreadcrumbTitle,
  findCatalogEntryLinks,
  findChapterLinks,
  findContentText,
  findReadEntryLinks,
  isSameChapterPaginationUrl,
  sortChaptersNaturally,
  cleanAuthorName,
  genericParser
};
