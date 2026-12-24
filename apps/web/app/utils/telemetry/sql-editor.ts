import {
  closeBrackets,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  autocompletion,
  closeBracketsKeymap,
  completionKeymap,
  acceptCompletion,
  snippetCompletion,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { schemaCompletionSource, SQLDialect } from "@codemirror/lang-sql";
import { bracketMatching, HighlightStyle, indentOnInput, LanguageSupport, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { EVENTS_TABLE, EVENTS_TABLE_COLUMNS } from "@loglane/telemetry/sql";
import type { KeyItem } from "@loglane/telemetry/query";

// The SQL editor's language: what it colours and what it suggests. Only what the API runs is suggested: no word it
// refuses (apps/api/src/engine/user-sql.ts), and no function Basin SQL does not have.

export const MAX_SQL_CHARS = 20_000;

const KEYWORDS =
  "SELECT FROM WHERE GROUP BY HAVING ORDER QUALIFY LIMIT OFFSET WITH AS DISTINCT ALL JOIN INNER LEFT RIGHT FULL OUTER CROSS ON USING UNION INTERSECT EXCEPT AND OR NOT IN LIKE ILIKE BETWEEN IS NULL TRUE FALSE CASE WHEN THEN ELSE END ASC DESC NULLS FIRST LAST OVER PARTITION ROWS RANGE UNBOUNDED PRECEDING FOLLOWING CURRENT ROW FILTER EXISTS INTERVAL".split(
    " ",
  );
const TYPES = "BIGINT DOUBLE VARCHAR BOOLEAN TIMESTAMP DATE INT FLOAT DECIMAL".split(" ");

// [name, what goes between its parentheses, what it does]. A placeholder is not a whole number: that is a tab stop's.
export const FUNCTIONS: ReadonlyArray<readonly [name: string, args: string, detail: string]> = [
  ["attr", "'${}'", "an attribute as text"],
  ["attr_num", "'${}'", "an attribute as a number"],
  ["COUNT", "${*}", "rows"],
  ["SUM", "${}", "total"],
  ["AVG", "${}", "mean"],
  ["MIN", "${}", "smallest"],
  ["MAX", "${}", "largest"],
  ["median", "${}", "middle value"],
  ["stddev", "${}", "standard deviation"],
  ["approx_distinct", "${}", "distinct values, about"],
  ["approx_percentile_cont", "${durationMs}, ${0.95}", "percentile, about"],
  ["date_trunc", "'${hour}', ${timestamp}", "start of the hour, day…"],
  ["date_bin", "INTERVAL '${5 minutes}', ${timestamp}", "start of any interval"],
  ["date_part", "'${hour}', ${timestamp}", "one part of a time"],
  ["to_char", "${timestamp}, '${%H:%M}'", "a time as text"],
  ["now", "", "the current time"],
  ["CAST", "${} AS ${BIGINT}", "convert, or fail"],
  ["TRY_CAST", "${} AS ${BIGINT}", "convert, or NULL"],
  ["coalesce", "${}, ${}", "first that is not NULL"],
  ["nullif", "${}, ${}", "NULL when both are equal"],
  ["greatest", "${}, ${}", "largest of these"],
  ["round", "${}", "nearest whole number"],
  ["abs", "${}", "without its sign"],
  ["lower", "${}", "lower case"],
  ["trim", "${}", "without outer spaces"],
  ["length", "${}", "characters"],
  ["concat", "${}, ${}", "join text"],
  ["replace", "${}, '${}', '${}'", "swap text"],
  ["substr", "${}, ${start}, ${length}", "part of a text"],
  ["split_part", "${}, '${}', ${position}", "one piece of a split"],
  ["strpos", "${}, '${}'", "where a text starts"],
  ["starts_with", "${}, '${}'", "true or false"],
  ["regexp_like", "${}, '${}'", "true or false"],
  ["regexp_replace", "${}, '${}', '${}'", "swap by pattern"],
  ["row_number", "", "window: 1, 2, 3…"],
  ["rank", "", "window: ties share, with gaps"],
  ["dense_rank", "", "window: ties share, no gaps"],
  ["lag", "${}", "window: the row before"],
  ["lead", "${}", "window: the row after"],
  ["first_value", "${}", "window: the first row's"],
  ["last_value", "${}", "window: the last row's"],
];

export const dialect = SQLDialect.define({
  keywords: KEYWORDS.join(" ").toLowerCase(),
  types: TYPES.join(" ").toLowerCase(),
  builtin: FUNCTIONS.map(([name]) => name.toLowerCase()).join(" "),
  doubleQuotedStrings: false,
  // Names keep their case in the engine. This only stops the editor from quoting traceId when it completes it.
  caseInsensitiveIdentifiers: true,
});

const COLUMNS: Completion[] = EVENTS_TABLE_COLUMNS.map(({ name, type }) => ({ label: name, type: "property", detail: type, boost: 2 }));

const WORDS: Completion[] = [
  { label: EVENTS_TABLE, type: "class", detail: "this workspace's events", boost: 3 },
  ...FUNCTIONS.map(([name, args, detail]) => snippetCompletion(`${name}(${args})`, { label: name, type: "function", detail })),
  ...KEYWORDS.map((label) => ({ label, type: "keyword", boost: -1 })),
  ...TYPES.map((label) => ({ label, type: "type", boost: -2 })),
];

const QUIET = new Set(["String", "LineComment", "BlockComment", "QuotedIdentifier"]);

// Keywords, functions, and the CTEs the query defines above the cursor.
export function wordSource(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/\w+/);
  if ((!word && !context.explicit) || (word && /^\d/.test(word.text))) return null;
  const from = word?.from ?? context.pos;
  if (context.state.sliceDoc(from - 1, from) === "." || QUIET.has(syntaxTree(context.state).resolveInner(context.pos, -1).name)) return null;
  const ctes = [...context.state.sliceDoc(0, from).matchAll(/(?:\bWITH|,)\s+([A-Za-z_]\w*)\s+AS\s*\(/gi)].map(([, label]) => ({
    label: label as string,
    type: "class",
    detail: "CTE",
    boost: 3,
  }));
  return { from, options: [...ctes, ...WORDS], validFor: /^\w*$/ };
}

export type AttributeLookup = (search: string) => Promise<KeyItem[]>;

// The API returns at most this many names. A full list may be missing the one being typed, so it is asked again.
const FULL_LIST = 200;

// Inside attr('…') and attr_num('…'): the attributes that were sent in the page's time range.
export function attributeSource(lookup: AttributeLookup): CompletionSource {
  return async (context) => {
    const call = context.matchBefore(/\battr(_num)?\s*\(\s*'[^'\n]*/i);
    if (!call) return null;
    const typed = call.text.slice(call.text.indexOf("'") + 1);
    const numeric = /^attr_num/i.test(call.text);
    const keys = await lookup(typed).catch(() => []);
    if (context.aborted) return null;
    const options = keys
      // Fields every event has are columns, not attributes.
      .filter(({ key, type }) => (type === "number") === numeric && key !== "dataset" && !/^\$(metadata|span)\./.test(key))
      .map(({ key, type }) => ({ label: key, type: "property", detail: type }));
    return { from: context.pos - typed.length, options, validFor: keys.length < FULL_LIST ? /^[^'\n]*$/ : undefined };
  };
}

export function sqlLanguage(lookup: AttributeLookup): Extension {
  const { data } = dialect.language;
  const columns = schemaCompletionSource({ dialect, schema: { [EVENTS_TABLE]: COLUMNS }, defaultTable: EVENTS_TABLE });
  return new LanguageSupport(dialect.language, [
    // The schema source also offers `events` itself, which WORDS has with what it is.
    data.of({
      autocomplete: async (context: CompletionContext) => {
        const result = await columns(context);
        return result && { ...result, options: result.options.filter((option) => option.label !== EVENTS_TABLE) };
      },
    }),
    data.of({ autocomplete: wordSource }),
    data.of({ autocomplete: attributeSource(lookup) }),
  ]);
}

// The page's own colours, so it follows light and dark by itself.
const COLORS = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--ui-info)" },
  { tag: tags.typeName, color: "var(--ui-info)" },
  { tag: tags.standard(tags.name), color: "var(--ui-primary)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--ui-success)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--ui-warning)" },
  { tag: [tags.lineComment, tags.blockComment], color: "var(--ui-text-dimmed)", fontStyle: "italic" },
  { tag: [tags.operator, tags.punctuation], color: "var(--ui-text-muted)" },
]);

const THEME = EditorView.theme({
  "&": { height: "100%", fontSize: "13px", color: "var(--ui-text-highlighted)", backgroundColor: "var(--ui-bg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.65" },
  ".cm-content": { padding: "10px 0", caretColor: "var(--ui-text-highlighted)" },
  ".cm-cursor": { borderLeftColor: "var(--ui-text-highlighted)" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--ui-text-dimmed)" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "36px", padding: "0 10px 0 8px" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine, &.cm-focused .cm-activeLineGutter": { backgroundColor: "color-mix(in oklab, var(--ui-bg-elevated) 50%, transparent)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "color-mix(in oklab, var(--ui-info) 25%, transparent)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--ui-bg-accented)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "color-mix(in oklab, var(--ui-error) 25%, transparent)" },
  ".cm-placeholder": { color: "var(--ui-text-dimmed)" },
  ".cm-tooltip": {
    backgroundColor: "var(--ui-bg)",
    border: "1px solid var(--ui-border-accented)",
    borderRadius: "6px",
    overflow: "hidden",
    boxShadow: "0 4px 16px rgb(0 0 0 / 0.12)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)", fontSize: "12px", maxHeight: "14em" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "3px 8px", color: "var(--ui-text)" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--ui-bg-elevated)", color: "var(--ui-text-highlighted)" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
  ".cm-completionDetail": { fontStyle: "normal", color: "var(--ui-text-dimmed)" },
});

export function sqlEditorExtensions(options: { attributes: AttributeLookup; placeholder: string; label: string }): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    // attr('…') is filled in by a second suggestion, so accepting the function opens it.
    autocompletion({ icons: false, activateOnCompletion: (completion) => completion.label.startsWith("attr") }),
    EditorState.allowMultipleSelections.of(true),
    EditorState.changeFilter.of((transaction) => transaction.newDoc.length <= MAX_SQL_CHARS),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": options.label, spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
    placeholder(options.placeholder),
    keymap.of([
      // The page runs the query on this shortcut; here it only must not add a line.
      { key: "Mod-Enter", run: () => true },
      { key: "Tab", run: acceptCompletion },
      ...closeBracketsKeymap,
      ...historyKeymap,
      ...completionKeymap,
      ...defaultKeymap,
      // Esc then Tab leaves the editor, for people on a keyboard.
      indentWithTab,
    ]),
    sqlLanguage(options.attributes),
    syntaxHighlighting(COLORS),
    THEME,
  ];
}
