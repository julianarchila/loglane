// Copy and helpers shared by the changelog's pages, markdown versions and RSS feed.
import type { CollectionEntry } from "astro:content";
import { marked } from "marked";
import { docs } from "../site";

type Entry = CollectionEntry<"changelog">;

export const SITE = "https://loglane.dev";
export const CHANGELOG_TITLE = "Changelog · Loglane";
export const CHANGELOG_DESCRIPTION = "New features, improvements and fixes in Loglane, the open-source, OpenTelemetry-native observability built for agents.";
export const CHANGELOG_IMAGE = { src: "/og/changelog.png", alt: "The Loglane changelog" };

/** The headings on a release's own page. */
export const SECTIONS = { changed: "What changed", why: "Why it matters", howTo: "How to use it", related: "Related" };

export const changelogPath = (entry: Entry) => `/changelog/${entry.id}/`;
export const isoDate = (date: Date) => date.toISOString().slice(0, 10);

const format = (date: Date, options: Intl.DateTimeFormatOptions) => date.toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
export const longDate = (date: Date) => format(date, { day: "numeric", month: "long", year: "numeric" });
/** "December 2026": the timeline's groups. */
export const monthOf = (entry: Entry) => format(entry.data.date, { month: "long", year: "numeric" });

/** Newest first. Releases on the same day keep the order of their file names. */
export const byDateDesc = (a: Entry, b: Entry) => b.data.date.valueOf() - a.data.date.valueOf() || a.id.localeCompare(b.id);

/** Where a link in an entry goes: /docs/... follows PUBLIC_DOCS_URL, like every other docs link on the site. */
export const linkTo = (href: string) => (/^\/docs(\/|$)/.test(href) ? docs(href.slice("/docs".length)) : href);

/** Markdown to HTML, with headings no higher than `minHeading`. */
export const toHtml = (md: string, minHeading: number) => {
  const renderer = new marked.Renderer();
  renderer.heading = function ({ tokens, depth }) {
    const level = Math.max(minHeading, depth);
    return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>`;
  };
  renderer.image = ({ href, text }) => screenshot(href, text);
  return marked.parse(md, { async: false, renderer, walkTokens: rewriteLink });
};
export const toInlineHtml = (md: string) => marked.parseInline(md, { async: false, walkTokens: rewriteLink });

function rewriteLink(token: { type: string; href?: string }) {
  if (token.type === "link" && token.href) token.href = linkTo(token.href);
}

/** Every screenshot in an entry is this size. */
export const SCREENSHOT = { width: 2962, height: 1410 };

/** An entry names a screenshot's `-light` file. Each theme shows its own, and links to it at full size. */
const screenshot = (light: string, alt: string) =>
  [
    { src: light, show: "dark:hidden" },
    { src: light.replace(/-light\.webp$/, "-dark.webp"), show: "hidden dark:block" },
  ]
    .map(
      ({ src, show }) =>
        `<a href="${src}" target="_blank" class="${show}"><img src="${src}" alt="${alt.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" width="${SCREENSHOT.width}" height="${SCREENSHOT.height}" loading="lazy" decoding="async" class="my-5 block h-auto w-full border border-line" /></a>`,
    )
    .join("");

/** Markdown whose links work away from the site. */
const absolute = (md: string) => md.replace(/\]\((\/[^)]*)\)/g, (_, href: string) => `](${new URL(linkTo(href), SITE).href})`);

/** The lede without its markup, for the feed. */
export const plainLede = (entry: Entry) => entry.data.lede.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`/g, "");

/** A release as markdown, for agents: `level` is the depth of its title. */
export const toMarkdown = (entry: Entry, level: 1 | 2) => {
  const { title, lede, why, howTo, related, date, updated, lists } = entry.data;
  const h = "#".repeat(level + 1);
  const meta = [`Published ${isoDate(date)}`, updated && `Updated ${isoDate(updated)}`, `${SITE}${changelogPath(entry)}`].filter(Boolean);
  const parts = [
    `${"#".repeat(level)} ${title}`,
    `> ${meta.join(" · ")}`,
    lede,
    (entry.body ?? "").trim(),
    why && `${h} ${SECTIONS.why}\n\n${why.trim()}`,
    howTo && `${h} ${SECTIONS.howTo}\n\n${howTo.trim()}`,
    ...lists.map((list) => `${h} ${list.title}\n\n${list.items.map((item) => `- ${item.area}: ${item.text}`).join("\n")}`),
    related.length > 0 && `${h} ${SECTIONS.related}\n\n${related.map((r) => `- [${r.label}](${r.href})`).join("\n")}`,
  ];
  return absolute(parts.filter(Boolean).join("\n\n"));
};

export const markdownResponse = (md: string) => new Response(`${md}\n`, { headers: { "content-type": "text/markdown; charset=utf-8" } });
