import { defineConfig } from "vitest/config";

const conditions = ["webstudio"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
});
