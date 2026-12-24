// List filters, for a list loaded whole in the browser.
//
// A filter as the URL holds it: one value, or several joined by commas that a row matches any of, and a leading
// "!" for "none of these". Filter values are ids, enum values and names that hold no comma, so a link that names
// one value (`?view=traces`) reads as it always did.
export type ListFilter = { values: string[]; negated: boolean };

export function parseListFilter(raw: string | null | undefined): ListFilter | null {
  if (!raw) return null;
  const negated = raw.startsWith("!");
  const values = [
    ...new Set(
      (negated ? raw.slice(1) : raw)
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
  return values.length ? { values, negated } : null;
}

export function formatListFilter(filter: ListFilter | null): string {
  if (!filter?.values.length) return "";
  return `${filter.negated ? "!" : ""}${filter.values.join(",")}`;
}

// Two raw filters say the same thing when they hold the same values the same way round, in any order.
export function sameFilterValue(left: string | undefined, right: string | undefined): boolean {
  const a = parseListFilter(left);
  const b = parseListFilter(right);
  if (!a || !b) return !a && !b;
  return a.negated === b.negated && a.values.length === b.values.length && a.values.every((value) => b.values.includes(value));
}

// Whether a field passes a filter: any listed value matches, and a negated filter excludes its values and, as in
// SQL, an empty field too. A field holding several values (an array) matches when any of them does.
export function matchesListFilter(actual: unknown, raw: string): boolean {
  const filter = parseListFilter(raw);
  if (!filter) return true;
  const fields = (Array.isArray(actual) ? actual : [actual]).filter((value) => value !== null && value !== undefined && value !== "").map(String);
  if (fields.length === 0) return false;
  const present = fields.some((field) => filter.values.includes(field));
  return filter.negated ? !present : present;
}

export function toggleListFilterValue(raw: string | undefined, value: string): string {
  const filter = parseListFilter(raw) ?? { values: [], negated: false };
  const values = filter.values.includes(value) ? filter.values.filter((picked) => picked !== value) : [...filter.values, value];
  return formatListFilter({ ...filter, values });
}

// Leaves a value out: added to a filter that already excludes some, in place of one that does not.
export function excludeListFilterValue(raw: string | undefined, value: string): string {
  const filter = parseListFilter(raw);
  return formatListFilter({ values: [...new Set([...(filter?.negated ? filter.values : []), value])], negated: true });
}

export function negateListFilter(raw: string | undefined, negated: boolean): string {
  const filter = parseListFilter(raw);
  return filter ? formatListFilter({ ...filter, negated }) : "";
}

export type ListFilterOption = {
  value: string;
  label: string;
  // The mark the list's rows draw for this value, so the menu and the chip read like the rows.
  icon?: string;
  iconClass?: string;
  color?: string;
  // A short line under the label in the menu, for values whose names alone do not say what they mean.
  description?: string;
  // A value the current tab holds itself: shown checked and not pickable, since the tab already filters on it.
  held?: boolean;
  disabled?: boolean;
};

export type ListFilterProperty = {
  key: string;
  label: string;
  icon: string;
  // How a chip names several values at once: "3 views".
  plural: string;
  options: ListFilterOption[];
  // Off for a filter that takes one value at a time.
  multiple?: boolean;
  // Off for a filter that cannot exclude a value.
  negatable?: boolean;
  // Off for a filter only a link sets, which shows as a chip but is not offered in the menu.
  menu?: boolean;
  // A filter with one meaning, offered as a single menu item: picking it turns it on, its chip only removes it.
  flag?: boolean;
};

// The values the rows hold for a field, A to Z, so a menu offers only what can match, plus any picked value no
// row holds any more, so its chip can still be read and removed.
export function valuesInRows<T>(rows: readonly T[], value: (row: T) => string | readonly string[] | null | undefined, picked?: string): string[] {
  const held = rows.flatMap((row) => {
    const field = value(row);
    return (Array.isArray(field) ? field : [field]).filter((item): item is string => typeof item === "string" && item !== "");
  });
  return [...new Set([...held, ...(parseListFilter(picked)?.values ?? [])])].sort((a, b) => a.localeCompare(b));
}

// Marks the values a tab holds itself, so the menu shows them checked and not pickable.
export function markTabValues(properties: ListFilterProperty[], held: Partial<Record<string, readonly string[]>> | undefined): ListFilterProperty[] {
  if (!held) return properties;
  return properties.map((property) => {
    const own = held[property.key] ?? [];
    if (!own.length) return property;
    return { ...property, options: property.options.map((option) => (own.includes(option.value) ? { ...option, held: true } : option)) };
  });
}

export const filterAllowsSeveral = (property: ListFilterProperty) => property.multiple !== false && !property.flag;
export const filterAllowsNegation = (property: ListFilterProperty) => property.negatable !== false && !property.flag;

export function listFilterOperator(count: number, negated: boolean): string {
  if (negated) return count > 1 ? "is none of" : "is not";
  return count > 1 ? "is any of" : "is";
}

export function listFilterValueText(property: Pick<ListFilterProperty, "plural">, options: readonly Pick<ListFilterOption, "label">[]): string {
  if (options.length > 1) return `${options.length} ${property.plural}`;
  return options[0]?.label ?? "";
}

// A chip's values in the order the menu lists them; a value the menu no longer offers keeps its raw text.
export function orderListFilterOptions(property: Pick<ListFilterProperty, "options">, values: readonly string[]): ListFilterOption[] {
  const rank = (value: string) => {
    const index = property.options.findIndex((option) => option.value === value);
    return index === -1 ? property.options.length : index;
  };
  return [...values].sort((a, b) => rank(a) - rank(b)).map((value) => property.options.find((option) => option.value === value) ?? { value, label: value });
}

export type ListFilters<F extends string = string> = Partial<Record<F, string>>;
export type ListMatcher<T, F extends string = string> = (row: T, filters: ListFilters<F>) => boolean;

// How many rows each value would list if the filter on its key held that value alone, the other filters as they are.
export function filterOptionCounts<T, F extends string>(
  rows: readonly T[],
  matches: ListMatcher<T, F>,
  filters: ListFilters<F>,
  key: F,
  values: readonly string[],
): Map<string, number> {
  const others = Object.fromEntries(Object.entries(filters).filter(([name]) => name !== key)) as ListFilters<F>;
  const kept = rows.filter((row) => matches(row, others));
  return new Map(values.map((value) => [value, kept.filter((row) => matches(row, { ...others, [key]: value })).length]));
}

// Rows the chips hide: shown with the filters cleared back to the tab, not shown with them on.
export function hiddenRowCount<T, F extends string>(rows: readonly T[], matches: ListMatcher<T, F>, filters: ListFilters<F>, cleared: ListFilters<F>): number {
  return rows.reduce((hidden, row) => (matches(row, cleared) && !matches(row, filters) ? hidden + 1 : hidden), 0);
}
