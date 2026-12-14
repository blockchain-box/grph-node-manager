import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";

// Public, static examples only. Browsers cannot attach dashboard session headers to images.
export async function serveGuideImage(path: string, response: ServerResponse) {
  const match = /^\/api\/node-guide\/([a-z]+\.png)$/.exec(path);
  if (!match) return response.writeHead(404).end();
  try {
    const bytes = await readFile(new URL("../guide/" + match[1], import.meta.url));
    response.writeHead(200, {
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-cache",
    });
    response.end(bytes);
  } catch {
    response.writeHead(404).end();
  }
}
