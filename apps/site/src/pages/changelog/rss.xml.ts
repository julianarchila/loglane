import rss from "@astrojs/rss";
import { getCollection } from "astro:content";
import { byDateDesc, CHANGELOG_DESCRIPTION, changelogPath, plainLede, SITE } from "../../data/changelog";

export const GET = async () => {
  const entries = (await getCollection("changelog")).sort(byDateDesc);
  return rss({
    title: "Loglane changelog",
    description: CHANGELOG_DESCRIPTION,
    site: SITE,
    items: entries.map((entry) => ({
      title: entry.data.title,
      description: plainLede(entry),
      link: `${SITE}${changelogPath(entry)}`,
      pubDate: entry.data.date,
    })),
    customData: "<language>en</language>",
  });
};
