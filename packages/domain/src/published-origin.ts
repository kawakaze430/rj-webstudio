export const publishedOrigin = (host: string) =>
  /(?:^|\.)localhost(?::\d+)?$/.test(host)
    ? `http://${host}`
    : `https://${host}`;
