#!/usr/bin/env node
// Checks relative markdown links [text](path) in docs/**/*.md and the root *.md files.
// Ignores URLs with a scheme (http, https, file, mailto, ...), anchor-only links, and links
// inside fenced code blocks or inline code. Strips #anchors and ?queries before resolving.
// Exit code 1 lists every broken link as file:line -> target.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Links allowed to be broken, each as "relative/file.md -> target" with a reason. Keep it empty.
export const ALLOW_LIST = new Map([]);

// Files the Docker build context leaves out on purpose (.dockerignore): a link to one is
// not broken when the file is absent, as inside the test image. Supports the *, ** and ? patterns; negations are ignored.
function dockerIgnored(root) {
  const file = path.join(root, ".dockerignore");
  if (!existsSync(file)) return () => false;
  const toRegExp = pattern =>
    new RegExp(
      `^${pattern
        .replace(/^\//, "")
        .replace(/\/$/, "")
        .split("**")
        .map(part =>
          part
            .replace(/[.+^${}()|[\]\\]/g, "\\$&")
            .replace(/\*/g, "[^/]*")
            .replace(/\?/g, "[^/]")
        )
        .join(".*")}(/.*)?$`
    );
  const patterns = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("#") && !line.startsWith("!"))
    .map(toRegExp);
  return relative => patterns.some(pattern => pattern.test(relative));
}

function collectMarkdown(root) {
  const files = [];
  for (const name of readdirSync(root)) {
    const full = path.join(root, name);
    if (name.endsWith(".md") && statSync(full).isFile()) files.push(full);
  }
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (name.endsWith(".md")) files.push(full);
    }
  };
  const docs = path.join(root, "docs");
  if (existsSync(docs)) walk(docs);
  return files;
}

export function findBrokenLinks(root = defaultRoot) {
  const broken = [];
  const ignored = dockerIgnored(root);
  for (const file of collectMarkdown(root)) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    let fenced = false;
    lines.forEach((rawLine, index) => {
      if (/^\s*(```|~~~)/.test(rawLine)) {
        fenced = !fenced;
        return;
      }
      if (fenced) return;
      const line = rawLine.replace(/`[^`]*`/g, "");
      for (const match of line.matchAll(/\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g)) {
        let target = match[1].replace(/^<|>$/g, "");
        if (
          !target ||
          target.startsWith("#") ||
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) ||
          target.startsWith("//")
        )
          continue;
        target = target.split("#")[0].split("?")[0];
        if (!target) continue;
        try {
          target = decodeURIComponent(target);
        } catch {
          /* keep raw */
        }
        const resolved = target.startsWith("/")
          ? path.join(root, target)
          : path.resolve(path.dirname(file), target);
        if (existsSync(resolved)) continue;
        if (ignored(path.relative(root, resolved).split(path.sep).join("/"))) continue;
        const rel = path.relative(root, file).split(path.sep).join("/");
        if (ALLOW_LIST.has(`${rel} -> ${match[1]}`)) continue;
        broken.push({ file: rel, line: index + 1, target: match[1] });
      }
    });
  }
  return broken;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const broken = findBrokenLinks();
  if (broken.length) {
    console.error(`Broken markdown links: ${broken.length}`);
    for (const item of broken) console.error(`${item.file}:${item.line} -> ${item.target}`);
    process.exit(1);
  }
  console.log("Doc links OK");
}
