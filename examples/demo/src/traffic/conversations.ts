import type { Agent, Step, Turn } from "./agents.ts";
import type { Random } from "./otlp.ts";

// What people ask the agents, and what the agents do about it.

export interface Script {
  agent: Agent;
  weight: number;
  /** Whether someone is behind it; a pull request opens the reviewer's by itself. */
  personal?: boolean;
  turns(random: Random): Turn[];
}

const REFUNDS: Agent = {
  name: "refund_specialist",
  description: "Checks the refund policy and issues refunds",
  service: "support-api",
  route: "POST /chat/:conversationId/messages",
  provider: "anthropic",
  host: "api.anthropic.com",
  models: [["claude-haiku-5-5", 1]],
  scope: "@acme/agents",
  system: "You decide on refunds for an outdoor gear shop. Check the policy before you issue one. Never refund more than was paid. Answer with the decision and the amount.",
  tools: [
    { name: "get_refund_policy", description: "Reads the refund rules for a product category" },
    { name: "issue_refund", description: "Refunds an order, whole or in part, to the card it was paid with" },
  ],
};

const SUPPORT: Agent = {
  name: "support_assistant",
  description: "Answers customers about orders, deliveries and returns",
  service: "support-api",
  route: "POST /chat/:conversationId/messages",
  provider: "anthropic",
  host: "api.anthropic.com",
  models: [
    ["claude-sonnet-5-6", 8],
    ["claude-opus-5-6", 2],
  ],
  scope: "@acme/agents",
  system:
    "You are the support assistant of an outdoor gear shop.\n\n- Look things up before you answer: never guess an order's status.\n- Be brief and warm. Answer in the customer's language.\n- Hand refunds over to refund_specialist.\n- Open a ticket when you cannot solve it yourself.",
  tools: [
    { name: "lookup_order", description: "Finds an order by its number" },
    { name: "track_shipment", description: "Reads where a shipment is from the carrier" },
    { name: "search_help_center", description: "Searches the help articles by meaning" },
    { name: "update_address", description: "Changes the delivery address of an order that has not shipped" },
    { name: "create_ticket", description: "Opens a ticket for a person to follow up" },
    { name: "transfer_to_refund_specialist", description: "Hands a refund over to the refund specialist" },
  ],
};

const SHOPPING: Agent = {
  name: "gear_advisor",
  description: "Helps people choose gear",
  service: "support-api",
  route: "POST /advisor/:conversationId/messages",
  provider: "openai",
  host: "api.openai.com",
  models: [
    ["gpt-5.4-mini", 7],
    ["gpt-5.5", 3],
  ],
  scope: "openai-agents",
  system: "You help people choose outdoor gear from the catalog. Ask about the trip when it matters. Recommend at most three products, with a reason and the price for each.",
  tools: [
    { name: "search_catalog", description: "Finds products by what they are for" },
    { name: "check_stock", description: "Says how many units of a SKU can ship today" },
    { name: "get_weather", description: "Average weather of a place in a month" },
    { name: "add_to_cart", description: "Puts a product in the customer's cart" },
  ],
};

const ANALYST: Agent = {
  name: "data_analyst",
  description: "Answers the team's questions with SQL",
  service: "insights-api",
  route: "POST /ask",
  provider: "gcp.gemini",
  host: "generativelanguage.googleapis.com",
  models: [
    ["gemini-3.8-flash", 6],
    ["gemini-3.1-pro-preview", 4],
  ],
  scope: "pydantic-ai",
  system: "You answer questions about the business with SQL over the warehouse. Look at the tables before you write a query. Read only. Say which period the numbers cover.",
  tools: [
    { name: "describe_table", description: "Columns and types of a table" },
    { name: "run_sql", description: "Runs a read-only query over the warehouse" },
    { name: "make_chart", description: "Draws a chart from the last result" },
  ],
};

const REVIEWER: Agent = {
  name: "code_reviewer",
  description: "Reviews pull requests and fixes failing builds",
  service: "ci-agent",
  route: "POST /webhooks/pull-request",
  provider: "aws.bedrock",
  host: "bedrock-runtime.us-east-1.amazonaws.com",
  models: [["anthropic.claude-opus-5-6", 1]],
  scope: "@acme/ci-agent",
  system: "You review pull requests of the shop's repositories. Read the diff and the code around it, run the tests, and leave only comments that point to a real problem.",
  tools: [
    { name: "read_diff", description: "Reads the diff of a pull request" },
    { name: "read_file", description: "Reads a file of the repository" },
    { name: "run_tests", description: "Runs the tests of a package" },
    { name: "edit_file", description: "Changes a file" },
    { name: "post_comment", description: "Comments on a line of the pull request" },
  ],
};

const PRODUCTS = [
  { name: "Ridgeline 2 tent", sku: "SKU-2210", price: 289 },
  { name: "Cloudbreak rain jacket", sku: "SKU-4102", price: 164 },
  { name: "Talus trail shoes", sku: "SKU-3377", price: 139 },
  { name: "Ember -5 °C sleeping bag", sku: "SKU-1984", price: 219 },
  { name: "Lumen 400 headlamp", sku: "SKU-6051", price: 58 },
  { name: "Creek water filter", sku: "SKU-7420", price: 44 },
  { name: "Basin 45 L backpack", sku: "SKU-5533", price: 198 },
];
const CITIES = ["Denver, CO", "Portland, OR", "Austin, TX", "Montreal, QC", "Bogotá", "Seattle, WA", "Guadalajara"];

const orderId = (random: Random) => `ord_${random.int(100000, 999999)}`;
const lookup = (order: string, result: Record<string, unknown>, think?: string): Step => ({
  tool: "lookup_order",
  args: { order_id: order },
  result: { id: order, ...result },
  calls: ["orders GET /orders/:id"],
  think,
});

const whereIsMyOrder: Script = {
  agent: SUPPORT,
  weight: 9,
  turns(random) {
    const order = orderId(random);
    const product = random.pick(PRODUCTS);
    const city = random.pick(CITIES);
    const days = random.int(1, 3);
    const lost = random.chance(0.12);
    const turns: Turn[] = [
      {
        user: random.pick([
          `Hi, where is my order ${order}?`,
          `my package hasn't arrived, order number is ${order}`,
          `Can you tell me when ${order} gets here? I leave on a trip this weekend`,
          `${order} has said "in transit" for days. What's going on?`,
        ]),
        steps: [
          lookup(
            order,
            { status: "shipped", items: [{ sku: product.sku, name: product.name, quantity: 1 }], total: product.price, shipped_at: "2026-12-21" },
            "They want the delivery status. I need the order first, then the carrier's tracking.",
          ),
          lost
            ? {
                tool: "track_shipment",
                args: { order_id: order },
                calls: ["shipping GET /shipments/:id"],
                fails: { type: "CarrierTimeoutError", message: "The carrier did not answer in 5 s" },
                ms: 5000,
              }
            : {
                tool: "track_shipment",
                args: { order_id: order },
                calls: ["shipping GET /shipments/:id"],
                result: { carrier: "NorthPost", status: "in_transit", last_seen: city, eta_days: days },
              },
        ],
        reply: lost
          ? `Your ${product.name} shipped on December 21, but the carrier isn't answering right now, so I can't tell you where it is. Shall I open a ticket so someone checks it today?`
          : `Your ${product.name} is on its way. It was last scanned in ${city} and should arrive in ${days} day${days > 1 ? "s" : ""}.\n\nI can text you when it's out for delivery, if you like.`,
      },
    ];
    if (lost) {
      turns.push({
        user: "Yes please, I need it by Friday.",
        steps: [
          {
            tool: "create_ticket",
            args: { order_id: order, priority: "high", summary: "No tracking from the carrier; the customer needs it by Friday" },
            result: { ticket: `TCK-${random.int(2000, 9000)}`, answer_within_hours: 4 },
          },
        ],
        reply: "Done: someone from the delivery team will write to you within 4 hours. If it can't arrive by Friday, we'll send a replacement by express at no cost.",
      });
    } else if (random.chance(0.55)) {
      turns.push({
        user: random.pick(["Great, thanks!", "Can I change the address?", "ok and do you ship on weekends?"]),
        reply:
          "Happy to help. We deliver Monday to Saturday, and an address can only be changed before the order ships, so this one goes to the address on the order. Enjoy the trip!",
      });
    }
    return turns;
  },
};

const refund: Script = {
  agent: SUPPORT,
  weight: 7,
  turns(random) {
    const order = orderId(random);
    const product = random.pick(PRODUCTS);
    const reason = random.pick(["the zipper broke on the first day", "it arrived with a tear", "it's two sizes too small", "it's not the color I ordered"]);
    const denied = random.chance(0.2);
    const broken = !denied && random.chance(0.18);
    const decision: Step[] = [
      { tool: "get_refund_policy", args: { category: "outdoor" }, result: { window_days: 60, conditions: ["unused, or defective on arrival"], restocking_fee: 0 }, ms: 40 },
      ...(denied
        ? []
        : [
            broken
              ? ({
                  tool: "issue_refund",
                  args: { order_id: order, amount: product.price },
                  calls: ["billing POST /refunds"],
                  fails: { type: "RefundError", message: "charge_already_refunded: the charge was refunded before" },
                } satisfies Step)
              : ({
                  tool: "issue_refund",
                  args: { order_id: order, amount: product.price },
                  calls: ["billing POST /refunds"],
                  result: { refund: `re_${random.hex(14)}`, amount: product.price, arrives_in_days: 5 },
                } satisfies Step),
          ]),
    ];
    return [
      {
        user: random.pick([
          `I want to return my ${product.name}, ${reason}.`,
          `Hello! I got the ${product.name} and ${reason}. Can I get my money back?`,
          `Refund please. ${product.name}, ${reason}`,
        ]),
        reply: "I'm sorry about that. What's your order number? It starts with ord_ and it's in your confirmation email.",
      },
      {
        user: `It's ${order}`,
        steps: [
          lookup(order, { status: "delivered", delivered_at: denied ? "2026-08-02" : "2026-12-17", items: [{ sku: product.sku, name: product.name }], total: product.price }),
          {
            transfer: REFUNDS,
            think: "The order is delivered and they say it is faulty. Refunds are the specialist's to decide.",
            request: `Order ${order}, ${product.name}, $${product.price}. Delivered ${denied ? "August 2" : "December 17"}. The customer says ${reason}. Decide on a full refund.`,
            steps: decision,
            reply: denied
              ? "Refused: 144 days since the delivery, and the policy allows 60. Offer store credit or a repair."
              : broken
                ? "I could not issue it: the charge shows as refunded before. A person has to look at it."
                : `Approved: $${product.price} back to the card, in about 5 days.`,
          },
        ],
        reply: denied
          ? `Your ${product.name} arrived in August and our returns are open for 60 days, so I can't refund it. I can offer a free repair, or $${Math.round(product.price / 3)} in store credit. Which would you prefer?`
          : broken
            ? "Our system says this order was already refunded, which doesn't match what you're telling me. I've asked a colleague to check it, and they'll write to you today."
            : `Done! $${product.price} is on its way back to your card and should show up in about 5 days. You don't need to send the ${product.name} back.`,
      },
      ...(random.chance(0.4)
        ? [
            {
              user: denied ? "That's disappointing. Store credit then" : "Thank you so much",
              reply: denied ? "I understand. The credit is in your account now and doesn't expire." : "You're welcome! Is there anything else?",
            },
          ]
        : []),
    ];
  },
};

const helpArticle: Script = {
  agent: SUPPORT,
  weight: 5,
  turns(random) {
    const [question, article, reply] = random.pick([
      [
        "Do you ship to Colombia?",
        "International shipping",
        "Yes! Orders to Colombia take 6 to 9 business days and shipping is $24, or free above $200. Duties are paid at checkout, so there are no surprises at the door.",
      ],
      [
        "How do I wash a down sleeping bag without ruining it?",
        "Caring for down",
        "Use a front-loading washer on a gentle cold cycle, with down soap and nothing else. Then dry it on low heat for 2 to 3 hours with a couple of tennis balls, which break up the clumps.",
      ],
      [
        "what's the warranty on tents",
        "Warranty",
        "Tents are covered for life against defects in materials and stitching. Wear, burns and broken poles from heavy wind aren't covered, but we repair those at cost.",
      ],
      ["Can I pay in installments?", "Ways to pay", "You can split any order above $50 into 4 payments with no interest. Choose “Pay in 4” at checkout."],
    ] as const);
    return [
      {
        user: question,
        steps: [
          {
            tool: "search_help_center",
            args: { query: question },
            retrieval: true,
            result: [
              { title: article, score: 0.87, excerpt: reply.slice(0, 90) },
              { title: "Contact us", score: 0.41 },
            ],
          },
        ],
        reply,
      },
      ...(random.chance(0.35) ? [{ user: "Perfect, that's all", reply: "Glad to help. Have a good one!" }] : []),
    ];
  },
};

const enEspanol: Script = {
  agent: SUPPORT,
  weight: 4,
  turns(random) {
    const order = orderId(random);
    const product = random.pick(PRODUCTS);
    return [
      {
        user: `Hola, me equivoqué de dirección en el pedido ${order}. ¿Todavía la puedo cambiar?`,
        steps: [
          lookup(
            order,
            { status: "processing", items: [{ sku: product.sku, name: product.name }], ship_to: "Calle 93 #11-27, Bogotá" },
            "El pedido hay que mirarlo primero: si ya salió, no se puede cambiar.",
          ),
        ],
        reply: `¡Hola! Sí, tu pedido todavía no ha salido. ¿Cuál es la dirección correcta?`,
      },
      {
        user: "Carrera 7 #72-41, apartamento 502, Bogotá",
        steps: [{ tool: "update_address", args: { order_id: order, address: "Carrera 7 #72-41, apto 502, Bogotá" }, result: { ok: true }, ms: 90 }],
        reply: `Listo, tu ${product.name} llegará a la Carrera 7 #72-41, apartamento 502. La entrega sigue prevista para la próxima semana.`,
      },
      { user: "Mil gracias, muy rápido", reply: "¡Con mucho gusto! Que lo disfrutes." },
    ];
  },
};

const chooseGear: Script = {
  agent: SHOPPING,
  weight: 9,
  turns(random) {
    const [first, second] = random.chance(0.5) ? [PRODUCTS[0], PRODUCTS[3]] : [PRODUCTS[2], PRODUCTS[1]];
    if (!first || !second) return [];
    const place = random.pick(["Patagonia", "the Dolomites", "Yosemite", "Sierra Nevada del Cocuy", "the Scottish Highlands"]);
    const month = random.pick(["January", "March", "May", "September"]);
    return [
      {
        user: random.pick([
          `I'm going to ${place} in ${month} for a week. What do I need?`,
          `First time hiking in ${place} (${month}). Help me pick gear, budget around $500`,
          `What would you take to ${place} in ${month}?`,
        ]),
        steps: [
          {
            tool: "get_weather",
            args: { place, month },
            result: { high_c: random.int(9, 21), low_c: random.int(-6, 4), rain_days: random.int(5, 16) },
            ms: 320,
            think: "The weather decides the insulation and the shell, so check it before searching.",
          },
          {
            tool: "search_catalog",
            args: { query: `gear for ${place} in ${month}, cold nights and rain`, limit: 5 },
            retrieval: true,
            result: [first, second].map((product) => ({ ...product, rating: 4.7 })),
          },
          { tool: "check_stock", args: { sku: first.sku }, calls: ["inventory GET /stock/:sku"], result: { sku: first.sku, available: random.int(3, 60) } },
        ],
        reply: `For ${place} in ${month} I'd start with two things:\n\n1. **${first.name}**, $${first.price}. It handles wind and rain, and it's in stock.\n2. **${second.name}**, $${second.price}. Nights get cold, and this one leaves you some margin.\n\nTogether they're $${first.price + second.price}. Will you be camping or sleeping in huts?`,
      },
      ...(random.chance(0.7)
        ? [
            {
              user: random.pick(["Camping. Add both to my cart", "Huts mostly, just the first one", "camping! is there anything lighter?"]),
              steps: [{ tool: "add_to_cart", args: { sku: first.sku, quantity: 1 }, calls: ["cart POST /items"], result: { items: 1, subtotal: first.price } } satisfies Step],
              reply: `The ${first.name} is in your cart. Shipping is free on this order. Anything else for the trip?`,
            },
          ]
        : []),
      ...(random.chance(0.25)
        ? [
            {
              user: "How heavy is it?",
              reply: `The ${first.name} is one of the lightest in its class. The exact weight is on its page, under Details, and it changes with the`,
              finish: "length",
            },
          ]
        : []),
    ];
  },
};

const QUESTIONS = [
  {
    ask: "How did revenue do last week compared with the week before?",
    table: "orders",
    sql: "SELECT date_trunc('week', created_at) AS week, sum(total) AS revenue, count(*) AS orders FROM orders WHERE created_at >= now() - interval '14 days' GROUP BY 1 ORDER BY 1",
    rows: [
      { week: "2026-12-07", revenue: 148210.4, orders: 1764 },
      { week: "2026-12-14", revenue: 171930.1, orders: 2018 },
    ],
    reply:
      "Revenue was **$171,930** in the week of December 14, up **16%** from $148,210. Orders grew 14%, so most of it is more orders and not bigger ones. These are the last two full weeks.",
  },
  {
    ask: "Which products get returned the most?",
    table: "refunds",
    sql: "SELECT p.name, count(*) AS refunds, round(100.0 * count(*) / sum(count(*)) OVER (), 1) AS share FROM refunds r JOIN order_items i USING (order_id) JOIN products p USING (product_id) WHERE r.created_at >= now() - interval '90 days' GROUP BY 1 ORDER BY 2 DESC LIMIT 5",
    rows: [
      { name: "Talus trail shoes", refunds: 212, share: 31.4 },
      { name: "Cloudbreak rain jacket", refunds: 97, share: 14.4 },
    ],
    reply:
      "**Talus trail shoes** lead with 212 refunds in the last 90 days, 31% of the total. The reviews say they run small, so a size note on the page could bring that down. The Cloudbreak jacket is second with 97.",
  },
  {
    ask: "What share of checkouts fail because of the card?",
    table: "charges",
    sql: "SELECT status, decline_code, count(*) FROM charges WHERE created_at >= now() - interval '7 days' GROUP BY 1, 2 ORDER BY 3 DESC",
    rows: [
      { status: "succeeded", decline_code: null, count: 1931 },
      { status: "failed", decline_code: "insufficient_funds", count: 88 },
    ],
    reply: "**4.4%** of charges were declined in the last 7 days: 88 of 2,019, nearly all for insufficient funds. That's within the usual range of 4 to 5%.",
  },
] as const;

const askTheData: Script = {
  agent: ANALYST,
  weight: 6,
  turns(random) {
    const question = random.pick(QUESTIONS);
    const wrong: Step = {
      tool: "run_sql",
      args: { query: question.sql.replace("created_at", "created") },
      fails: { type: "ProgrammingError", message: 'column "created" does not exist' },
      ms: 60,
    };
    const never = random.chance(0.08);
    return [
      {
        user: question.ask,
        steps: [
          { tool: "describe_table", args: { table: question.table }, result: { columns: ["id uuid", "created_at timestamptz", "total numeric", "status text"] }, ms: 45 },
          ...(random.chance(0.35) || never ? [wrong] : []),
          ...(never
            ? [{ ...wrong, fails: { type: "QueryCanceled", message: "canceling statement due to statement timeout" }, ms: 15000 }]
            : [{ tool: "run_sql", args: { query: question.sql }, result: question.rows, ms: 850, think: "The column is created_at. Group by period and compare." } satisfies Step]),
        ],
        think: never ? undefined : "Say the change in percent and what is behind it, and which period this covers.",
        reply: never ? "I couldn't get the numbers: the query was stopped after 15 seconds. The warehouse looks busy. Shall I try again on a shorter period?" : question.reply,
      },
      ...(random.chance(0.4) && !never
        ? [
            {
              user: "Can you chart it?",
              steps: [{ tool: "make_chart", args: { type: "bar", title: question.ask }, result: { url: "https://insights.shop.example/charts/8f21" }, ms: 540 } satisfies Step],
              reply: "Here it is: https://insights.shop.example/charts/8f21. It refreshes every morning.",
            },
          ]
        : []),
    ];
  },
};

const reviewPullRequest: Script = {
  agent: REVIEWER,
  weight: 3,
  personal: false,
  turns(random) {
    const number = random.int(1200, 1990);
    const file = random.pick(["src/billing/tax.ts", "src/routes/charges.ts", "src/cache/product.ts"]);
    const clean = random.chance(0.4);
    return [
      {
        user: `Review pull request #${number}: "${random.pick(["Cache products for 5 minutes", "Support Quebec sales tax", "Retry carrier calls once"])}"`,
        steps: [
          {
            tool: "read_diff",
            args: { pull_request: number },
            result: `diff --git a/${file} b/${file}\n@@ -44,7 +44,9 @@\n-  const region = regions[address.state];\n+  const region = regions[address.province ?? address.state];\n+  const rate = region.taxRate;`,
            ms: 280,
          },
          {
            tool: "read_file",
            args: { path: file },
            result: `export function computeTax(address: Address, total: number) {\n  const region = regions[address.province ?? address.state];\n  const rate = region.taxRate;\n  return Math.round(total * rate);\n}`,
            ms: 35,
            think: "regions may not have every province. If the lookup misses, region is undefined and reading taxRate throws.",
          },
          { tool: "run_tests", args: { package: "billing" }, result: clean ? "214 passed" : "213 passed, 1 failed: computeTax > an address in Quebec", ms: 21000 },
          ...(clean
            ? []
            : [
                {
                  tool: "post_comment",
                  args: {
                    path: file,
                    line: 46,
                    body: "`regions` has no entry for CA-QC, so `region` is undefined here and this throws at checkout. Return a 0 rate or refuse the address before charging.",
                  },
                  result: { ok: true },
                  ms: 310,
                } satisfies Step,
              ]),
        ],
        reply: clean
          ? "No problems found. The tests pass and the change does what it says."
          : `Changes requested. \`${file}\` line 46 throws for any address in a region that isn't in the table, and a test already shows it. I left a comment with two ways to fix it.`,
      },
    ];
  },
};

export const scripts: readonly Script[] = [whereIsMyOrder, refund, helpArticle, enEspanol, chooseGear, askTheData, reviewPullRequest];

/** The reviewer, trying to fix a test that fails for a reason it never looks at. */
export const goingInCircles: Script = {
  agent: REVIEWER,
  weight: 0,
  personal: false,
  turns(random) {
    const steps: Step[] = [];
    for (let attempt = 1; attempt <= 29; attempt++) {
      steps.push(
        {
          tool: "edit_file",
          args: { path: "src/clock.test.ts", change: `set the timeout to ${attempt * 100} ms` },
          result: { ok: true },
          ms: 30,
          say: attempt === 1 ? "The test looks flaky. I'll give it more time." : `Still failing. Trying ${attempt * 100} ms.`,
        },
        { tool: "run_tests", args: { package: "clock" }, result: `17 passed, 1 failed: midnight in UTC (${random.int(80, 140)} ms)`, ms: 4200 },
      );
    }
    return [
      {
        user: "The build of main fails. Find out why and fix it.",
        steps,
        reply: "I raised the timeout to 2,900 ms and the test still fails. I don't think time is the cause. Someone should look at the time zone of the build machine.",
      },
    ];
  },
};
