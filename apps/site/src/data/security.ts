// The /security page. Every claim describes shipped code, checked against loglane main on Dec 9 2026:
//   accounts               apps/api/src/routes/auth.ts: GitHub and Google OAuth when configured, email and password always;
//                          open signup; email verified with a 6-digit code (15 minutes); PBKDF2 password hashes;
//                          resetting a password signs that user's sessions out (docs: self-host/authentication)
//   sessions               apps/api/src/auth.ts: users and sessions in D1, cookie holds a random token and D1 its SHA-256;
//                          30-day HttpOnly cookie renewed when used; sign-in, sign-up and codes rate limited
//   credentials            lli_ ingest tokens send only; llk_ API keys can't send or manage keys; SHA-256 hashes, shown once;
//                          revocation within a minute; last-used recorded; 10,000 requests a minute per token by default
//                          (docs: concepts/tokens-and-keys)
//   scrubbing              Scrub secrets on for every new dataset: secret-named keys, JWTs, bearer and basic credentials,
//                          provider API keys, Luhn-valid card numbers (docs: send-data/ingest-rules)
//   retention              daily job at 04:17 UTC, 30 days by default, whole Parquet files dropped, runs listed in
//                          Settings → General; Analytics Engine keeps three months and queries never start before the cutoff
//                          (docs: concepts/storage)
//   MCP                    an agent can change what its API key's scopes allow; keys made on the MCP page are
//                          read-only unless the person picks otherwise (docs: agents/mcp)
// Not claimed on purpose: SSO/SAML, audit logs, role-based access, pentests, anything about Loglane Cloud beyond the trust center.
export interface Cell {
  title: string;
  body: string;
}

export interface CredentialRow {
  name: string;
  prefix?: string;
  can: string;
  cannot: string;
  stored: string;
}

export const SECURITY_PAGE = {
  hero: {
    heading: "Security at Loglane",
    body: "What Loglane stores, who can read it, and where it lives. Loglane is open source, so you can check all of it in the code.",
  },

  where: {
    heading: "Where your data lives",
    body: "Same code, two homes. The only difference is whose Cloudflare account it runs in.",
    rows: [
      {
        title: "Self-hosted",
        body: "Everything runs in your Cloudflare account: events in an R2 bucket you own and in Analytics Engine, accounts and keys in D1, each workspace's dashboards, alerts and settings in its own Durable Object. None of it is sent to Polylane or anyone else.",
      },
      {
        title: "Loglane Cloud",
        body: "The same Workers run in Polylane's Cloudflare account, under the audited controls on the trust center.",
      },
    ] satisfies Cell[],
  },

  signIn: {
    heading: "Signing in",
    body: "Everyone signs in with their own account. Anyone who can reach your Loglane URL can create one.",
    cells: [
      {
        title: "GitHub, Google or email",
        body: "Sign in with GitHub or Google once you add an OAuth app, or with an email and password. Passwords are stored as PBKDF2 hashes.",
      },
      {
        title: "Verified by email",
        body: "A new email account gets a 6-digit code that expires in 15 minutes, and can't sign in until it's used. Forgotten passwords are reset the same way.",
      },
      {
        title: "Sessions in your D1",
        body: "Users and sessions live in your own D1 database, which keeps only a hash of each session token. Sign-in attempts are rate limited.",
      },
    ] satisfies Cell[],
  },

  credentials: {
    heading: "What each credential can do",
    body: "Sending data and reading it take different credentials, so a leaked ingest token can't read a thing.",
    labels: { name: "Credential", can: "Can", cannot: "Can't", stored: "Stored as" },
    rows: [
      {
        name: "Ingest token",
        prefix: "lli_",
        can: "Send events.",
        cannot: "Read anything.",
        stored: "A SHA-256 hash. The secret is shown once. Rate limited to 10,000 requests a minute by default.",
      },
      {
        name: "API key",
        prefix: "llk_",
        can: "Read and change what the app can, over the API, the CLI and MCP.",
        cannot: "Send events, or create and delete API keys.",
        stored: "A SHA-256 hash, shown once. Each key records when it was last used.",
      },
      {
        name: "Signed-in session",
        can: "Everything, including managing API keys.",
        cannot: "Outlive a password reset.",
        stored: "A SHA-256 hash in D1. The cookie lasts 30 days and is renewed when used.",
      },
    ] satisfies CredentialRow[],
    note: "A revoked token or key stops working within a minute.",
  },

  stored: {
    heading: "What Loglane keeps",
    body: "Sensitive data is scrubbed before it's stored, and old data is deleted on a schedule you set.",
    cells: [
      {
        title: "Secrets scrubbed first",
        body: "On for every new dataset: values of keys like password, token, authorization and cookie, and anything that looks like a JWT, an API key or a card number, are masked before storage.",
      },
      { title: "Your own rules", body: "Drop, sample, mask, remove or extract attributes per dataset, before anything is written." },
      { title: "Thirty days, then deleted", body: "A daily job deletes everything older than the retention period, 30 days unless you change it. Each run is listed in Settings." },
      { title: "Charts respect retention", body: "Analytics Engine keeps its sample for three months, so queries never reach back past your retention cutoff." },
      { title: "An open format", body: "Events are Apache Iceberg tables in R2. Self-hosted, you can read them with any Iceberg engine." },
      { title: "Encrypted", body: "TLS to every Worker, and R2 encrypts every object it stores." },
    ] satisfies Cell[],
  },

  agents: {
    heading: "Agents",
    body: "Agents get the same limits as everyone else, and can't change anything unless you let them.",
    cells: [
      {
        title: "You choose what it can change",
        body: "An agent can do what its API key's scopes allow. With a read-only key it changes nothing; to let it create dashboards, alerts or markers, give the key those scopes.",
      },
      { title: "Their own key", body: "Each agent uses its own API key, and markers it creates are recorded under that key's name." },
      { title: "Revoke in a minute", body: "Delete the key and the agent is locked out within a minute." },
    ] satisfies Cell[],
  },

  faqHeading: "Frequently asked questions",
  faqs: [
    {
      q: "Does self-hosted Loglane send anything to Polylane?",
      a: "Only an anonymous install count. When you install or deploy, the installer sends a random id, the command, whether it started, finished or stopped (and at which step), and Loglane's version. Set LOGLANE_TELEMETRY=0 to turn it off. Your events, rules and keys stay in your Cloudflare account.",
    },
    {
      q: "Is Loglane SOC 2 compliant?",
      a: "Polylane, which runs Loglane Cloud, has SOC 2 Type II and ISO 27001:2022 reports. They're on the trust center. Self-hosted Loglane runs in your account, under your own controls.",
    },
    {
      q: "Can someone read my events with an ingest token?",
      a: "No. Ingest tokens can only send events. Reading needs a signed-in session or an API key.",
    },
    {
      q: "Who can create an account?",
      a: "Anyone who can reach your Loglane URL can sign up, with GitHub, Google or a verified email address. Each account gets its own workspace and sees only the workspaces it's a member of: one it's invited to, or its company's when that workspace turns on auto-join.",
    },
    {
      q: "How do I delete my data?",
      a: "Self-hosted, lower the retention period and the next daily run deletes everything older, or delete the R2 bucket. Revoking a token or key takes effect within a minute.",
    },
  ],

  disclosure: {
    heading: "Found a vulnerability?",
    body: "Report it privately on GitHub, or by email. We respond within two business days.",
  },
};
