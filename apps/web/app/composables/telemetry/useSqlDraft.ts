// The SQL in the Explorer's editor, kept while the person looks at the builder or another page. `loaded` is the URL's
// query it was last filled from: only another one replaces what is in the editor, so coming back to SQL keeps an edit
// that was not run, and a query that was deleted.
export function useSqlDraft() {
  const draft = useState("telemetry-sql-draft", () => "");
  const loaded = useState("telemetry-sql-loaded", () => "");
  function load(sql: string) {
    if (sql && sql !== loaded.value) draft.value = sql;
    loaded.value = sql;
  }
  return { draft, load };
}
