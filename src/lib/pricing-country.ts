import "server-only";
import { headers } from "next/headers";
import { currencyChoiceAllowed } from "@/lib/checkout";
import { parseAcceptLanguage, regionFromLocale } from "@/lib/geo";
import { requestCountry } from "@/lib/geo.server";

/**
 * The visitor's country for a page that shows prices (/pricing, /student):
 * Cloudflare's, the one checkout charges by, so a page never shows a currency
 * the checkout won't use. Only in local development, where there's no edge,
 * the browser's language region stands in for it (then US).
 */
export async function pricingCountry(): Promise<string | null> {
  const cf = await requestCountry();
  if (cf || !currencyChoiceAllowed()) return cf;
  for (const tag of parseAcceptLanguage((await headers()).get("accept-language"))) {
    const region = regionFromLocale(tag);
    if (region) return region;
  }
  return "US";
}
