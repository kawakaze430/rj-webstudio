// Load the generated CommonJS runtime with Node so its native engine and
// schema resolve relative to the generated client, even in an ESM server.
import client from "./src/__generated__/index.js";

export const { PrismaClient, Prisma } = client;
