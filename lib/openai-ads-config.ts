export const OPENAI_ADS_PIXEL_ID = "9rARSzzBoa45hNsjaXgcCm";

/** Selects isolated local testing, e.g. localhost + development + a separate Pixel ID enables debug mode. */
export function openAIAdsConfig(origin: string, mode: string | undefined, testPixelId?: string) {
  if (origin === "https://outlierfit.shop") {
    return { pixelId: OPENAI_ADS_PIXEL_ID, testMode: false, debug: false };
  }
  const id = testPixelId?.trim();
  if (mode !== "development" || !id || id === OPENAI_ADS_PIXEL_ID || !URL.canParse(origin)) return null;
  const url = new URL(origin);
  if (!["http:", "https:"].includes(url.protocol)
    || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
  return { pixelId: id, testMode: true, debug: true };
}
