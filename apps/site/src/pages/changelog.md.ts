import { getCollection } from "astro:content";
import { byDateDesc, CHANGELOG_DESCRIPTION, markdownResponse, SITE, toMarkdown } from "../data/changelog";

// loglane.dev/changelog.md: every release, for agents.
export const GET = async () => {
  const entries = (await getCollection("changelog")).sort(byDateDesc);
  const intro = `# Loglane changelog\n\n> ${CHANGELOG_DESCRIPTION} ${SITE}/changelog/ · RSS: ${SITE}/changelog/rss.xml`;
  return markdownResponse([intro, ...entries.map((entry) => toMarkdown(entry, 2))].join("\n\n"));
};
