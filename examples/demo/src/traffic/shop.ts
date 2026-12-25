import { type Attributes, type Failure, type Log, type Metric, type Random, type Span, Trace } from "./otlp.ts";

// A shop that sells outdoor gear: who calls whom, how long it takes, and what goes wrong.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Language = "nodejs" | "go" | "java" | "python";
interface Service {
  language: Language;
  /** Its versions, oldest first. The last one runs now. */
  versions: string[];
}
export const SERVICES: Record<string, Service> = {
  storefront: { language: "nodejs", versions: ["3.41.2", "3.42.0"] },
  "api-gateway": { language: "go", versions: ["1.19.4"] },
  auth: { language: "go", versions: ["2.6.0"] },
  catalog: { language: "nodejs", versions: ["5.12.1", "5.13.0"] },
  search: { language: "python", versions: ["1.8.3"] },
  recommendations: { language: "python", versions: ["0.23.0"] },
  cart: { language: "nodejs", versions: ["2.2.7"] },
  orders: { language: "java", versions: ["4.7.0"] },
  billing: { language: "nodejs", versions: ["2.13.5", "2.14.0", "2.13.5"] },
  inventory: { language: "java", versions: ["3.3.1"] },
  shipping: { language: "go", versions: ["1.11.2"] },
  notifications: { language: "nodejs", versions: ["1.5.9"] },
  "support-api": { language: "nodejs", versions: ["0.9.3", "0.10.0"] },
  "insights-api": { language: "python", versions: ["0.4.1"] },
  "ci-agent": { language: "nodejs", versions: ["0.2.6"] },
};

/** What happened over the days before the seed. Live traffic has none of it. */
export interface Story {
  deploys: Array<{ service: string; version: string; at: number }>;
  badDeploy: { from: number; to: number };
  slowInventory: { from: number; to: number };
  sale: { from: number; to: number };
}

export function storyBefore(now: number): Story {
  const badDeploy = { from: now - 27 * HOUR, to: now - 27 * HOUR + 38 * MINUTE };
  return {
    badDeploy,
    slowInventory: { from: now - 9 * HOUR, to: now - 9 * HOUR + 52 * MINUTE },
    sale: { from: now - 20 * HOUR, to: now - 17 * HOUR },
    deploys: [
      { service: "catalog", version: "5.13.0", at: now - 39 * HOUR },
      { service: "billing", version: "2.14.0", at: badDeploy.from },
      { service: "billing", version: "2.13.5", at: badDeploy.to },
      { service: "support-api", version: "0.10.0", at: now - 15 * HOUR },
      { service: "storefront", version: "3.42.0", at: now - 4 * HOUR },
    ],
  };
}

const during = (window: { from: number; to: number } | undefined, at: number) => window !== undefined && at >= window.from && at < window.to;

export function versionOf(service: string, at: number, story?: Story): string {
  const versions = SERVICES[service]?.versions ?? ["1.0.0"];
  const own = story?.deploys.filter((deploy) => deploy.service === service) ?? [];
  if (!own.length) return versions.at(-1) as string;
  return own.filter((deploy) => deploy.at <= at).at(-1)?.version ?? (versions[0] as string);
}

export function resourceOf(environment: string, story?: Story) {
  return (service: string, at: number): Attributes => ({
    "service.name": service,
    "service.namespace": "shop",
    "service.version": versionOf(service, at, story),
    "deployment.environment.name": environment,
    "cloud.provider": "aws",
    "cloud.region": "us-east-1",
    "telemetry.sdk.language": SERVICES[service]?.language,
    "telemetry.sdk.name": "opentelemetry",
  });
}

/** The carrier's API times out for 14 minutes every 3 hours, so there is always an incident to look at. */
export const carrierDown = (at: number) => at % (3 * HOUR) < 14 * MINUTE;

/** Busy in the afternoon, quiet at night: 0.35 to 1.6. */
export function load(at: number, story?: Story): number {
  const hour = (at / HOUR) % 24;
  return (0.95 + 0.6 * Math.cos(((hour - 19) / 24) * 2 * Math.PI)) * (during(story?.sale, at) ? 2.2 : 1);
}

// ---------- failures ----------

const stack = (type: string, message: string, ...frames: string[]) => `${type}: ${message}\n${frames.map((frame) => `    at ${frame}`).join("\n")}`;
const node = (type: string, message: string, ...frames: string[]): Failure => ({
  type,
  message,
  stack: stack(type, message, ...frames, "process.processTicksAndRejections (node:internal/process/task_queues:105:5)"),
});
const java = (type: string, message: string, ...frames: string[]): Failure => ({
  type,
  message,
  stack: `${stack(type, message, ...frames)}\n    at org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:885)`,
});
const python = (type: string, message: string, ...frames: string[]): Failure => ({
  type,
  message,
  stack: `Traceback (most recent call last):\n${frames.map((frame) => `  File ${frame}`).join("\n")}\n${type}: ${message}`,
});
const go = (type: string, message: string, ...frames: string[]): Failure => ({ type, message, stack: `${message}\n\ngoroutine 184 [running]:\n${frames.join("\n")}` });

const FAILURES = {
  taxRegion: () =>
    node(
      "TypeError",
      "Cannot read properties of undefined (reading 'taxRate')",
      "computeTax (/app/src/billing/tax.ts:48:27)",
      "createInvoice (/app/src/billing/invoice.ts:112:18)",
      "POST /charges (/app/src/routes/charges.ts:37:21)",
    ),
  declined: () =>
    node(
      "CardDeclinedError",
      "The card was declined: insufficient_funds",
      "StripeGateway.confirm (/app/src/gateways/stripe.ts:91:13)",
      "charge (/app/src/billing/charge.ts:64:20)",
      "POST /charges (/app/src/routes/charges.ts:41:19)",
    ),
  lock: (r: Random) =>
    java(
      "org.springframework.dao.CannotAcquireLockException",
      `could not obtain lock on row in relation "stock_levels" for sku SKU-${r.int(1000, 9999)}`,
      "shop.inventory.StockRepository.reserve(StockRepository.java:88)",
      "shop.inventory.ReservationService.reserve(ReservationService.java:51)",
      "shop.inventory.ReservationController.post(ReservationController.java:34)",
    ),
  carrier: () =>
    go(
      "context.DeadlineExceeded",
      'Get "https://api.carrier.example/v2/rates": context deadline exceeded',
      "shop/shipping/carrier.(*Client).Rates(0xc0001a2000)\n\t/app/carrier/client.go:73 +0x1f4",
      "shop/shipping/http.(*Server).quote(0xc000198000)\n\t/app/http/quote.go:41 +0x2c8",
    ),
  index: () =>
    python(
      "opensearchpy.exceptions.ConnectionTimeout",
      "ConnectionTimeout caused by - ReadTimeoutError(Read timed out. (read timeout=2))",
      '"/app/search/api.py", line 58, in search_products',
      '"/app/search/index.py", line 121, in query',
    ),
  mail: (r: Random) =>
    node(
      "MailRejectedError",
      `550 5.1.1 The email account shopper${r.int(100, 999)}@example.com does not exist`,
      "SesTransport.send (/app/src/transports/ses.ts:55:11)",
      "sendOrderEmail (/app/src/jobs/order-email.ts:29:9)",
    ),
  session: () => go("ErrTokenExpired", "session token is expired", "shop/auth/session.(*Store).Verify(0xc00011e000)\n\t/app/session/store.go:112 +0x9c"),
};

// ---------- what each service does ----------

interface Context {
  trace: Trace;
  random: Random;
  story?: Story;
  user: string;
  /** The carrier is never down for it. */
  calm: boolean;
}

/** Runs inside `span` from `at` on, and returns when it finished. */
type Work = (context: Context, span: Span, at: number) => number;

class Failed extends Error {
  constructor(
    readonly at: number,
    readonly status: number,
  ) {
    super();
  }
}

const HOSTS: Record<string, string> = { postgresql: "orders-db.internal", redis: "cache.internal", opensearch: "search.internal", mysql: "stock-db.internal" };

function database(
  system: "postgresql" | "redis" | "opensearch" | "mysql",
  namespace: string,
  operation: string,
  table: string,
  statement: string,
  median: number,
  fault?: (context: Context, at: number) => { failure?: Failure; slow?: number },
): Work {
  return ({ ...context }, parent, at) => {
    const { trace, random } = context;
    const { failure, slow = 1 } = fault?.(context, at) ?? {};
    const span = trace.open({
      parent: parent.id,
      service: parent.service,
      scope: `@opentelemetry/instrumentation-${system}`,
      name: `${operation} ${table}`,
      kind: "client",
      start: at,
      attributes: {
        "db.system.name": system,
        "db.namespace": namespace,
        "db.operation.name": operation,
        "db.collection.name": table,
        "db.query.text": statement,
        "server.address": HOSTS[system],
      },
      failure,
    });
    span.end = at + random.around(median) * slow;
    if (failure) {
      trace.log(parent, span.end, "warn", failure.message, { "db.system.name": system });
      throw new Failed(span.end, 503);
    }
    if (slow > 3) trace.log(parent, span.end, "warn", `Slow query on ${table}: ${Math.round(span.end - at)} ms`, { "db.system.name": system });
    return span.end;
  };
}

function external(
  host: string,
  method: string,
  path: string,
  median: number,
  fault?: (context: Context, at: number) => { failure?: Failure; status?: number; took?: number } | undefined,
): Work {
  return (context, parent, at) => {
    const { trace, random } = context;
    const found = fault?.(context, at);
    const span = trace.open({
      parent: parent.id,
      service: parent.service,
      name: `${method} ${path}`,
      kind: "client",
      start: at,
      attributes: { "http.request.method": method, "url.full": `https://${host}${path}`, "server.address": host, "http.response.status_code": found ? found.status : 200 },
      failure: found?.failure,
    });
    span.end = at + (found?.took ?? random.around(median));
    if (found?.failure) {
      trace.log(parent, span.end, "warn", found.failure.message, { "server.address": host });
      throw new Failed(span.end, found.status === 402 ? 402 : 502);
    }
    return span.end;
  };
}

/** Calls another service. When it is optional, its failure is logged and the page goes on without it. */
function call(service: string, route: string, optional = false): Work {
  return (context, parent, at) => {
    const [method = "GET", path = "/"] = route.split(" ");
    const span = context.trace.open({
      parent: parent.id,
      service: parent.service,
      name: route,
      kind: "client",
      start: at,
      attributes: { "http.request.method": method, "url.full": `http://${service}.internal${path}`, "server.address": `${service}.internal` },
    });
    const answer = serve(context, service, route, at + context.random.around(1.2), span.id);
    span.end = answer.end + context.random.around(1);
    span.attributes["http.response.status_code"] = answer.status;
    if (answer.status < 500 && answer.status !== 402) return span.end;
    span.failed = true;
    if (!optional) throw new Failed(span.end, answer.status);
    context.trace.log(parent, span.end, "warn", `${service} answered ${answer.status}, going on without it`);
    return span.end;
  };
}

/** Publishes to a queue that another service reads later, in the same trace. */
function publish(queue: string, consumer: string, work: Work[]): Work {
  return (context, parent, at) => {
    const { trace, random } = context;
    const attributes = { "messaging.system": "aws_sqs", "messaging.destination.name": queue };
    const sent = trace.open({
      parent: parent.id,
      service: parent.service,
      scope: "@opentelemetry/instrumentation-aws-sdk",
      name: `publish ${queue}`,
      kind: "producer",
      start: at,
      attributes: { ...attributes, "messaging.operation.type": "send", "messaging.operation.name": "publish" },
    });
    sent.end = at + random.around(7);
    const start = sent.end + random.around(180, 0.8);
    const read = trace.open({
      parent: sent.id,
      service: consumer,
      scope: "@opentelemetry/instrumentation-aws-sdk",
      name: `process ${queue}`,
      kind: "consumer",
      start,
      attributes: { ...attributes, "messaging.operation.type": "process", "messaging.operation.name": "process" },
    });
    try {
      read.end = work.reduce((now, step) => step(context, read, now), start + random.around(2));
      trace.log(read, read.end, "info", `Processed a message of ${queue} in ${Math.round(read.end - start)} ms`);
    } catch (error) {
      if (!(error instanceof Failed)) throw error;
      read.end = error.at;
      read.failed = true;
      trace.log(read, read.end, "warn", `Message of ${queue} goes back to the queue, attempt ${random.int(1, 3)} of 5`);
    }
    return sent.end;
  };
}

const say =
  (level: "info" | "warn" | "debug", message: (random: Random, context: Context) => string, attributes?: (random: Random) => Attributes): Work =>
  (context, span, at) => {
    context.trace.log(span, at, level, message(context.random, context), attributes?.(context.random));
    return at + 0.1;
  };
const sometimes =
  (probability: number, work: Work): Work =>
  (context, span, at) =>
    context.random.chance(probability) ? work(context, span, at) : at;
const compute =
  (median: number): Work =>
  (context, _, at) =>
    at + context.random.around(median);

const inventoryFault = ({ random, story }: Context, at: number) => {
  if (!during(story?.slowInventory, at)) return { failure: random.chance(0.002) ? FAILURES.lock(random) : undefined };
  return random.chance(0.16) ? { failure: FAILURES.lock(random), slow: 60 } : { slow: random.around(38) };
};

const ROUTES: Record<string, Record<string, Work[]>> = {
  storefront: {
    "GET /": [call("api-gateway", "GET /v1/home"), compute(28)],
    "GET /products/[slug]": [call("api-gateway", "GET /v1/products/:id"), compute(22)],
    "GET /search": [call("api-gateway", "GET /v1/search"), compute(18)],
    "POST /cart/items": [call("api-gateway", "POST /v1/cart/items"), compute(3)],
    "GET /checkout": [call("api-gateway", "GET /v1/checkout"), compute(20)],
    "POST /checkout": [call("api-gateway", "POST /v1/orders"), compute(6)],
    "GET /account/orders": [call("api-gateway", "GET /v1/orders"), compute(16)],
    "POST /login": [call("api-gateway", "POST /v1/sessions"), compute(5)],
  },
  "api-gateway": {
    "GET /v1/home": [call("catalog", "GET /collections/:id"), call("recommendations", "GET /recommendations", true)],
    "GET /v1/products/:id": [call("catalog", "GET /products/:id"), call("inventory", "GET /stock/:sku", true), call("recommendations", "GET /recommendations", true)],
    "GET /v1/search": [call("search", "GET /search")],
    "POST /v1/cart/items": [call("auth", "POST /verify"), call("cart", "POST /items")],
    "GET /v1/checkout": [call("auth", "POST /verify"), call("cart", "GET /cart"), call("shipping", "POST /quotes", true)],
    "POST /v1/orders": [call("auth", "POST /verify"), call("orders", "POST /orders")],
    "GET /v1/orders": [call("auth", "POST /verify"), call("orders", "GET /orders")],
    "POST /v1/sessions": [call("auth", "POST /sessions")],
  },
  auth: {
    "POST /verify": [
      database("redis", "sessions", "GET", "session", "GET session:?", 0.9),
      (context, span, at) => {
        if (!context.random.chance(0.004)) return at;
        span.failure = FAILURES.session();
        throw new Failed(at, 401);
      },
    ],
    "POST /sessions": [
      database("postgresql", "accounts", "SELECT", "users", "SELECT id, password_hash FROM users WHERE email = $1", 4),
      compute(68),
      database("redis", "sessions", "SET", "session", "SET session:? ? EX 86400", 1),
      say("info", (_, { user }) => `Signed in ${user}`),
    ],
  },
  catalog: {
    "GET /collections/:id": [
      database("redis", "catalog", "GET", "collection", "GET collection:?", 1.1),
      sometimes(0.2, database("postgresql", "catalog", "SELECT", "collections", "SELECT * FROM collections JOIN products USING (collection_id) WHERE collection_id = $1", 14)),
    ],
    "GET /products/:id": [
      database("redis", "catalog", "GET", "product", "GET product:?", 1),
      sometimes(0.35, (context, span, at) => {
        context.trace.log(span, at, "debug", `Cache miss for product:${context.random.int(1000, 9999)}`);
        const read = database("postgresql", "catalog", "SELECT", "products", "SELECT * FROM products WHERE id = $1", 6)(context, span, at);
        return database("redis", "catalog", "SET", "product", "SET product:? ? EX 300", 1)(context, span, read);
      }),
    ],
  },
  search: {
    "GET /search": [
      compute(4),
      database("opensearch", "products", "search", "products", '{"query":{"multi_match":{"query":"?"}}}', 46, ({ random }) => ({
        failure: random.chance(0.007) ? FAILURES.index() : undefined,
        slow: random.chance(0.03) ? 9 : 1,
      })),
      say(
        "info",
        (random) =>
          `Search for "${random.pick(["tent", "rain jacket", "trail shoes", "headlamp", "sleeping bag", "carabiner", "water filter"])}" returned ${random.int(0, 48)} products`,
      ),
    ],
  },
  recommendations: { "GET /recommendations": [database("redis", "features", "MGET", "features", "MGET feature:?", 2), compute(31)] },
  cart: {
    "GET /cart": [database("redis", "carts", "HGETALL", "cart", "HGETALL cart:?", 1.3)],
    "POST /items": [call("inventory", "GET /stock/:sku"), database("redis", "carts", "HSET", "cart", "HSET cart:? ? ?", 1.2)],
  },
  orders: {
    "GET /orders": [database("postgresql", "orders", "SELECT", "orders", "SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20", 11)],
    "GET /orders/:id": [database("postgresql", "orders", "SELECT", "orders", "SELECT * FROM orders WHERE id = $1", 5)],
    "POST /orders": [
      call("inventory", "POST /reservations"),
      call("billing", "POST /charges"),
      database("postgresql", "orders", "INSERT", "orders", "INSERT INTO orders (id, user_id, total, status) VALUES ($1, $2, $3, $4)", 8),
      say(
        "info",
        (random) => `Order ord_${random.int(100000, 999999)} placed`,
        (random) => ({ "order.total": random.int(1900, 42000) / 100, "order.items": random.int(1, 6), "order.currency": "USD" }),
      ),
      publish("order-placed", "notifications", [
        external("email.us-east-1.amazonaws.com", "POST", "/v2/email/outbound-emails", 88, ({ random }) =>
          random.chance(0.012) ? { failure: FAILURES.mail(random), status: 400 } : undefined,
        ),
      ]),
      publish("shipment-requested", "shipping", [
        external("api.carrier.example", "POST", "/v2/labels", 240, carrierFault),
        database("postgresql", "shipping", "INSERT", "shipments", "INSERT INTO shipments (order_id, label) VALUES ($1, $2)", 6),
      ]),
    ],
  },
  billing: {
    "POST /charges": [
      database("postgresql", "billing", "SELECT", "customers", "SELECT * FROM customers WHERE user_id = $1", 4),
      (context, span, at) => {
        if (!during(context.story?.badDeploy, at) || !context.random.chance(0.42)) return at + 1;
        span.failure = FAILURES.taxRegion();
        context.trace.log(span, at + 1, "warn", "Could not make the invoice", { "invoice.region": "CA-QC" });
        throw new Failed(at + 1, 500);
      },
      external("api.stripe.com", "POST", "/v1/payment_intents", 310, ({ random }) =>
        random.chance(0.045) ? { failure: FAILURES.declined(), status: 402, took: random.around(280) } : undefined,
      ),
      database("postgresql", "billing", "INSERT", "charges", "INSERT INTO charges (id, customer_id, amount) VALUES ($1, $2, $3)", 5),
    ],
    "POST /refunds": [
      external("api.stripe.com", "POST", "/v1/refunds", 420),
      database("postgresql", "billing", "INSERT", "refunds", "INSERT INTO refunds (id, charge_id, amount) VALUES ($1, $2, $3)", 5),
    ],
  },
  inventory: {
    "GET /stock/:sku": [database("mysql", "stock", "SELECT", "stock_levels", "SELECT available FROM stock_levels WHERE sku = ?", 5, inventoryFault)],
    "POST /reservations": [database("mysql", "stock", "UPDATE", "stock_levels", "UPDATE stock_levels SET reserved = reserved + ? WHERE sku = ?", 9, inventoryFault)],
  },
  shipping: {
    "POST /quotes": [external("api.carrier.example", "GET", "/v2/rates", 165, carrierFault)],
    "GET /shipments/:id": [
      database("postgresql", "shipping", "SELECT", "shipments", "SELECT * FROM shipments WHERE order_id = $1", 5),
      external("api.carrier.example", "GET", "/v2/tracking", 140, carrierFault),
    ],
  },
};

function carrierFault({ random, calm }: Context, at: number) {
  return random.chance(!calm && carrierDown(at) ? 0.7 : 0.004) ? { failure: FAILURES.carrier(), status: 504, took: 5000 + random.next() * 12 } : undefined;
}

/** One service answering one request. */
export function serve(context: Context, service: string, route: string, start: number, parent?: string): { span: Span; end: number; status: number } {
  const { trace, random } = context;
  const [method = "GET", path = "/"] = route.split(" ");
  const span = trace.open({
    parent,
    service,
    name: route,
    kind: "server",
    start,
    attributes: { "http.request.method": method, "http.route": path, "url.path": path, "user.id": context.user, "server.address": `${service}.internal` },
  });
  let status = method === "POST" && /orders|items|charges|reservations|refunds/.test(path) ? 201 : 200;
  let at = start + random.around(1.5);
  try {
    for (const step of ROUTES[service]?.[route] ?? []) at = step(context, span, at) + random.around(0.4);
  } catch (error) {
    if (!(error instanceof Failed)) throw error;
    at = error.at + 0.5;
    status = error.status;
    if (status >= 500) span.failed = true;
  }
  span.end = at;
  span.attributes["http.response.status_code"] = status;
  if (service === "api-gateway") {
    trace.log(span, at, status >= 400 ? "warn" : "info", `${method} ${path} ${status} in ${Math.round(at - start)} ms`, {
      "http.response.status_code": status,
      "client.country": random.weighted([
        ["US", 6],
        ["CA", 2],
        ["MX", 2],
        ["CO", 2],
        ["DE", 1],
        ["GB", 1],
      ] as const),
    });
  }
  return { span, end: at, status };
}

const PAGES: ReadonlyArray<readonly [string, number]> = [
  ["GET /", 14],
  ["GET /products/[slug]", 34],
  ["GET /search", 20],
  ["POST /cart/items", 11],
  ["GET /checkout", 7],
  ["POST /checkout", 6],
  ["GET /account/orders", 5],
  ["POST /login", 3],
];

export const shopper = (random: Random) => `usr_${(random.int(0, 480) * 7919 + 100_003).toString(36)}`;

/** One page a shopper opened. */
export function visit(random: Random, at: number, options: { story?: Story; calm?: boolean } = {}): Trace {
  const trace = new Trace();
  // Many try to pay again while billing is broken.
  const page = during(options.story?.badDeploy, at) && random.chance(0.45) ? "POST /checkout" : random.weighted(PAGES);
  serve({ trace, random, story: options.story, user: shopper(random), calm: options.calm ?? false }, "storefront", page, at);
  return trace;
}

// ---------- jobs, logs and metrics ----------

/** A job that runs on a schedule, with no request behind it. */
export function nightlySync(random: Random, at: number): Trace {
  const trace = new Trace();
  const root = trace.open({
    service: "inventory",
    scope: "spring-scheduling",
    name: "StockSync.run",
    kind: "internal",
    start: at,
    attributes: { "job.name": "stock-sync", "job.items": random.int(900, 1400) },
  });
  trace.log(root, at, "info", "Stock sync started");
  let now = at + 5;
  for (let page = 1; page <= 6; page++) {
    const span = trace.open({
      parent: root.id,
      service: "inventory",
      name: "GET /stock",
      kind: "client",
      start: now,
      attributes: {
        "http.request.method": "GET",
        "url.full": `https://erp.supplier.example/stock?page=${page}`,
        "server.address": "erp.supplier.example",
        "http.response.status_code": 200,
      },
    });
    span.end = now + random.around(620);
    const write = trace.open({
      parent: root.id,
      service: "inventory",
      scope: "jdbc",
      name: "UPDATE stock_levels",
      kind: "client",
      start: span.end,
      attributes: { "db.system.name": "mysql", "db.namespace": "stock", "db.operation.name": "UPDATE", "db.collection.name": "stock_levels" },
    });
    write.end = span.end + random.around(95);
    now = write.end + 2;
  }
  root.end = now;
  trace.log(root, now, "info", `Stock sync finished in ${Math.round(now - at)} ms`);
  return trace;
}

/** What the services log on their own. */
export function chatter(random: Random, at: number): Log[] {
  const line = (service: string, level: Log["level"], message: string, attributes?: Attributes): Log => ({ service, at: at + random.next() * MINUTE, level, message, attributes });
  const lines = [
    line("catalog", "debug", `Refreshed ${random.int(40, 220)} products in the cache`),
    line("notifications", "info", `Polled order-placed: ${random.int(0, 9)} messages`),
    line("search", "info", `Index products has ${random.int(18200, 18260)} documents, ${random.int(1, 9)} segments`),
  ];
  if (random.chance(0.15)) lines.push(line("orders", "info", `G1 pause of ${random.int(8, 60)} ms, heap ${random.int(380, 760)} MB of 1024 MB`));
  if (random.chance(0.12))
    lines.push(
      line("api-gateway", "warn", `Rate limit reached for 203.0.113.${random.int(1, 254)}: ${random.int(301, 900)} requests in 60 s`, { "client.address": "203.0.113.x" }),
    );
  if (random.chance(0.06)) lines.push(line("recommendations", "warn", `Model features are ${random.int(16, 55)} minutes old`));
  if (random.chance(0.05)) lines.push(line("billing", "warn", `Stripe webhook evt_${random.hex(14)} arrived ${random.int(2, 5)} times, kept once`));
  return lines;
}

const BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export function histogram(values: readonly number[], bounds = BOUNDS) {
  const counts = new Array<number>(bounds.length + 1).fill(0);
  for (const value of values) {
    const index = bounds.findIndex((bound) => value <= bound);
    const slot = index === -1 ? bounds.length : index;
    counts[slot] = (counts[slot] ?? 0) + 1;
  }
  return { bounds, counts, sum: values.reduce((total, value) => total + value, 0), min: Math.min(...values), max: Math.max(...values) };
}

const COUNTING_SINCE = Date.UTC(2026, 11, 1);
// Grows with the time and nothing else, so whoever sends it agrees on the total without keeping it.
const total = (at: number, perHour: number) => {
  const hours = (at - COUNTING_SINCE) / HOUR;
  return Math.max(0, Math.floor(perHour * (0.95 * hours + ((0.6 * 24) / (2 * Math.PI)) * Math.sin(((hours - 19) / 24) * 2 * Math.PI))) + perHour * 3);
};

/** One reading of every metric, `every` ms after the last. `traces` are those of that time. */
export function readings(random: Random, at: number, every: number, traces: readonly Trace[], story?: Story): Metric[] {
  const busy = load(at, story);
  const since = at - every;
  const metrics: Metric[] = [];
  for (const [service, { language }] of Object.entries(SERVICES)) {
    const base = language === "java" ? 620 : language === "python" ? 340 : language === "go" ? 70 : 180;
    // The memory of `notifications` leaks until its nightly restart.
    const leak = service === "notifications" ? ((at / HOUR) % 24) * 14 : 0;
    metrics.push(
      { service, at, type: "gauge", name: "process.cpu.utilization", unit: "1", value: Math.min(0.97, (0.14 + 0.2 * busy) * random.around(1, 0.12)) },
      { service, at, type: "gauge", name: "process.memory.usage", unit: "By", value: Math.round((base + leak) * random.around(1, 0.03) * 1_048_576) },
    );
    const served = traces.flatMap((trace) => trace.spans).filter((span) => span.service === service && span.kind === "server");
    if (served.length)
      metrics.push({ service, at, since, type: "histogram", name: "http.server.request.duration", unit: "s", ...histogram(served.map((span) => (span.end - span.start) / 1000)) });
  }
  const slow = during(story?.slowInventory, at);
  for (const [service, pool, size] of [
    ["orders", "orders", 40],
    ["billing", "billing", 20],
    ["inventory", "stock", 30],
  ] as const) {
    const used = slow && service === "inventory" ? size : Math.min(size, Math.round(size * 0.3 * busy * random.around(1, 0.25)));
    metrics.push({
      service,
      at,
      type: "gauge",
      name: "db.client.connection.count",
      unit: "{connection}",
      attributes: { "db.client.connection.pool.name": pool, "db.client.connection.state": "used" },
      value: used,
    });
  }
  const waiting = carrierDown(at) ? 40 + (at % (3 * HOUR)) / 9000 : random.int(0, 6);
  metrics.push(
    {
      service: "shipping",
      at,
      type: "gauge",
      name: "messaging.queue.depth",
      unit: "{message}",
      attributes: { "messaging.destination.name": "shipment-requested" },
      value: Math.round(waiting),
    },
    {
      service: "notifications",
      at,
      type: "gauge",
      name: "messaging.queue.depth",
      unit: "{message}",
      attributes: { "messaging.destination.name": "order-placed" },
      value: random.int(0, 9),
    },
  );
  for (const [method, perHour] of [
    ["card", 58],
    ["paypal", 21],
    ["gift_card", 4],
  ] as const) {
    metrics.push({
      service: "orders",
      at,
      since: COUNTING_SINCE,
      type: "counter",
      name: "shop.orders.placed",
      unit: "{order}",
      attributes: { "payment.method": method },
      value: total(at, perHour),
    });
    metrics.push({
      service: "orders",
      at,
      since: COUNTING_SINCE,
      type: "counter",
      name: "shop.revenue",
      unit: "USD",
      attributes: { "payment.method": method },
      value: total(at, perHour) * 84,
    });
  }
  return metrics;
}

// ---------- the browser, as plain JSON events ----------

export function pageView(random: Random, at: number, story?: Story): Record<string, unknown> {
  const page = random.weighted([
    ["/", 3],
    ["/products/[slug]", 7],
    ["/search", 4],
    ["/checkout", 2],
  ] as const);
  const browser = random.weighted([
    ["Chrome", 6],
    ["Safari", 4],
    ["Firefox", 1],
    ["Edge", 1],
  ] as const);
  const event = {
    timestamp: Math.round(at),
    page,
    browser,
    device: random.weighted([
      ["mobile", 6],
      ["desktop", 4],
    ] as const),
    country: random.weighted([
      ["US", 6],
      ["CA", 2],
      ["MX", 2],
      ["CO", 2],
      ["DE", 1],
      ["GB", 1],
    ] as const),
    environment: "production",
    version: versionOf("storefront", at, story),
    user: { id: shopper(random) },
  };
  if (random.chance(0.03)) {
    const found = random.weighted([
      ["wallet", 3],
      ["chunk", 2],
      ["hydrate", 2],
    ] as const);
    const failure = {
      wallet: node(
        "TypeError",
        "window.ApplePaySession is not a constructor",
        "openWallet (https://shop.example/_next/static/chunks/checkout-9f31c2aa.js:1:20418)",
        "onClick (https://shop.example/_next/static/chunks/checkout-9f31c2aa.js:1:21177)",
      ),
      chunk: node("ChunkLoadError", "Loading chunk 4127 failed", "loadChunk (https://shop.example/_next/static/chunks/webpack-77ab10fe.js:1:3310)"),
      hydrate: node(
        "Error",
        "Hydration failed because the server rendered HTML didn't match the client",
        "ProductPrice (https://shop.example/_next/static/chunks/product-55c0d1ee.js:1:8841)",
      ),
    }[found];
    return { ...event, level: "error", message: failure.message, error: { name: failure.type, message: failure.message, stack: failure.stack } };
  }
  const slow = event.device === "mobile" ? 1.5 : 1;
  return {
    ...event,
    level: "info",
    message: `Page view of ${page}`,
    vitals: {
      lcp: Math.round(random.around(1500) * slow),
      inp: Math.round(random.around(110) * slow),
      cls: Math.round(random.around(0.04, 0.9) * 1000) / 1000,
      ttfb: Math.round(random.around(260) * slow),
    },
  };
}
