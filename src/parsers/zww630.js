const { absoluteUrl } = require("./helpers");
const { cleanText, normalizeWhitespace } = require("../core/cleaner");
const { findBestTextBlock } = require("./generic");

const SITE_NAME_PATTERN = /630\u4e2d\u6587\u7f51|630zww/i;
const WARNING_PATTERN = /请勿开启浏览器阅读模式|退出浏览器阅读模式/;
const AUTHOR_PATTERN = /\n([^\n]+?)\s+\u8457/;
const MIN_CONTENT_LENGTH = 80;
const PAGE_SUFFIX_PATTERN = /[（(]\s*第\s*\d+\s*页\s*[）)]/g;

const TITLE_MARKERS = [
  "\u7ae0\u8282\u76ee\u5f55",
  "\u6700\u65b0\u7ae0\u8282",
  "\u5c0f\u8bf4\u514d\u8d39\u5168\u6587\u9605\u8bfb",
  "\u514d\u8d39\u9605\u8bfb",
  "_630\u4e2d\u6587\u7f51"
];

const BODY_END_PATTERNS = [
  /^\u76ee\u5f55$/,
  /^\u5b58\u4e66\u7b7e$/,
  /^保存书签$/,
  /^章节目录$/,
  /^上一章\s*章节目录\s*保存书签\s*下一章$/,
  /^上一章章节目录保存书签下一章$/,
  /^\u5c01\u9762\u63a8\u8350$/,
  /^相邻推荐[:：]?/,
  /^\u76f8\u90bb\u5c0f\u8bf4$/,
  /^已完结热门小说推荐/,
  /^热门小说推荐/,
  /^相关推荐[:：]?/,
  /^相关小说[:：]?/,
  /^\u641c\s*\u7d22$/,
  /^\u7f51\u7ad9\u9996\u9875$/,
  WARNING_PATTERN
];

const NON_CHAPTER_LINK_TEXT = new Set([
  "\u5f00\u59cb\u9605\u8bfb",
  "\u6700\u8fd1\u66f4\u65b0",
  "\u5c0f\u8bf4\u8be6\u60c5",
  "\u52a0\u5165\u4e66\u67b6"
]);

function bookIdFromUrl(url) {
  try {
    const match = new URL(url).pathname.match(/\/kan\/(\d+)/);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

function chapterIdFromUrl(url, bookId) {
  try {
    const match = new URL(url).pathname.match(new RegExp(`/kan/${bookId}_(\\d+)\\.html$`));
    return match ? Number(match[1]) : 0;
  } catch {
    return 0;
  }
}

function catalogCandidates(url) {
  const id = bookIdFromUrl(url);
  if (!id) return [url];
  return [
    new URL(`/kan/${id}/1.html`, url).toString(),
    new URL(`/kan/${id}.html`, url).toString(),
    url
  ];
}

function cleanChapterTitle(text) {
  return normalizeWhitespace(text)
    .replace(/\uff08\u7b2c\s*\d+\s*\u9875\uff09/g, "")
    .replace(/\(\u7b2c\s*\d+\s*\u9875\)/g, "")
    .trim();
}

function cleanBookTitleFromTitle(text) {
  let title = normalizeWhitespace(text);
  for (const marker of TITLE_MARKERS) {
    const index = title.indexOf(marker);
    if (index >= 0) title = title.slice(0, index);
  }
  return title.replace(/[_-]+$/g, "").trim();
}

function isBadBookTitle(title) {
  const value = normalizeWhitespace(title);
  return !value || SITE_NAME_PATTERN.test(value) || value.length < 2;
}

function isBadChapterTitle(title) {
  const value = normalizeWhitespace(title);
  return !value || SITE_NAME_PATTERN.test(value) || value.length < 2 || /^\d{2,}$/.test(value);
}

function comparableTitle(text) {
  return normalizeWhitespace(text)
    .replace(PAGE_SUFFIX_PATTERN, "")
    .replace(/\s+/g, "")
    .trim();
}

function isTopNavigationLine(line) {
  const value = normalizeWhitespace(line).replace(/\s+/g, "");
  return value === "上一章章节目录保存书签下一章";
}

function isShellLine(line, chapterTitle) {
  const value = normalizeWhitespace(line);
  if (!value) return true;
  if (WARNING_PATTERN.test(value)) return true;
  if (isTopNavigationLine(value)) return true;

  const title = comparableTitle(chapterTitle);
  const comparable = comparableTitle(value);
  if (title && comparable === title) return true;
  if (title && comparable.endsWith(`>${title}`)) return true;
  return SITE_NAME_PATTERN.test(value) && value.includes(">");
}

function hasUsefulContent(text, chapterTitle) {
  const lines = normalizeWhitespace(text)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !isShellLine(line, chapterTitle));
  const compactLength = lines.join("").replace(/\s+/g, "").length;
  return compactLength >= MIN_CONTENT_LENGTH && lines.some((line) => line.length >= 20);
}

function titleFromContent(content) {
  const firstLine = normalizeWhitespace(content)
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine || firstLine.length > 80) return "";
  if (/^第\s*[\d一二三四五六七八九十百千万零〇两]+\s*[章节回卷集部篇]/.test(firstLine)) {
    return firstLine;
  }
  return "";
}

function metadataFromBody(body) {
  const lines = normalizeWhitespace(body)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const authorIndex = lines.findIndex((line) => /\s+\u8457$/.test(line));
  const author = authorIndex >= 0 ? lines[authorIndex].replace(/\s+\u8457$/, "").trim() : "";
  const title = authorIndex > 0 ? lines[authorIndex - 1] : "";
  return { title, author };
}

async function pageLinks(page) {
  return page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
    href: node.getAttribute("href"),
    text: (node.textContent || "").trim()
  }))).catch(() => []);
}

async function collectChaptersFromPage(page, sourceUrl) {
  const bookId = bookIdFromUrl(sourceUrl);
  const seen = new Set();
  const chapters = [];

  for (const link of await pageLinks(page)) {
    const text = normalizeWhitespace(link.text);
    if (NON_CHAPTER_LINK_TEXT.has(text)) continue;

    const url = absoluteUrl(link.href, page.url());
    if (!url || seen.has(url)) continue;
    const chapterId = chapterIdFromUrl(url, bookId);
    if (!chapterId) continue;

    seen.add(url);
    chapters.push({
      chapterId,
      title: text || `Chapter ${chapters.length + 1}`,
      url
    });
  }

  chapters.sort((a, b) => a.chapterId - b.chapterId);
  return chapters.map((chapter, index) => ({
    index,
    title: chapter.title,
    url: chapter.url,
    pageUrls: [],
    content: "",
    status: "pending",
    error: ""
  }));
}

function clean630BodyText(text, chapterTitle) {
  const lines = normalizeWhitespace(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  let start = 0;
  const chapterTitleKey = comparableTitle(chapterTitle);
  const titleIndex = lines.findIndex((line) => chapterTitleKey && comparableTitle(line).includes(chapterTitleKey));
  if (titleIndex >= 0) start = titleIndex + 1;

  while (start < lines.length && isShellLine(lines[start], chapterTitle)) {
    start += 1;
  }

  let end = -1;
  if (end < 0) {
    end = lines.findIndex((line, index) => (
      index > start && BODY_END_PATTERNS.some((pattern) => pattern.test(line))
    ));
  }

  const bodyLines = lines
    .slice(start, end >= 0 ? end : undefined)
    .filter((line) => !isShellLine(line, chapterTitle));

  return cleanText(bodyLines.join("\n"), chapterTitle);
}

async function extractBodyText(page, chapterTitle) {
  for (const selector of ["#txt", ".txt"]) {
    const text = await page.locator(selector).first().innerText({ timeout: 5000 }).catch(() => "");
    const cleaned = clean630BodyText(text, chapterTitle);
    if (hasUsefulContent(cleaned, chapterTitle)) return cleaned;
  }

  const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
  const cleanedBody = clean630BodyText(body, chapterTitle);
  if (/将本站设为首页|收藏630中文网|登录注册|630中文网/.test(cleanedBody) && cleanedBody.length < 120) {
    const fallback = await findBestTextBlock(page);
    const cleanedFallback = cleanText(fallback, chapterTitle);
    return hasUsefulContent(cleanedFallback, chapterTitle) ? cleanedFallback : "";
  }
  if (hasUsefulContent(cleanedBody, chapterTitle)) return cleanedBody;

  const fallback = await findBestTextBlock(page);
  const cleanedFallback = cleanText(fallback, chapterTitle);
  return hasUsefulContent(cleanedFallback, chapterTitle) ? cleanedFallback : "";
}

const zww630Parser = {
  id: "630zww",
  version: "10",
  name: "630中文网 parser",
  crawlHeadless: true,

  match(url) {
    try {
      return new URL(url).hostname.includes("630zww.cc");
    } catch {
      return false;
    }
  },

  async parseBook(page, sourceUrl) {
    let chapters = [];
    for (const candidate of catalogCandidates(sourceUrl)) {
      await page.goto(candidate, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
      chapters = await collectChaptersFromPage(page, sourceUrl);
      if (chapters.length > 0) break;
    }

    const h1 = await page.locator("h1").first().innerText({ timeout: 1500 }).catch(() => "");
    const pageTitle = await page.title().catch(() => "");
    const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
    const bodyMeta = metadataFromBody(body);
    const authorMatch = body.match(AUTHOR_PATTERN);
    const author = bodyMeta.author || (authorMatch ? authorMatch[1].trim() : "");
    const titleCandidates = [
      cleanBookTitleFromTitle(pageTitle),
      bodyMeta.title,
      normalizeWhitespace(h1)
    ].filter((title) => !isBadBookTitle(title));
    const title = titleCandidates[0] || "630中文网小说";

    if (chapters.length === 0) {
      throw new Error("630中文网目录页没有识别到章节链接。");
    }

    return {
      title,
      author,
      description: "",
      sourceUrl,
      parserId: this.id,
      parserVersion: this.version,
      chapters
    };
  },

  async parseChapter(page, chapter) {
    const h1 = await page.locator("h1").first().innerText({ timeout: 1500 }).catch(() => "");
    const parsedTitle = cleanChapterTitle(h1);
    const initialTitle = isBadChapterTitle(parsedTitle) ? chapter.title : parsedTitle || chapter.title;
    const content = await extractBodyText(page, initialTitle);
    const contentTitle = titleFromContent(content);
    const title = contentTitle || initialTitle;
    return {
      title,
      content
    };
  },

  async findChapterPages(page, chapter) {
    const current = page.url() || chapter.url;
    const pageUrls = (await pageLinks(page))
      .filter((link) => /^(\u7b2c)?\s*\d+\s*\u9875$/.test(link.text) || /^\u4e0b\u4e00\u9875$/.test(link.text))
      .map((link) => absoluteUrl(link.href, current))
      .filter(Boolean);

    return [...new Set([chapter.url, ...pageUrls])];
  }
};

module.exports = {
  bookIdFromUrl,
  chapterIdFromUrl,
  zww630Parser
};
