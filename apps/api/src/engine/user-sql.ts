import { Exception } from "@loglane/core";
import { LAKE_NAMESPACE } from "@loglane/basin-sql";
import { EVENT_COLUMNS, LAKE_FROM, type LakeScope, lakeWhere } from "./lake-sql";
import { assertKey, quoteIdentifier, sqlString, workspaceClause } from "./sql";

// SQL written by a caller. It never reaches the engine as it was sent: it is split into tokens, every table it
// names is checked, and the tokens are written out again behind a CTE named `events` that holds one workspace's
// events in one time window. What is not understood is refused, so a gap here fails a query, not the isolation.
//
// Three things keep a query in its workspace:
// 1. A table is `events`, a CTE already defined above, or a subquery. The engine looks an unknown bare name up in
//    the `default` namespace, so the name has to be known here.
// 2. `a.b` is a column of a table or alias the query declares, never a namespace and its table.
// 3. Every column of `events` is NULL unless the row is the workspace's. The engine merges the query's own
//    conditions into the scan, next to the workspace's, in no promised order: without this, a cast or a division
//    that fails on another workspace's row could show in whether the query fails.

export const SQL_TABLE = "events";
export const MAX_SQL_CHARS = 20_000;
export const DEFAULT_SQL_LIMIT = 1_000;
export const MAX_SQL_LIMIT = 10_000;
const MAX_DEPTH = 50;

// The lake's columns without `workspaceId`, which is the same on every row a query can see.
export const SQL_COLUMNS = ["timestamp", "startTime", "endTime", ...EVENT_COLUMNS, "sampleInterval"] as const;

type Token = { kind: "word" | "quoted" | "string" | "number" | "op"; text: string; upper: string };

const words = (list: string) => new Set(list.split(" "));

const REFUSED = words(
  "INTO TABLE LATERAL UNNEST PIVOT UNPIVOT WINDOW VALUES APPLY STRAIGHT_JOIN INSERT UPDATE DELETE MERGE CREATE DROP ALTER TRUNCATE COPY RECURSIVE FETCH TOP FOR SET SHOW DESCRIBE EXPLAIN TABLESAMPLE MATCH_RECOGNIZE EXECUTE CALL ATTACH GRANT REVOKE",
);
const JOIN_WORDS = words("JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL SEMI ANTI");
const SET_OPERATORS = words("UNION INTERSECT EXCEPT");
// Words that end a FROM clause.
const CLAUSES = words("WHERE HAVING QUALIFY LIMIT OFFSET UNION INTERSECT EXCEPT");
// Words that leave an expression waiting for its next operand, so none of them can come before a clause.
const EXPECTS_OPERAND = words(
  "SELECT DISTINCT ALL ON USING AND OR NOT IN LIKE ILIKE BETWEEN IS CASE WHEN THEN ELSE BY AS FROM WITH OVER FILTER WITHIN ESCAPE SIMILAR INTERVAL COLLATE ZONE XOR DIV RLIKE REGEXP ANY SOME EXISTS OVERLAPS",
);
// Words that cannot be a name without quotes.
const RESERVED = new Set([...REFUSED, ...JOIN_WORDS, ...CLAUSES, ...EXPECTS_OPERAND, "GROUP", "ORDER"]);
// Names a query cannot give a table, CTE or alias.
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TAKEN_NAMES = new Set([LAKE_NAMESPACE, "default", "information_schema"]);

const OPERATORS = ["::", "||", "<>", "!=", "<=", ">=", "!~*", "!~", "~*", "~", "(", ")", "[", "]", ",", ".", "+", "-", "*", "/", "%", "=", "<", ">"].sort(
  (a, b) => b.length - a.length,
);

function refuse(message: string, guidance?: string): never {
  throw new Exception(`Invalid SQL: ${message}`, 400, { code: "invalid_sql", ...(guidance ? { guidance } : {}) });
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (kind: Token["kind"], text: string, upper = "") => tokens.push({ kind, text, upper });
  // The body of a quoted run that starts at `i`, where a doubled quote is one quote.
  const quoted = (quote: string, what: string): string => {
    let value = "";
    for (let j = i + 1; j < sql.length; j++) {
      if (sql[j] !== quote) {
        value += sql[j];
        continue;
      }
      if (sql[j + 1] === quote) {
        value += quote;
        j++;
        continue;
      }
      i = j + 1;
      return value;
    }
    return refuse(`a ${what} is not closed.`);
  };

  while (i < sql.length) {
    const rest = sql.slice(i, i + 2);
    const char = sql[i] as string;
    if (/[ \t\r\n]/.test(char)) i++;
    else if (rest === "--") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
    } else if (rest === "/*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) refuse("a comment is not closed.");
      // Some parsers nest block comments and some do not, so a nested one has no single reading.
      if (sql.slice(i + 2, end).includes("/*")) refuse("comments cannot be nested.");
      i = end + 2;
    } else if (char === "'") {
      const start = i;
      const value = quoted("'", "string");
      // The engine reads a backslash as itself. One before a quote is where a parser that escapes would differ.
      if (sql.slice(start + 1, i).includes("\\'")) refuse("a string cannot hold a backslash right before a quote.");
      push("string", sqlString(value, "lake"));
    } else if (char === '"') {
      const value = quoted('"', "quoted name");
      if (!/^[\x20-\x7e]{1,128}$/.test(value) || value.includes("\\")) refuse("a quoted name holds 1 to 128 printable ASCII characters and no backslash.");
      push("quoted", value);
    } else if (/[A-Za-z_]/.test(char)) {
      const word = /^[A-Za-z0-9_]+/.exec(sql.slice(i))?.[0] as string;
      push("word", word, word.toUpperCase());
      i += word.length;
    } else if (/[0-9]/.test(char)) {
      const number = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(sql.slice(i))?.[0] as string;
      i += number.length;
      if (/[A-Za-z0-9_.]/.test(sql[i] ?? "")) refuse(`"${number}${sql[i]}" is not a number.`);
      push("number", number);
    } else if (char === ";") {
      if (!/^[;\s]*$/.test(sql.slice(i))) refuse("send one statement at a time.");
      break;
    } else {
      const operator = OPERATORS.find((op) => sql.startsWith(op, i));
      if (!operator) refuse(`unexpected character ${JSON.stringify(char)}.`);
      push("op", operator as string);
      i += (operator as string).length;
    }
  }
  return tokens;
}

class Compiler {
  private pos = 0;
  private readonly out: string[] = [];
  private readonly tables = new Set<string>([SQL_TABLE]);
  private readonly qualifiers = new Set<string>();
  private readonly qualified: string[] = [];
  limit: number | undefined;
  private offset = false;

  constructor(private readonly tokens: Token[]) {}

  // The caller's CTEs and its final SELECT, apart so the scoped CTE goes before both.
  compile(): { ctes: string[]; select: string } {
    const ctes: string[] = [];
    if (this.isWord("WITH")) {
      this.pos++;
      do {
        ctes.push(this.cte());
      } while (this.take(","));
    }
    if (!this.isWord("SELECT")) refuse("a query starts with SELECT or WITH.", `Read the \`${SQL_TABLE}\` table: SELECT service, COUNT(*) AS n FROM ${SQL_TABLE} GROUP BY service.`);
    this.query(0);
    if (this.pos < this.tokens.length) refuse("a closing parenthesis has no opening one.");
    for (const name of this.qualified) {
      if (!this.qualifiers.has(name)) refuse(`"${name}" is not a table or alias of this query.`, `The only table is \`${SQL_TABLE}\`, without a namespace.`);
    }
    if (this.offset && this.limit === undefined) refuse("OFFSET needs a LIMIT.");
    return { ctes, select: this.out.join(" ") };
  }

  private cte(): string {
    const name = this.name("a CTE's name");
    if (this.tables.has(name)) refuse(`"${name}" is already defined.`);
    if (!this.takeWord("AS") || !this.take("(")) refuse(`expected AS ( after the CTE "${name}".`);
    if (!this.isWord("SELECT")) refuse(`the CTE "${name}" must be a SELECT.`);
    const from = this.out.length;
    this.query(1);
    if (!this.take(")")) refuse("a parenthesis is not closed.");
    // Only now: a CTE sees the ones above it, never itself.
    this.tables.add(name);
    return `${quoteIdentifier(name)} AS (${this.out.splice(from).join(" ")})`;
  }

  // One SELECT, or several joined by set operators, up to the parenthesis that closes it.
  private query(depth: number): void {
    if (depth > MAX_DEPTH) refuse("it is nested too deeply.");
    let inFrom = false;
    let expectSelect = true;
    while (this.pos < this.tokens.length && !this.is(")")) {
      const token = this.tokens[this.pos] as Token;
      if (expectSelect && token.upper !== "SELECT" && !(this.is("(") && this.isWord("SELECT", 1))) refuse("expected a SELECT.");
      if (token.upper === "SELECT") {
        if (!expectSelect) refuse("SELECT is not expected here.");
        expectSelect = false;
        inFrom = false;
        this.emit();
      } else if (token.upper === "FROM") {
        if (this.isWord("DISTINCT", -1)) refuse("IS DISTINCT FROM is not supported.", "Compare with coalesce(a, '') <> coalesce(b, '').");
        this.afterOperand(token);
        if (inFrom) refuse("FROM is not expected here.");
        inFrom = true;
        this.emit();
        this.table(depth);
      } else if (JOIN_WORDS.has(token.upper) && (token.upper === "JOIN" || !this.is("(", 1))) {
        if (!inFrom) refuse(`${token.upper} is not expected here.`);
        this.emit();
        if (token.upper === "JOIN") this.table(depth);
      } else if (CLAUSES.has(token.upper) || ((token.upper === "GROUP" || token.upper === "ORDER") && this.isWord("BY", 1))) {
        this.afterOperand(token);
        inFrom = false;
        this.emit();
        if (token.upper === "LIMIT" || token.upper === "OFFSET") this.count(token.upper, depth);
        if (SET_OPERATORS.has(token.upper)) {
          if (this.isWord("ALL") || this.isWord("DISTINCT")) this.emit();
          expectSelect = true;
        }
      } else if (inFrom && this.is(",")) {
        this.emit();
        this.table(depth);
      } else {
        expectSelect = false;
        this.expression(depth);
      }
    }
    if (expectSelect) refuse("expected a SELECT.");
  }

  // What follows FROM, JOIN or a comma between tables: a known table or a subquery, then its alias, then
  // something that can follow a table. Table functions, namespaces and sampling all stop here.
  private table(depth: number): void {
    if (this.is("(")) {
      if (!this.isWord("SELECT", 1)) refuse("a parenthesis after FROM or JOIN holds a SELECT.");
      this.emit();
      this.query(depth + 1);
      this.close();
    } else {
      const token = this.tokens[this.pos];
      if (!token || (token.kind !== "word" && token.kind !== "quoted")) refuse("expected a table after FROM or JOIN.");
      const name = (token as Token).text;
      if (this.is(".", 1) || this.is("(", 1) || !this.tables.has(name))
        refuse(`"${name}" is not a table of this query.`, `Read \`${SQL_TABLE}\` or a CTE defined above. Names are case-sensitive, and there is no namespace.`);
      this.name("a table");
      this.out.push(quoteIdentifier(name));
      this.qualifiers.add(name);
    }
    const next = this.tokens[this.pos];
    if (next && (next.upper === "AS" || next.kind === "quoted" || (next.kind === "word" && !RESERVED.has(next.upper)))) {
      this.takeWord("AS");
      const alias = this.name("an alias");
      this.out.push("AS", quoteIdentifier(alias));
      this.qualifiers.add(alias);
    }
    const after = this.tokens[this.pos];
    if (!after || this.is(")") || this.is(",")) return;
    if (
      after.kind === "word" &&
      (after.upper === "ON" ||
        after.upper === "USING" ||
        JOIN_WORDS.has(after.upper) ||
        CLAUSES.has(after.upper) ||
        ((after.upper === "GROUP" || after.upper === "ORDER") && this.isWord("BY", 1)))
    )
      return;
    refuse(`"${after.text}" is not expected after a table.`);
  }

  // One step of an expression: a token, a name with its qualifier, a call, or a parenthesis and what it holds.
  private expression(depth: number): void {
    const token = this.tokens[this.pos] as Token;
    if (this.is("(")) {
      const filter = this.isWord("FILTER", -1);
      this.emit();
      if (this.isWord("SELECT")) this.query(depth + 1);
      else this.group(depth + 1, filter);
      this.close();
      return;
    }
    if (this.is(".")) refuse('unexpected ".".');
    if (token.kind === "quoted" || (token.kind === "word" && !RESERVED.has(token.upper))) {
      this.reference(token);
      return;
    }
    if (REFUSED.has(token.upper) || token.upper === "WITH") refuse(`${token.upper} is not supported here.`, "A query is one read-only SELECT. Put every WITH at the start.");
    if (token.upper === "AS") {
      this.emit();
      // An alias, or the type in CAST(x AS type). A clause's name here would read as the clause.
      const next = this.tokens[this.pos];
      if (!next || (next.kind !== "quoted" && next.kind !== "word") || RESERVED.has(next.upper))
        refuse("expected a name after AS.", "Put double quotes around a name that is also a SQL word.");
      if (this.is(".", 1)) refuse('unexpected ".".');
      this.out.push(next.kind === "quoted" ? quoteIdentifier(next.text) : next.text);
      this.pos++;
      return;
    }
    this.emit();
  }

  private reference(token: Token): void {
    const first = token.kind === "quoted" ? quoteIdentifier(token.text) : token.text;
    this.pos++;
    if (!this.is(".")) {
      const attribute = token.kind === "word" ? this.attribute(token) : null;
      this.out.push(attribute ?? first);
      return;
    }
    this.pos++;
    this.qualified.push(token.text);
    const column = this.tokens[this.pos];
    const qualifier = quoteIdentifier(token.text);
    if (this.is("*")) {
      this.pos++;
      this.out.push(`${qualifier}.*`);
      return;
    }
    if (!column || (column.kind !== "word" && column.kind !== "quoted") || RESERVED.has(column.upper)) refuse(`expected a column after "${token.text}.".`);
    this.pos++;
    if (this.is(".")) refuse(`"${token.text}.${(column as Token).text}." has too many parts.`);
    const attribute = this.attribute(column as Token, qualifier);
    if (!attribute && this.is("(")) refuse(`"${token.text}.${(column as Token).text}" is not a function.`);
    this.out.push(attribute ?? `${qualifier}.${quoteIdentifier((column as Token).text)}`);
  }

  // attr('user.id') and attr_num('http.status_code'): an attribute's text or number, NULL when the event has none.
  private attribute(token: Token, qualifier?: string): string | null {
    const numeric = token.upper === "ATTR_NUM";
    if (token.kind !== "word" || !(numeric || token.upper === "ATTR") || !this.is("(")) return null;
    const key = this.tokens[this.pos + 1];
    if (key?.kind !== "string" || !this.is(")", 2)) refuse(`${token.text}() takes one attribute's name, in single quotes.`);
    this.pos += 3;
    assertKey((key as Token).text.slice(1, -1));
    const column = (name: string) => `${qualifier ? `${qualifier}.` : ""}"${name}"`;
    const [names, values] = numeric ? ["numAttrNames", "numAttrValues"] : ["attrNames", "attrValues"];
    return `${column(values as string)}[CAST(array_position(${column(names as string)}, ${(key as Token).text}) AS BIGINT)]`;
  }

  // Arguments, a list, or a window's PARTITION BY and ORDER BY: no clause but those, and FILTER's WHERE.
  private group(depth: number, filter: boolean): void {
    if (depth > MAX_DEPTH) refuse("it is nested too deeply.");
    if (filter && this.isWord("WHERE")) this.emit();
    while (this.pos < this.tokens.length && !this.is(")")) {
      const token = this.tokens[this.pos] as Token;
      if (token.upper === "FROM") refuse("FROM is not supported inside a function.", "Use date_part('hour', timestamp) for EXTRACT, and substr() for SUBSTRING.");
      const ordersRows = token.upper === "ORDER" && this.isWord("BY", 1);
      // left(…) and right(…) are functions, as well as the words before JOIN.
      const isFunction = JOIN_WORDS.has(token.upper) && token.upper !== "JOIN" && this.is("(", 1);
      if (token.upper === "SELECT" || CLAUSES.has(token.upper) || (JOIN_WORDS.has(token.upper) && !isFunction)) refuse(`${token.upper} is not expected here.`);
      if (ordersRows) this.emit();
      else this.expression(depth);
    }
  }

  private count(word: string, depth: number): void {
    const token = this.tokens[this.pos];
    if (token?.kind !== "number" || !/^\d{1,9}$/.test(token.text)) refuse(`${word} takes a whole number.`);
    const value = Number((token as Token).text);
    if (word === "LIMIT" && (value < 1 || value > MAX_SQL_LIMIT)) refuse(`LIMIT is between 1 and ${MAX_SQL_LIMIT}.`);
    this.emit();
    const next = this.tokens[this.pos];
    if (next && !this.is(")") && !CLAUSES.has(next.upper)) refuse(`"${next.text}" is not expected after ${word}.`);
    if (depth > 0) return;
    if (word === "LIMIT") this.limit = value;
    else this.offset = true;
  }

  // A clause starts where an expression has ended. Elsewhere its word could be read as a column's name, and the
  // clause it seems to end would go on.
  private afterOperand(token: Token): void {
    const previous = this.tokens[this.pos - 1];
    // `*` ends one only as SELECT * or e.*, which FROM follows; anywhere else it multiplies.
    const closing = token.upper === "FROM" ? [")", "]", "*"] : [")", "]"];
    const ends = previous && (previous.kind === "op" ? closing.includes(previous.text) : !EXPECTS_OPERAND.has(previous.upper) && !JOIN_WORDS.has(previous.upper));
    if (!ends) refuse(`${token.upper} is not expected here.`, "Put double quotes around a name that is also a SQL word.");
  }

  private name(what: string): string {
    const token = this.tokens[this.pos];
    if (!token || !(token.kind === "quoted" || (token.kind === "word" && !RESERVED.has(token.upper)))) refuse(`expected ${what}.`);
    const { text } = token as Token;
    // No dots: a CTE called "loglane.events" could be looked up as the table of that name.
    if (!NAME_PATTERN.test(text) || TAKEN_NAMES.has(text.toLowerCase())) refuse(`"${text}" cannot be the name of a table, CTE or alias.`, "Use letters, digits and _.");
    this.pos++;
    return text;
  }

  private is(op: string, ahead = 0): boolean {
    const token = this.tokens[this.pos + ahead];
    return token?.kind === "op" && token.text === op;
  }

  private isWord(word: string, ahead = 0): boolean {
    return this.tokens[this.pos + ahead]?.upper === word;
  }

  private take(op: string): boolean {
    if (!this.is(op)) return false;
    this.pos++;
    return true;
  }

  private takeWord(word: string): boolean {
    if (!this.isWord(word)) return false;
    this.pos++;
    return true;
  }

  private emit(): void {
    const token = this.tokens[this.pos++] as Token;
    this.out.push(token.kind === "quoted" ? quoteIdentifier(token.text) : token.text);
  }

  private close(): void {
    if (!this.is(")")) refuse("a parenthesis is not closed.");
    this.emit();
  }
}

export function scopedEventsSql(scope: LakeScope): string {
  const own = workspaceClause(scope.workspaceId, "lake");
  const columns = SQL_COLUMNS.map((name) => `CASE WHEN ${own} THEN ${quoteIdentifier(name)} END AS ${quoteIdentifier(name)}`);
  return `SELECT ${columns.join(", ")}\nFROM ${LAKE_FROM}\nWHERE ${lakeWhere(scope)}`;
}

export function compileUserSql(query: string, scope: LakeScope): { sql: string; limit: number } {
  if (query.length > MAX_SQL_CHARS) refuse(`it is longer than ${MAX_SQL_CHARS} characters.`);
  const compiler = new Compiler(tokenize(query));
  const { ctes, select } = compiler.compile();
  const limit = compiler.limit ?? DEFAULT_SQL_LIMIT;
  const sources = [`"${SQL_TABLE}" AS (${scopedEventsSql(scope)})`, ...ctes];
  return { sql: `WITH ${sources.join(",\n")}\n${select}${compiler.limit === undefined ? `\nLIMIT ${limit}` : ""}`, limit };
}
