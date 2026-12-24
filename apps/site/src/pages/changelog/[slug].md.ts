import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from "astro";
import { getCollection } from "astro:content";
import { markdownResponse, SITE, toMarkdown } from "../../data/changelog";

export const getStaticPaths = (async () => (await getCollection("changelog")).map((entry) => ({ params: { slug: entry.id }, props: { entry } }))) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = ({ props }) => markdownResponse(`${toMarkdown(props.entry, 1)}\n\n[All releases](${SITE}/changelog/)`);
