import path from "node:path";

export default {
  resolve: {
    alias: {
      "~": path.resolve(process.cwd(), "apps/builder/app"),
      "@webstudio-is/prisma-client": path.resolve(
        process.cwd(),
        "packages/prisma-client/src/prisma.ts"
      ),
    },
  },
  test: {
    environment: "node",
    include: ["apps/builder/app/services/r05-batch10/__tests__/**/*.test.ts"],
  },
};
