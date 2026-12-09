import { publishedOrigin } from "@webstudio-is/domain";

const ensureProtocol = (domain: string) =>
  new URL(/^https?:\/\//i.test(domain) ? domain : publishedOrigin(domain));

export const getPublishUrl = ({
  domain,
  pathname,
  password,
  username,
}: {
  domain: string;
  pathname: string;
  username?: string;
  password?: string;
}) => {
  const url = ensureProtocol(domain);
  url.pathname = pathname || "/";

  if (username && password) {
    url.username = username;
    url.password = password;
  }

  return url;
};
