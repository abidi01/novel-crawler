const { absoluteUrl, getTitle, normalizeText, uniqueByUrl } = require("./helpers");
const { cleanText, normalizeWhitespace } = require("../core/cleaner");
const { findBestTextBlock } = require("./generic");

const SITE_PATTERN = /(^|\.)jjwxc\.(net|com)$/i;
const DESKTOP_HOST = "www.jjwxc.net";
const MIN_CONTENT_LENGTH = 80;

const BAD_CHAPTER_TITLE_PATTERN = /收藏|推荐|投诉|评论|书评|营养液|霸王票|地雷|晋江币|登录|注册|目录|返回|上一章|下一章|APP|二维码/;
const SHELL_LINE_PATTERN = /收藏此章节|推荐给朋友|免费得晋江币|投诉|插入书签|返回书页|返回目录|作者推文|支持手机扫描二维码阅读|打开晋江App扫码即可阅读|作者有话要说/;

function isJjwxcHost(hostname) {
  return SITE_PATTERN.test(String(hostname || "").replace(/^www\./i, ""));
}

function novelIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    const fromQuery = parsed.searchParams.get("novelid") || parsed.searchParams.get("novelId");
    if (fromQuery && /^\d+$/.test(fromQuery)) return fromQuery;

    const pathMatch = parsed.pathname.match(/\/(?:book2?|onebook)\/(\d+)(?:\/|$)/i)
      || parsed.pathname.match(/\/(\d+)(?:\/\d+)?(?:\.html?)?$/);
    return pathMatch ? pathMatch[1] : "";
  } catch {
    return "";
  }
}

function chapterIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    const fromQuery = parsed.searchParams.get("chapterid") || parsed.searchParams.get("chapterId");
    if (fromQuery && /^\d+$/.test(fromQuery)) return Number(fromQuery);

    const pathMatch = parsed.pathname.match(/\/(?:book2?|onebook)\/\d+\/(\d+)(?:\/|$)/i)
      || parsed.pathname.match(/\/\d+\/(\d+)(?:\.html?)?$/);
    return pathMatch ? Number(pathMatch[1]) : 0;
  } catch {
    return 0;
  }
}

function normalizeJjwxcBookUrl(url) {
  try {
    const parsed = new URL(url);
    if (!isJjwxcHost(parsed.hostname)) return "";
    const novelId = novelIdFromUrl(parsed.toString());
    return novelId ? `https://${DESKTOP_HOST}/onebook.php?novelid=${novelId}` : "";
  } catch {
    return "";
  }
}

function jjwxcChapterUrl(bookUrl, chapterId) {
  const novelId = novelIdFromUrl(bookUrl);
  if (!novelId || !chapterId) return "";
  return `https://${DESKTOP_HOST}/onebook.php?novelid=${novelId}&chapterid=${chapterId}`;
}

function cleanBookTitle(text) {
  return normalizeWhitespace(text)
    .replace(/\s*作者[：:].*$/s, "")
    .replace(/\s*[_|-].*晋江文学城.*$/i, "")
    .replace(/\s*全文免费阅读.*$/i, "")
    .replace(/\s*最新章节.*$/i, "")
    .replace(/\s*章节列表.*$/i, "")
    .trim();
}

function cleanAuthor(text) {
  return normalizeText(text)
    .replace(/\s*(文章|作品|类型|进度|风格|视角|字数|积分|收藏|营养液|签约).*$/s, "")
    .replace(/[，,。；;：:|/\\\-]+$/g, "")
    .trim()
    .slice(0, 60);
}

function cleanChapterTitle(text) {
  return normalizeWhitespace(text)
    .replace(/\[[^\]]*VIP[^\]]*\]/gi, " [VIP] ")
    .replace(/^\s*\d+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isBadChapterTitle(title) {
  const value = cleanChapterTitle(title);
  return !value || value.length > 120 || /^\d+$/.test(value) || BAD_CHAPTER_TITLE_PATTERN.test(value);
}

function metadataFromBody(body, pageTitle = "") {
  const lines = normalizeWhitespace(body)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const authorIndex = lines.findIndex((line) => /^作者[：:]/.test(line));
  const author = authorIndex >= 0 ? cleanAuthor(lines[authorIndex].replace(/^作者[：:]\s*/, "")) : "";
  const bodyTitle = authorIndex > 0 ? cleanBookTitle(lines[authorIndex - 1]) : "";
  const title = bodyTitle || cleanBookTitle(pageTitle) || "晋江文学城小说";
  return { title, author };
}

function titleFromRow(cells, link, chapterId) {
  const candidates = [
    link && link.text,
    link && link.title,
    ...cells.filter((cell) => {
      const value = normalizeText(cell);
      if (!value || value.length > 140) return false;
      if (/^\d+$/.test(value)) return false;
      if (/^\d{4,}$/.test(value)) return false;
      return true;
    })
  ].map(cleanChapterTitle).filter(Boolean);

  const numbered = candidates.find((value) => /第\s*[一二三四五六七八九十百千万零〇两\d]+\s*[章节卷回集部篇]/.test(value));
  if (numbered && !isBadChapterTitle(numbered)) return numbered;

  const linked = cleanChapterTitle(link && (link.text || link.title) || "");
  if (!isBadChapterTitle(linked)) return linked;

  const fallback = candidates.find((value) => !isBadChapterTitle(value));
  return fallback || `Chapter ${chapterId}`;
}

function chapterIdFromRow(cells) {
  const firstNumber = normalizeText(cells[0] || "").match(/^(\d{1,5})$/);
  return firstNumber ? Number(firstNumber[1]) : 0;
}

async function collectJjwxcChapters(page, bookUrl) {
  const novelId = novelIdFromUrl(bookUrl);
  const pageUrl = page.url() || bookUrl;
  const rows = await page.$$eval("tr", (nodes) => nodes.map((row) => ({
    cells: Array.from(row.cells || []).map((cell) => (cell.innerText || cell.textContent || "").trim()),
    links: Array.from(row.querySelectorAll("a[href]")).map((link) => ({
      href: link.getAttribute("href"),
      text: (link.textContent || "").trim(),
      title: link.getAttribute("title") || ""
    }))
  }))).catch(() => []);

  const chapters = [];
  const seen = new Set();
  for (const row of rows) {
    let rowMatched = false;
    for (const link of row.links) {
      const rawUrl = absoluteUrl(link.href, pageUrl);
      if (!rawUrl) continue;
      if (!isJjwxcHost(new URL(rawUrl).hostname)) continue;
      if (novelIdFromUrl(rawUrl) !== novelId) continue;

      const chapterId = chapterIdFromUrl(rawUrl);
      if (!chapterId || seen.has(chapterId)) continue;

      const title = titleFromRow(row.cells, link, chapterId);
      if (isBadChapterTitle(title)) continue;

      seen.add(chapterId);
      rowMatched = true;
      chapters.push({
        chapterId,
        title,
        url: jjwxcChapterUrl(bookUrl, chapterId) || rawUrl
      });
    }

    if (rowMatched) continue;

    const chapterId = chapterIdFromRow(row.cells);
    if (!chapterId || seen.has(chapterId)) continue;

    const title = titleFromRow(row.cells, null, chapterId);
    if (isBadChapterTitle(title)) continue;

    const url = jjwxcChapterUrl(bookUrl, chapterId);
    if (!url) continue;

    seen.add(chapterId);
    chapters.push({
      chapterId,
      title,
      url
    });
  }

  chapters.sort((a, b) => a.chapterId - b.chapterId);
  return uniqueByUrl(chapters).map((chapter, index) => ({
    index,
    title: chapter.title,
    url: chapter.url,
    pageUrls: [],
    content: "",
    status: "pending",
    error: ""
  }));
}

async function chapterTitleFromPage(page, fallbackTitle) {
  const selectors = [
    "h1",
    "h2",
    "h3",
    ".chapter-title",
    ".noveltext",
    "td"
  ];

  for (const selector of selectors) {
    const text = await page.locator(selector).first().innerText({ timeout: 500 }).catch(() => "");
    const lines = normalizeWhitespace(text).split("\n").map((line) => line.trim()).filter(Boolean);
    const title = lines.find((line) => /第\s*[一二三四五六七八九十百千万零〇两\d]+\s*[章节卷回集部篇]/.test(line))
      || lines.find((line) => line && fallbackTitle && line.includes(fallbackTitle));
    if (title && !isBadChapterTitle(title)) return cleanChapterTitle(title);
  }

  return fallbackTitle || "Untitled chapter";
}

function cleanJjwxcContent(text, chapterTitle) {
  const titleKey = normalizeWhitespace(chapterTitle).replace(/\s+/g, "");
  const lines = normalizeWhitespace(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  let start = 0;
  const titleIndex = lines.findIndex((line) => {
    const key = normalizeWhitespace(line).replace(/\s+/g, "");
    return titleKey && (key === titleKey || key.includes(titleKey));
  });
  if (titleIndex >= 0) start = titleIndex + 1;

  const bodyLines = [];
  for (const line of lines.slice(start)) {
    if (SHELL_LINE_PATTERN.test(line)) break;
    bodyLines.push(line);
  }

  return cleanText(bodyLines.join("\n"), chapterTitle);
}

async function extractChapterContent(page, chapterTitle) {
  const candidates = [];
  for (const selector of [".noveltext", "#noveltext", "#oneboolt", "#content", "td", "article", "main"]) {
    const text = await page.locator(selector).first().innerText({ timeout: 800 }).catch(() => "");
    if (text) candidates.push(text);
  }
  candidates.push(await findBestTextBlock(page));

  for (const candidate of candidates) {
    const content = cleanJjwxcContent(candidate, chapterTitle);
    if (content.replace(/\s+/g, "").length >= MIN_CONTENT_LENGTH) return content;
  }
  return "";
}

const jjwxcParser = {
  id: "jjwxc",
  version: "1",
  name: "晋江文学城 parser",

  match(url) {
    try {
      return isJjwxcHost(new URL(url).hostname);
    } catch {
      return false;
    }
  },

  async parseBook(page, sourceUrl) {
    const bookUrl = normalizeJjwxcBookUrl(sourceUrl);
    if (!bookUrl) {
      throw new Error("晋江链接缺少 novelid，无法识别作品目录。");
    }

    if ((page.url() || "").replace(/#.*$/, "") !== bookUrl) {
      await page.goto(bookUrl, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    }

    const pageTitle = await getTitle(page);
    const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
    const metadata = metadataFromBody(body, pageTitle);
    const chapters = await collectJjwxcChapters(page, bookUrl);
    if (chapters.length === 0) {
      throw new Error("晋江作品页没有识别到章节目录。");
    }

    return {
      title: metadata.title,
      author: metadata.author,
      description: "",
      sourceUrl: bookUrl,
      parserId: this.id,
      parserVersion: this.version,
      chapters
    };
  },

  async parseChapter(page, chapter) {
    const title = await chapterTitleFromPage(page, chapter.title);
    const content = await extractChapterContent(page, title);
    return {
      title,
      content
    };
  },

  async findChapterPages(_page, chapter) {
    return [chapter.url];
  }
};

module.exports = {
  chapterIdFromUrl,
  isJjwxcHost,
  jjwxcParser,
  novelIdFromUrl,
  normalizeJjwxcBookUrl
};
