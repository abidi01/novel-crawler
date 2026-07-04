const path = require("path");
const JSZip = require("jszip");
const { ensureDir } = require("./storage");
const { sanitizeFilename } = require("./cleaner");
const { writeFileAvoidingBusy } = require("./output-file");

function escapeXml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function textToParagraphs(text) {
  return String(text || "")
    .split(/\n{1,}/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<p>${escapeXml(line)}</p>`)
    .join("\n");
}

async function writeEpub(book, outputDir) {
  await ensureDir(outputDir);

  const zip = new JSZip();
  const safeTitle = sanitizeFilename(book.title || "novel");
  const outputPath = path.join(outputDir, `${safeTitle}.epub`);
  const chapters = book.chapters.filter((chapter) => chapter.status === "done" && chapter.content);
  if (chapters.length === 0) {
    throw new Error("No successful chapters to export. EPUB was not generated.");
  }

  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);

  zip.file("OEBPS/styles.css", `body { font-family: serif; line-height: 1.75; margin: 1em; }
h1 { font-size: 1.35em; line-height: 1.4; margin: 0 0 1em; }
p { margin: 0 0 0.85em; text-indent: 2em; }`);

  chapters.forEach((chapter, index) => {
    zip.file(`OEBPS/chapter-${index + 1}.xhtml`, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN">
<head>
  <title>${escapeXml(chapter.title)}</title>
  <link rel="stylesheet" href="styles.css" type="text/css"/>
</head>
<body>
  <h1>${escapeXml(chapter.title)}</h1>
  ${textToParagraphs(chapter.content)}
</body>
</html>`);
  });

  const manifestItems = chapters
    .map((_, index) => `<item id="chapter-${index + 1}" href="chapter-${index + 1}.xhtml" media-type="application/xhtml+xml"/>`)
    .join("\n    ");
  const spineItems = chapters
    .map((_, index) => `<itemref idref="chapter-${index + 1}"/>`)
    .join("\n    ");

  zip.file("OEBPS/content.opf", `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${escapeXml(book.sourceUrl || book.title)}</dc:identifier>
    <dc:title>${escapeXml(book.title)}</dc:title>
    <dc:creator>${escapeXml(book.author || "未知作者")}</dc:creator>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="styles.css" media-type="text/css"/>
    ${manifestItems}
  </manifest>
  <spine>
    ${spineItems}
  </spine>
</package>`);

  const navItems = chapters
    .map((chapter, index) => `<li><a href="chapter-${index + 1}.xhtml">${escapeXml(chapter.title)}</a></li>`)
    .join("\n      ");

  zip.file("OEBPS/nav.xhtml", `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-CN">
<head><title>${escapeXml(book.title)} 目录</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>${escapeXml(book.title)}</h1>
    <ol>
      ${navItems}
    </ol>
  </nav>
</body>
</html>`);

  const data = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE"
  });
  return writeFileAvoidingBusy(outputPath, data);
}

module.exports = {
  writeEpub
};
