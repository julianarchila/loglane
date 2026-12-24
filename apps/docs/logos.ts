// The app's own logos, for the docs' cards. The files differ in size and some start with an XML header, which a card's
// icon does not take, so each is cut to its <svg> and given one size.
const FILES = import.meta.glob<string>("../../packages/logos/assets/logos/*.svg", { query: "?raw", import: "default", eager: true });

export function logo(name: string): string {
  const file = FILES[`../../packages/logos/assets/logos/${name}.svg`];
  if (!file) throw new Error(`No logo is named ${name}`);
  return file.slice(file.indexOf("<svg")).replace(/^<svg[^>]*>/, (tag) => tag.replace(/\s(?:width|height)="[^"]*"/g, "").replace("<svg", '<svg width="20" height="20"'));
}
