// Flattens a bookmarklet source file into a one-line javascript: URL.
// Multi-line JS can't be pasted into a browser's bookmark URL field.
import { readFileSync } from "node:fs";

const file = process.argv[2] || "scripts/chase-offers-bookmarklet.js";
const body = readFileSync(file, "utf8")
  .split("\n")
  .filter((line) => !/^\s*\/\//.test(line))
  .join("\n");

process.stdout.write("javascript:" + encodeURIComponent(body).replace(/%20/g, " ") + "\n");
