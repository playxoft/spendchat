/**
 * The home page's product video (YouTube, Playxoft's channel): what the
 * player embeds and what the page's VideoObject structured data says. Plain
 * data, so the server page can build the JSON-LD and the client player can
 * share the same id.
 */
export const INTRO_VIDEO = {
  id: "OPy1GX574Kg",
  title: "Introducing SpendChat – Expense Tracking Just Got as Easy as Chatting!",
  description:
    "A two-minute tour of SpendChat: add expenses by typing them like a message, ask questions about your money in plain words, keep receipts beside each entry and share books with the people you choose.",
  uploadDate: "2026-12-12T05:54:13-08:00",
  duration: "PT2M",
} as const;

/** YouTube's privacy-enhanced embed host. */
export const PLAYER_ORIGIN = "https://www.youtube-nocookie.com";
export const poster = (quality: "hqdefault" | "maxresdefault") => `https://i.ytimg.com/vi/${INTRO_VIDEO.id}/${quality}.jpg`;

export function introVideoJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: INTRO_VIDEO.title,
    description: INTRO_VIDEO.description,
    thumbnailUrl: [poster("maxresdefault"), poster("hqdefault")],
    uploadDate: INTRO_VIDEO.uploadDate,
    duration: INTRO_VIDEO.duration,
    embedUrl: `${PLAYER_ORIGIN}/embed/${INTRO_VIDEO.id}`,
    contentUrl: `https://www.youtube.com/watch?v=${INTRO_VIDEO.id}`,
  };
}

