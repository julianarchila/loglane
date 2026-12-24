import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// /changelog/: one entry per release. The file name is the entry's address and its anchor on the timeline, so an entry
// can be retitled without breaking links to it. The markdown body is the headline feature, then the others under ###.
// `lists` are the collapsible Improvements and Fixes below it. Text fields are markdown: `code` and [links](/docs/...).
const changelog = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/changelog" }),
  schema: z.object({
    /** Names the feature and what it does, in sentence case. Never a version or a date. */
    title: z.string().max(70),
    /** One sentence: what changed and who it is for. */
    lede: z.string().max(240),
    /** The meta description. */
    description: z.string().min(140).max(160),
    date: z.coerce.date(),
    /** The last real change to the entry's content. */
    updated: z.coerce.date().optional(),
    /** Why it matters. Shown on the entry's own page. */
    why: z.string().optional(),
    /** Steps, a setting or an example. Shown on the entry's own page. */
    howTo: z.string().optional(),
    /** Docs or site pages about it. Shown on the entry's own page. */
    related: z.array(z.object({ label: z.string(), href: z.string().startsWith("/") })).default([]),
    lists: z.array(z.object({ title: z.string(), items: z.array(z.object({ area: z.string(), text: z.string() })).min(1) })).default([]),
  }),
});

export const collections = { changelog };
