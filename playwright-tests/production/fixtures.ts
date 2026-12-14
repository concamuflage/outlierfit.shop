import { expect } from "@playwright/test";
import { test as base, createBdd } from "playwright-bdd";

export const test = base.extend({
  /** Blocks writes and ad tracking, e.g. the OpenAI SDK never loads during production smoke runs. */
  context: async ({ context, baseURL }, provide) => {
    expect(baseURL).toBe("https://outlierfit.shop");
    const blocked: string[] = [];
    /** Suppresses tracking SDKs and known collection URLs, e.g. Google /ccm/collect never counts as a store write. */
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      // Discard the SDK as well as collection traffic so real production visits never count as ad activity.
      if (["https://bzrcdn.openai.com", "https://bzr.openai.com", "https://www.googletagmanager.com"].includes(url.origin)) {
        await route.abort("blockedbyclient");
        return;
      }
      // Page views generate these POSTs automatically; discard them so smoke runs do not pollute analytics.
      if (request.method() === "POST" && /^\/(?:g\/collect|rmkt\/collect\/\d+\/|ccm\/(?:s\/)?collect)$/.test(url.pathname)
        && ["https://www.google-analytics.com", "https://www.google.com"].includes(url.origin)) {
        await route.abort("blockedbyclient");
        return;
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) {
        blocked.push(`${request.method()} ${url.pathname}`);
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });
    try { await provide(context); } finally {
      expect(blocked, "Production smoke must not attempt state-changing browser requests").toEqual([]);
    }
  },
});

export const { Given, When, Then } = createBdd(test);
