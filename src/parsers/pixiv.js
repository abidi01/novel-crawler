const { cleanText } = require("../core/cleaner");

function pixivNovelId(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes("pixiv.net")) return "";
    if (!parsed.pathname.includes("/novel/show.php")) return "";
    return parsed.searchParams.get("id") || "";
  } catch {
    return "";
  }
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/&quot;/g, "\"")
    .replace(/&#34;/g, "\"")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'");
}

function normalizePixivTitle(title, id) {
  return String(title || "")
    .replace(/\s*[-|]\s*pixiv.*$/i, "")
    .replace(/\s*\/\s*.+?の小説.*$/i, "")
    .replace(/\s+/g, " ")
    .trim() || `Pixiv novel ${id}`;
}

function normalizePixivText(text) {
  return String(text || "")
    .replace(/\[newpage\]/gi, "\n\n")
    .replace(/\[chapter:([^\]]+)\]/gi, "\n\n$1\n")
    .replace(/\[jump:[^\]]+\]/gi, "")
    .replace(/\[pixivimage:[^\]]+\]/gi, "")
    .replace(/\[\[rb:([^\s>]+)\s*>[^\]]+\]\]/gi, "$1")
    .replace(/\r/g, "\n")
    .trim();
}

function findNovelObject(value, id, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);

  if (id && value.novel && value.novel[id]) return value.novel[id];
  if (id && value.novels && value.novels[id]) return value.novels[id];
  if (value.title && (value.content || value.text) && (value.userName || value.author || value.description !== undefined)) {
    return value;
  }

  for (const child of Object.values(value)) {
    const found = findNovelObject(child, id, seen);
    if (found) return found;
  }
  return null;
}

async function getJsonFromMeta(page) {
  const content = await page.locator("#meta-preload-data").getAttribute("content", { timeout: 2500 }).catch(() => "");
  if (!content) return null;
  try {
    return JSON.parse(decodeHtml(content));
  } catch {
    return null;
  }
}

async function getJsonFromNextData(page) {
  const content = await page.locator("script#__NEXT_DATA__").textContent({ timeout: 1200 }).catch(() => "");
  if (!content) return null;
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

async function getMetaTitle(page, id) {
  for (const selector of [
    "meta[property='og:title']",
    "meta[name='twitter:title']"
  ]) {
    const content = await page.locator(selector).getAttribute("content", { timeout: 800 }).catch(() => "");
    if (content) return normalizePixivTitle(content, id);
  }
  const pageTitle = await page.title().catch(() => "");
  return normalizePixivTitle(pageTitle, id);
}

async function getJsonFromAjax(page, id) {
  if (!id) return null;
  return page.evaluate(async (novelId) => {
    const response = await fetch(`/ajax/novel/${novelId}?full=1`, {
      credentials: "include",
      headers: {
        Accept: "application/json"
      }
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data && data.error === false && data.body) return data.body;
    return null;
  }, id).catch(() => null);
}

async function extractPixivNovel(page, id) {
  await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});

  const ajaxNovel = await getJsonFromAjax(page, id);
  if (ajaxNovel) return ajaxNovel;

  for (const source of [await getJsonFromMeta(page), await getJsonFromNextData(page)]) {
    const novel = findNovelObject(source, id);
    if (novel) return novel;
  }

  return page.evaluate((novelId) => {
    const candidates = [
      window.__NEXT_DATA__,
      window.__PIXIV_CONTEXT__,
      window.pixiv,
      window.globalInitData
    ].filter(Boolean);

    const seen = new Set();
    function search(value) {
      if (!value || typeof value !== "object" || seen.has(value)) return null;
      seen.add(value);
      if (novelId && value.novel && value.novel[novelId]) return value.novel[novelId];
      if (novelId && value.novels && value.novels[novelId]) return value.novels[novelId];
      if (value.title && (value.content || value.text)) return value;
      for (const child of Object.values(value)) {
        const found = search(child);
        if (found) return found;
      }
      return null;
    }

    for (const candidate of candidates) {
      const found = search(candidate);
      if (found) return JSON.parse(JSON.stringify(found));
    }
    return null;
  }, id).catch(() => null);
}

async function fallbackText(page) {
  for (const selector of [
    "[data-testid='novel-content']",
    "article [style*='white-space']",
    "main [style*='white-space']",
    "article"
  ]) {
    const text = await page.locator(selector).first().innerText({ timeout: 1200 }).catch(() => "");
    if (text && text.trim().length > 80) return text;
  }
  return "";
}

const pixivParser = {
  id: "pixiv",
  version: "2",
  name: "Pixiv novel parser",

  match(url) {
    return Boolean(pixivNovelId(url));
  },

  async parseBook(page, sourceUrl) {
    const id = pixivNovelId(sourceUrl);
    const novel = await extractPixivNovel(page, id);
    const title = novel && novel.title ? normalizePixivTitle(novel.title, id) : await getMetaTitle(page, id);
    const author = (novel && (novel.userName || novel.author || novel.user && novel.user.name)) || "";
    const rawContent = novel && (novel.content || novel.text || novel.body);
    const content = cleanText(normalizePixivText(rawContent || await fallbackText(page)), title);

    return {
      title,
      author,
      description: novel && novel.description || "",
      sourceUrl,
      parserId: this.id,
      parserVersion: this.version,
      chapters: [{
        index: 0,
        title,
        url: sourceUrl,
        pageUrls: [sourceUrl],
        content,
        status: content ? "done" : "pending",
        error: content ? "" : "Pixiv novel content was not detected. Please log in with the auth browser and try again."
      }]
    };
  },

  async parseChapter(page, chapter) {
    const id = pixivNovelId(chapter.url);
    const novel = await extractPixivNovel(page, id);
    const title = novel && novel.title ? normalizePixivTitle(novel.title, id) : chapter.title;
    const rawContent = novel && (novel.content || novel.text || novel.body);
    return {
      title,
      content: cleanText(normalizePixivText(rawContent || await fallbackText(page)), title)
    };
  },

  async findChapterPages() {
    return [];
  }
};

module.exports = {
  pixivParser,
  pixivNovelId,
  normalizePixivText
};
