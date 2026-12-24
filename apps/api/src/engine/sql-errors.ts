// What a caller is told when the engine rejects its SQL. The engine's own text can quote an event's value or a
// literal of the query ("Cannot cast string 'ada@example.com' to…"), and it names columns and positions of the SQL
// we built, not of the SQL that was sent. So none of it is passed on: a rejection that is recognised gets a sentence
// from here, and any other gets the general one. The only text taken from the engine is a name the query itself holds.

const GENERAL = "The engine rejected the query. Check its columns, functions and types.";

type Diagnostic = { pattern: RegExp; say: (name: string | null) => string };

// Anchored at the start, so a value quoted later in a message cannot choose the sentence.
const DIAGNOSTICS: Diagnostic[] = [
  { pattern: /^No field named ([^\s,]+?)\.?(?:\s|$)/, say: (name) => `${name ? `There is no column "${name}"` : "A column does not exist"}. Names are case-sensitive.` },
  {
    pattern: /^Ambiguous reference to unqualified field ([^\s,]+)/,
    say: (name) => `${name ? `The column "${name}"` : "A column"} is in more than one table. Put the table's alias before it.`,
  },
  { pattern: /^Invalid function '([^'\s]+)'/, say: (name) => `${name ? `There is no function "${name}"` : "A function does not exist"}.` },
  { pattern: /^Function '([^'\s]+)' failed to match/, say: (name) => `${name ? `The function "${name}"` : "A function"} does not take these arguments.` },
  { pattern: /^Unsupported SQL type ([^\s,]+)/, say: (name) => `${name ? `The type "${name}"` : "A type"} is not supported.` },
  { pattern: /^Column in SELECT must be in GROUP BY/, say: () => "Every selected column must be in GROUP BY or inside an aggregate function." },
  { pattern: /^Aggregate function calls cannot be nested/, say: () => "An aggregate function cannot hold another one." },
  { pattern: /^UNION queries have different number of columns/, say: () => "Both sides of a UNION need the same number of columns." },
  { pattern: /^Cannot cast /, say: () => "A value could not be converted to the type of a CAST. Use TRY_CAST to get NULL instead." },
  { pattern: /^Division by zero/i, say: () => "A division by zero. Wrap the divisor in NULLIF(…, 0)." },
  { pattern: /^Invalid regular expression/, say: () => "A regular expression is not valid." },
  { pattern: /^Cannot coerce /, say: () => "An operator was given types that do not go together. Add a CAST." },
  { pattern: /^Cannot create filter with non-boolean predicate/, say: () => "A WHERE, HAVING or ON condition is not true or false." },
  { pattern: /^sql parser error/, say: () => "The SQL could not be parsed." },
];

export function sqlDiagnostic(engineMessage: string, query: string): string {
  const message = engineMessage.replace(/^invalid query:\s*/i, "");
  for (const { pattern, say } of DIAGNOSTICS) {
    const match = pattern.exec(message);
    if (match) return say(nameInQuery(match[1], query));
  }
  return GENERAL;
}

function nameInQuery(raw: string | undefined, query: string): string | null {
  const name = raw?.replaceAll('"', "") ?? "";
  if (!/^[A-Za-z_][A-Za-z0-9_.]{0,128}$/.test(name)) return null;
  return query.toLowerCase().replaceAll('"', "").includes(name.toLowerCase()) ? name : null;
}
