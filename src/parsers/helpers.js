function absoluteUrl(href, baseUrl) {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return null;
  }
}

function uniqueByUrl(items) {
  const seen = new Set();
  return items.filter((item) => {
    if (!item.url || seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });
}

async function getTitle(page) {
  return page.title().catch(() => "");
}

function normalizeText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function looksLikeChapterTitle(text) {
  const value = normalizeText(text);
  if (!value || value.length > 80) return false;
  if (/(小说网|文学网|中文网|阅读网|书城)$/.test(value)) return false;
  
  // 1. 标准格式：第X章
  if (/第\s*[一二三四五六七八九十百千万\d]+\s*[章节卷回集部篇]/.test(value)) return true;
  
  // 2. 序号开头：123. 章节名 或 123 章节名
  if (/^\s*[一二三四五六七八九十百千万\d]+[、.．\-\s]\s*\S+/.test(value)) return true;
  
  // 3. 纯序号加简短描述 (常见于列表)
  if (/^\s*\d{1,4}\s+\S{1,}/.test(value)) return true;
  
  // 4. 特殊关键词开头
  if (/^(正文|分卷|章节|目录|序章|尾声|番外|结局|最终章|第)\s*\d*/.test(value)) return true;

  return false;
}

module.exports = {
  absoluteUrl,
  getTitle,
  looksLikeChapterTitle,
  normalizeText,
  uniqueByUrl
};
