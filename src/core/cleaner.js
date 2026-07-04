const NAVIGATION_PATTERNS = [
  /^上一章/,
  /^下一章/,
  /^上一页/,
  /^下一页/,
  /^下页$/,
  /^返回目录$/,
  /^章节目录$/,
  /^目录$/,
  /^加入书签$/,
  /^加入书架$/,
  /^保存书签$/,
  /^存书签/,
  /^推荐本书$/,
  /^手机阅读$/,
  /^手机访问$/,
  /^小说详情$/,
  /^最新网址$/,
  /^关灯$/,
  /^护眼$/,
  /^字体[:：]?$/,
  /^[大中小]$/,
  /^第\s*\d+\s*页$/,
  /^\d+\s*\/\s*\d+$/,
  /^上一章\s*章节目录\s*保存书签\s*下一章$/,
  /^上一章章节目录保存书签下一章$/,
  /^请勿开启浏览器阅读模式/,
  /^退出浏览器阅读模式/,
  /^.*\s[>＞]\s.*[>＞]\s.*$/,
  /^您查询的关键词是[:：]/,
  /^如果打开速度慢/,
  /^百度快照谨为/,
  /^好色客$/,
  /^当前位置[:：]/,
  /^.*(小说网|文学网|中文网|阅读网|书城)\s*[>＞].*$/,
  /^作者[:：]/,
  /^字数[:：]/,
  /^【[^】]{1,80}】$/
];

const INLINE_NOISE_PATTERNS = [
  /请收藏本站.*$/i,
  /最新网址.*$/i,
  /手机用户请浏览.*$/i,
  /本章未完.*下一页.*$/i,
  /请勿开启浏览器阅读模式.*$/i,
  /退出浏览器阅读模式.*$/i,
  /\(百度和网页[^)]*不代表被搜索网站的即时页面。\)/g
];

const TRAILING_SECTION_PATTERNS = [
  /^相邻推荐[:：]?/,
  /^相邻小说[:：]?/,
  /^相关推荐[:：]?/,
  /^相关小说[:：]?/,
  /^猜你喜欢[:：]?/,
  /^热门小说[:：]?/,
  /^已完结热门小说推荐/,
  /^最新小说/,
  /^更多推荐/,
  /^同类推荐/,
  /^书友推荐/,
  /^推荐阅读/,
  /^你可能还喜欢/,
  /^看过此书的人还看过/,
  /^本周强推/,
  /^排行榜/,
  /^评论$/,
  /^发表评论$/,
  /^封面推荐$/,
  /^搜索$/,
  /^网站首页$/,
  /^小说分类$/,
  /^会员书架$/,
  /^阅读记录$/,
  /^>>>.*动态/
];

const TEXT_CUT_MARKERS = [
  "相邻推荐:",
  "相邻推荐：",
  "相邻小说",
  "相关推荐",
  "相关小说",
  "猜你喜欢",
  "已完结热门小说推荐",
  "热门小说推荐",
  "上一章章节目录保存书签下一章",
  "上一章 章节目录 保存书签 下一章"
];

const PAGE_SUFFIX_PATTERN = /\s*[（(]\s*第\s*\d+\s*页\s*[）)]\s*$/;
const PLAIN_PAGE_SUFFIX_PATTERN = /\s*第\s*\d+\s*页\s*$/;

function normalizeWhitespace(text) {
  return String(text || "")
    .replace(/\u00a0/g, " ")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripPageSuffix(text) {
  return normalizeWhitespace(text)
    .replace(PAGE_SUFFIX_PATTERN, "")
    .replace(PLAIN_PAGE_SUFFIX_PATTERN, "")
    .trim();
}

function truncateTextAtMarkers(text) {
  const value = String(text || "");
  const indexes = TEXT_CUT_MARKERS
    .map((marker) => value.indexOf(marker))
    .filter((index) => {
      if (index <= 0) return false;
      const before = value.slice(0, index).replace(/\s+/g, "");
      return before.length >= 120;
    });
  if (!indexes.length) return value;
  return value.slice(0, Math.min(...indexes));
}

function isNavigationLine(line) {
  const value = line.trim();
  if (!value) return true;
  return NAVIGATION_PATTERNS.some((pattern) => pattern.test(value));
}

function isChapterTitleLine(line, chapterTitle) {
  const title = stripPageSuffix(chapterTitle);
  if (!title) return false;
  return stripPageSuffix(line) === title;
}

function truncateTrailingSections(lines) {
  const result = [];
  for (const line of lines) {
    const value = line.trim();
    if (result.length >= 1 && TRAILING_SECTION_PATTERNS.some((pattern) => pattern.test(value))) {
      break;
    }
    result.push(line);
  }
  return result;
}

function cleanText(text, chapterTitle = "") {
  const title = stripPageSuffix(chapterTitle);
  const seenTitle = new Set();
  const lines = truncateTrailingSections(normalizeWhitespace(truncateTextAtMarkers(text)).split("\n"));

  return lines
    .map((line) => INLINE_NOISE_PATTERNS.reduce((value, pattern) => value.replace(pattern, ""), line))
    .map((line) => line.trim())
    .filter((line) => {
      if (isNavigationLine(line)) return false;
      if (isChapterTitleLine(line, title)) {
        if (seenTitle.has(line)) return false;
        seenTitle.add(line);
        return false;
      }
      return true;
    })
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function mergeChapterPages(pages, chapterTitle = "") {
  const sections = pages
    .map((page) => cleanText(page, chapterTitle))
    .filter(Boolean);

  const merged = [];
  const seen = new Set();
  for (const section of sections) {
    const key = section.replace(/\s+/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(section);
  }
  return merged.join("\n\n");
}

function sanitizeFilename(name) {
  return String(name || "novel")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[^\p{L}\p{N}\p{Script=Han}\s._()[\]【】《》-]/gu, "_")
    .replace(/_+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "novel";
}

module.exports = {
  cleanText,
  mergeChapterPages,
  normalizeWhitespace,
  sanitizeFilename
};
