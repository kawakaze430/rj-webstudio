import { Resolver } from "node:dns/promises";
import type { Client } from "@webstudio-is/postgrest/index.server";
import type { AppContext } from "@webstudio-is/trpc-interface/index.server";
import env from "~/env/env.server";

const dns = new Resolver({ timeout: 2000, tries: 2 });

const hasOwnershipRecord = async (domain: string, txtRecord: string) => {
  const records = await dns
    .resolveTxt(`_webstudio_is.${domain}`)
    .catch(() => []);
  return records.some((segments) => segments.join("") === txtRecord);
};

export const createLocalDomainClient = (
  database: Client
): AppContext["domain"]["domainTrpc"] => ({
  create: {
    mutate: async ({ domain, txtRecord }) =>
      (await hasOwnershipRecord(domain, txtRecord))
        ? { success: true }
        : {
            success: false,
            error: "The DNS ownership TXT record was not found.",
          },
  },
  refresh: { mutate: async () => ({ success: true }) },
  remove: { mutate: async () => ({ success: true }) },
  getStatus: {
    query: async ({ domain }) => {
      const { data, error } = await database
        .from("Domain")
        .select("txtRecord,ProjectDomain(cname,txtRecord)")
        .eq("domain", domain)
        .maybeSingle();
      if (
        error ||
        !data?.txtRecord ||
        !(await hasOwnershipRecord(domain, data.txtRecord))
      ) {
        return {
          success: true,
          data: {
            status: "error",
            error: "The DNS ownership TXT record was not found.",
          },
        };
      }
      const targets = new Set(
        data.ProjectDomain.filter(
          (entry) => entry.txtRecord === data.txtRecord
        ).map((entry) =>
          `${entry.cname}.customers.${env.PUBLISHER_HOST}`.toLowerCase()
        )
      );
      const cnames = await dns.resolveCname(domain).catch(() => []);
      return {
        success: true,
        data: {
          status: cnames.some((cname) =>
            targets.has(cname.toLowerCase().replace(/\.$/, ""))
          )
            ? "active"
            : "pending",
        },
      };
    },
  },
});
