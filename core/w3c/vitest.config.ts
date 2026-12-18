export default {
  test: {
    environment: "node",
    include: ["core/w3c/__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["core/w3c/*.ts"],
      exclude: ["core/w3c/vitest.config.ts", "core/w3c/__tests__/**"],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 80,
        statements: 85,
      },
    },
  },
};
