const fs = require("fs/promises");
const path = require("path");

const BUSY_FILE_CODES = new Set(["EBUSY", "EACCES", "EPERM"]);

function numberedPath(filePath, index) {
  const extension = path.extname(filePath);
  const base = extension ? filePath.slice(0, -extension.length) : filePath;
  return `${base} (${index})${extension}`;
}

function optionsForAttempt(options, exclusive) {
  if (!exclusive) return options;
  if (typeof options === "string") return { encoding: options, flag: "wx" };
  return { ...(options || {}), flag: "wx" };
}

async function writeFileAvoidingBusy(targetPath, data, options) {
  let lastBusyError = null;

  for (let index = 0; index < 100; index += 1) {
    const candidate = index === 0 ? targetPath : numberedPath(targetPath, index);
    try {
      await fs.writeFile(candidate, data, optionsForAttempt(options, index > 0));
      return candidate;
    } catch (error) {
      if (index > 0 && error.code === "EEXIST") continue;
      if (!BUSY_FILE_CODES.has(error.code)) throw error;
      lastBusyError = error;
    }
  }

  throw lastBusyError || new Error(`Unable to write output file: ${targetPath}`);
}

module.exports = {
  numberedPath,
  writeFileAvoidingBusy
};
