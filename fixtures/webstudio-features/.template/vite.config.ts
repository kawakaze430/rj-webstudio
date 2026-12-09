import { defineConfig } from "vite";
// @ts-ignore
import { reactRouter } from "@react-router/dev/vite";
// @ts-ignore
import { dedupeMeta } from "./proxy-emulator/dedupe-meta";

const conditions = ["webstudio"];

export default defineConfig({
  resolve: {
    conditions: [...conditions, "browser", "development|production"],
  },
  ssr: {
    resolve: {
      conditions: [...conditions, "node", "development|production"],
    },
  },
  plugins: [reactRouter(), dedupeMeta],
});
