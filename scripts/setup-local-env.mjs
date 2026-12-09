import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const base = new URL("../", import.meta.url);
const sample = await readFile(new URL(".env.example", base), "utf8");
const config = sample.replace(
  /=replace-with-generated-[a-z0-9-]+/g,
  () => `=${randomBytes(32).toString("hex")}`
);
try {
  await writeFile(new URL(".env", base), config, { flag: "wx", mode: 0o600 });
  console.info("Wrote .env");
} catch (error) {
  if (error.code !== "EEXIST") {
    throw error;
  }
  console.info("Using existing .env");
}
