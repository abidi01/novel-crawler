const path = require("path");
const JSZip = require("jszip");
const { writeEpub } = require("./epub");
const { ensureDir } = require("./storage");
const { sanitizeFilename } = require("./cleaner");
const { writeFileAvoidingBusy } = require("./output-file");

function successfulChapters(book) {
  const chapters = book.chapters.filter((chapter) => chapter.status === "done" && chapter.content);
  if (chapters.length === 0) {
    throw new Error("No successful chapters to export. Document was not generated.");
  }
  return chapters;
}

function escapeXml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function docxParagraph(text, style = "") {
  const styleXml = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${styleXml}<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function textLines(book, chapters) {
  const parts = [
    book.title || "Untitled",
    book.author ? `作者：${book.author}` : "",
    book.sourceUrl ? `来源：${book.sourceUrl}` : "",
    ""
  ].filter((line, index) => line || index === 3);

  for (const chapter of chapters) {
    parts.push(chapter.title, "", chapter.content, "");
  }
  return parts;
}

async function writeTxt(book, outputDir) {
  await ensureDir(outputDir);
  const chapters = successfulChapters(book);
  const outputPath = path.join(outputDir, `${sanitizeFilename(book.title || "novel")}.txt`);
  return writeFileAvoidingBusy(outputPath, `\uFEFF${textLines(book, chapters).join("\r\n")}`, "utf8");
}

async function writeDocx(book, outputDir) {
  await ensureDir(outputDir);
  const chapters = successfulChapters(book);
  const outputPath = path.join(outputDir, `${sanitizeFilename(book.title || "novel")}.docx`);
  const zip = new JSZip();
  const body = [
    docxParagraph(book.title || "Untitled", "Title"),
    book.author ? docxParagraph(`作者：${book.author}`) : "",
    book.sourceUrl ? docxParagraph(`来源：${book.sourceUrl}`) : "",
    ...chapters.flatMap((chapter) => [
      docxParagraph(chapter.title, "Heading1"),
      ...String(chapter.content)
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => docxParagraph(line))
    ])
  ].filter(Boolean).join("");

  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body}
    <w:sectPr/>
  </w:body>
</w:document>`);
  zip.file("word/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
</w:styles>`);

  const data = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE"
  });
  return writeFileAvoidingBusy(outputPath, data);
}

async function writeBook(book, outputDir, format = "epub") {
  const normalized = String(format || "epub").toLowerCase();
  if (normalized === "txt") return writeTxt(book, outputDir);
  if (normalized === "docx" || normalized === "word") return writeDocx(book, outputDir);
  return writeEpub(book, outputDir);
}

module.exports = {
  writeBook,
  writeDocx,
  writeTxt
};
