const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

function cacheKey(url) {
  return crypto.createHash("sha1").update(url).digest("hex");
}

class CrawlStorage {
  constructor(baseDir) {
    this.baseDir = baseDir;
  }

  async load(url) {
    const file = this.fileFor(url);
    try {
      return JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      return null;
    }
  }

  async save(url, data) {
    await ensureDir(this.baseDir);
    await fs.writeFile(this.fileFor(url), JSON.stringify(data, null, 2), "utf8");
  }

  fileFor(url) {
    return path.join(this.baseDir, `${cacheKey(url)}.json`);
  }
}

module.exports = {
  CrawlStorage,
  ensureDir
};
