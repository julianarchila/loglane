import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import sharp from "sharp";

// The rules for a changelog entry that its schema (src/content.config.ts) can't express, checked on every entry.
const repo = new URL("../../../../", import.meta.url);
const dir = new URL("../content/changelog/", import.meta.url);

type Data = {
  title: string;
  lede: string;
  description: string;
  why?: string;
  howTo?: string;
  date: string | Date;
  related?: { label: string; href: string }[];
  lists?: { title: string; items: { area: string; text: string }[] }[];
};

const entries = readdirSync(dir)
  .filter((file) => file.endsWith(".md"))
  .map((file) => {
    const match = readFileSync(new URL(file, dir), "utf8").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!match) throw new Error(`${file}: no frontmatter`);
    return { file, data: Bun.YAML.parse(match[1] ?? "") as Data, body: match[2] ?? "" };
  });

const LIST_LIMITS: Record<string, number> = { Improvements: 12, Fixes: 8 };

test("there are entries to check", () => {
  expect(entries.length).toBeGreaterThan(0);
});

for (const { file, data, body } of entries) {
  const lists = data.lists ?? [];
  const items = lists.flatMap((list) => list.items);
  const copy = [data.title, data.lede, data.description, data.why ?? "", data.howTo ?? "", body, ...items.map((item) => item.text)].join("\n");

  test(`${file}: is named after its date`, () => {
    const date = new Date(data.date).toISOString().slice(0, 10);
    expect(file).toMatch(new RegExp(`^${date}-[a-z0-9]+(-[a-z0-9]+)*\\.md$`));
  });

  test(`${file}: is not dated in the future`, () => {
    expect(new Date(data.date).valueOf()).toBeLessThanOrEqual(Date.now());
  });

  test(`${file}: has each screenshot in both themes, at 2962 by 1410`, async () => {
    for (const [, alt, light = ""] of body.matchAll(/!\[([^\]]*)\]\(([^)]*)\)/g)) {
      expect(alt, `${light} has no description`).toBeTruthy();
      expect(light).toMatch(/^\/changelog\/[a-z0-9-]+-light\.webp$/);
      for (const src of [light, light.replace(/-light\.webp$/, "-dark.webp")]) {
        const { width, height } = await sharp(new URL(`apps/site/public${src}`, repo).pathname).metadata();
        expect({ src, width, height }).toEqual({ src, width: 2962, height: 1410 });
      }
    }
  });

  test(`${file}: links to docs pages that exist`, () => {
    const links = [...[...copy.matchAll(/\]\((\/docs[^)]*)\)/g)].map((match) => match[1] ?? ""), ...(data.related ?? []).map((link) => link.href)];
    for (const link of links.filter((href) => href.startsWith("/docs/"))) {
      const page = link.replace(/^\/docs\//, "").replace(/#.*$/, "");
      const found = ["", "/index"].some((suffix) => existsSync(new URL(`apps/docs/docs/${page}${suffix}.mdx`, repo)));
      expect(found, `${link} is not a docs page`).toBe(true);
    }
  });

  test(`${file}: has short lists called Improvements and Fixes`, () => {
    for (const list of lists) {
      expect(Object.keys(LIST_LIMITS)).toContain(list.title);
      expect(list.items.length).toBeLessThanOrEqual(LIST_LIMITS[list.title] ?? 0);
    }
    for (const item of items) expect(item.text).not.toContain("\n");
  });

  test(`${file}: has no em or en dashes`, () => {
    expect(copy).not.toMatch(/[—–]/);
  });
}
