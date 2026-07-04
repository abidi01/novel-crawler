const { findContentText } = require("./generic");
const { getTitle } = require("./helpers");
const { cleanText } = require("../core/cleaner");

function normalizeTitle(title) {
  return String(title || "")
    .replace(/\s*[-_].*cool18.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

const cool18Parser = {
  id: "cool18",
  version: "1",
  name: "cool18 single-thread parser",

  match(url) {
    try {
      const parsed = new URL(url);
      return parsed.hostname.includes("cool18.com") && /threadview/i.test(parsed.search + parsed.pathname);
    } catch {
      return false;
    }
  },

  async parseBook(page, sourceUrl) {
    const pageTitle = normalizeTitle(await getTitle(page));
    const heading = await page.locator("h1, .thread-title, .subject, .title").first()
      .innerText({ timeout: 1000 })
      .catch(() => "");
    const title = normalizeTitle(heading || pageTitle) || "cool18 thread";

    return {
      title,
      author: "",
      description: "",
      sourceUrl,
      parserId: this.id,
      parserVersion: this.version,
      chapters: [{
        index: 0,
        title,
        url: sourceUrl,
        pageUrls: [],
        content: "",
        status: "pending",
        error: ""
      }]
    };
  },

  async parseChapter(page, chapter) {
    const rawText = await findContentText(page);
    return {
      title: chapter.title,
      content: cleanText(rawText, chapter.title)
    };
  },

  async findChapterPages() {
    return [];
  }
};

module.exports = {
  cool18Parser
};
