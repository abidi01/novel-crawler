const { execSync } = require("child_process");
const { join, resolve } = require("path");
const { readdirSync, statSync } = require("fs");

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (name === "node_modules") continue;
      files.push(...walk(full));
    } else if (name.endsWith(".js")) {
      files.push(full);
    }
  }
  return files;
}

const projectRoot = resolve(__dirname, "..");
const sourceDir = join(projectRoot, "src");
const files = walk(sourceDir);

if (files.length === 0) {
  console.log("No JavaScript files found in src/.");
  process.exit(0);
}

let failed = false;
for (const file of files) {
  try {
    execSync(`node --check ${JSON.stringify(file)}`, { stdio: ["ignore", "inherit", "inherit"] });
  } catch (error) {
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
