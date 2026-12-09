import { defineConfig } from "vitest/config";

const executablePath = process.env.ANIMATION_TEST_CHROMIUM;

export default defineConfig({
  optimizeDeps: { include: ["react/jsx-dev-runtime"] },
  resolve: { conditions: ["webstudio"] },
  ssr: { resolve: { conditions: ["webstudio"] } },
  test: {
    workspace: [
      {
        extends: "./vitest.config.ts",
        test: {
          include: ["src/**/*.test.tsx"],
          exclude: ["src/**/*.browser.test.tsx"],
          name: "unit",
        },
      },
      {
        extends: "./vitest.config.ts",
        test: {
          include: ["src/**/*.browser.test.tsx"],
          name: "browser",
          browser: {
            provider: "playwright",
            enabled: true,
            headless: true,
            screenshotFailures: false,
            instances: [
              {
                browser: "chromium",
                launch: executablePath ? { executablePath } : undefined,
              },
            ],
          },
        },
      },
    ],
  },
});
