const { genericParser } = require("./generic");
const { absoluteUrl, getTitle, looksLikeChapterTitle, uniqueByUrl } = require("./helpers");

const whtouchParser = {
  id: "whtouch",
  name: "whtouch 专用解析器",
  match(url) {
    try {
      return new URL(url).hostname.includes("whtouch.com");
    } catch {
      return false;
    }
  },

  async parseBook(page, sourceUrl) {
    const pageUrl = page.url() || sourceUrl;
    const title = await page.locator("h1").first().innerText({ timeout: 1500 })
      .catch(async () => (await getTitle(page)).replace(/最新章节.*$/, "").trim());

    const authorText = await page.locator("body").innerText({ timeout: 2000 }).then((text) => {
      const match = text.match(/作者[：:]\s*([^\n\r]+)/);
      return match ? match[1].trim() : "";
    }).catch(() => "");

    const anchors = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
      href: node.getAttribute("href"),
      text: (node.textContent || "").trim()
    }))).catch(() => []);

    const chapters = uniqueByUrl(anchors
      .filter((item) => item.text && item.text.length < 90)
      .filter((item) => looksLikeChapterTitle(item.text))
      .map((item) => ({
        title: item.text,
        url: absoluteUrl(item.href, pageUrl)
      })));

    if (chapters.length < 2) {
      return genericParser.parseBook(page, sourceUrl);
    }

    return {
      title: title || "未命名小说",
      author: authorText,
      description: "",
      sourceUrl,
      parserId: this.id,
      chapters: chapters.map((chapter, index) => ({
        index,
        title: chapter.title,
        url: chapter.url,
        pageUrls: [],
        content: "",
        status: "pending",
        error: ""
      }))
    };
  },

  async parseChapter(page, chapter) {
    return genericParser.parseChapter(page, chapter);
  },

  async findChapterPages(page, chapter) {
    const urls = await genericParser.findChapterPages(page, chapter);

    const current = page.url() || chapter.url;
    const sameChapterPages = await page.$$eval("a[href]", (nodes) => nodes.map((node) => ({
      href: node.getAttribute("href"),
      text: (node.textContent || "").trim()
    }))).catch(() => []);

    const numbered = sameChapterPages
      .filter((item) => /^第?\s*\d+\s*页?$/.test(item.text) || /^\d+$/.test(item.text))
      .map((item) => absoluteUrl(item.href, current))
      .filter(Boolean);

    return [...new Set([...urls, ...numbered])];
  }
};

module.exports = {
  whtouchParser
};
