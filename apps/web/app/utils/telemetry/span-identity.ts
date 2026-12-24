import { frameworkLogo, instrumentationLogo, modelLogo, toolLogo } from "../ai-logos";
import type { LogoName } from "@loglane/logos/names";
import { DatabaseZapIcon, GaugeIcon, MailIcon, MonitorIcon } from "~/utils/icons";
import type { TelemetryEvent } from "./results";

export type SpanLogo = LogoName;

// A span's mark: a logo from @loglane/logos, or a Lucide icon for a feature that has no logo of its own.
export type SpanMark = SpanLogo | `i-lucide-${string}`;

// How a span reads in the waterfall and the diagram: the logo of what it called, a short verb or
// method, the thing it acted on, and an optional detail line.
export interface SpanIdentity {
  logo: SpanMark;
  prefix: string;
  name: string;
  detail: string;
}

type Source = TelemetryEvent["source"];

const HTTP_METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(.+)$/;

const AWS_SERVICES: Record<string, { logo: SpanLogo; label: string }> = {
  s3: { logo: "AwsS3", label: "S3" },
  dynamodb: { logo: "AwsDynamodb", label: "DynamoDB" },
  sns: { logo: "AwsSns", label: "SNS" },
  sqs: { logo: "AwsSqs", label: "SQS" },
  lambda: { logo: "AwsLambda", label: "Lambda" },
  kinesis: { logo: "AwsKinesis", label: "Kinesis" },
  firehose: { logo: "AwsFirehose", label: "Firehose" },
  eventbridge: { logo: "AwsEventbridge", label: "EventBridge" },
  sfn: { logo: "AwsStepfunctions", label: "Step Functions" },
  stepfunctions: { logo: "AwsStepfunctions", label: "Step Functions" },
  secretsmanager: { logo: "AwsSecretsManager", label: "Secrets Manager" },
  kms: { logo: "AwsKms", label: "KMS" },
  cognitoidentityprovider: { logo: "AwsCognito", label: "Cognito" },
  sts: { logo: "AwsIam", label: "STS" },
  iam: { logo: "AwsIam", label: "IAM" },
  cloudwatch: { logo: "AwsCloudwatch", label: "CloudWatch" },
  cloudwatchlogs: { logo: "AwsCloudwatch", label: "CloudWatch Logs" },
  rds: { logo: "AwsAurora", label: "RDS" },
  rdsdata: { logo: "AwsAurora", label: "RDS Data" },
  athena: { logo: "AwsAthena", label: "Athena" },
  ses: { logo: "AwsSes", label: "SES" },
  sesv2: { logo: "AwsSes", label: "SES" },
  ec2: { logo: "AwsEc2", label: "EC2" },
  ecs: { logo: "AwsEcs", label: "ECS" },
  apigateway: { logo: "AwsApigateway", label: "API Gateway" },
  bedrock: { logo: "AwsBedrock", label: "Bedrock" },
  bedrockruntime: { logo: "AwsBedrock", label: "Bedrock" },
  bedrockagentruntime: { logo: "AwsBedrock", label: "Bedrock Agents" },
  elasticache: { logo: "AwsElasticache", label: "ElastiCache" },
  opensearch: { logo: "AwsOpenSearch", label: "OpenSearch" },
  kafka: { logo: "AwsMsk", label: "MSK" },
  mq: { logo: "AwsMq", label: "Amazon MQ" },
  ssm: { logo: "AwsSystemsManager", label: "Systems Manager" },
  appconfig: { logo: "AwsSystemsManager", label: "AppConfig" },
  appconfigdata: { logo: "AwsSystemsManager", label: "AppConfig" },
  scheduler: { logo: "AwsEventbridge", label: "EventBridge Scheduler" },
  dynamodbstreams: { logo: "AwsDynamodb", label: "DynamoDB Streams" },
  cloudfront: { logo: "AwsCloudfront", label: "CloudFront" },
  route53: { logo: "AwsRoute53", label: "Route 53" },
  elasticloadbalancing: { logo: "AwsElb", label: "Elastic Load Balancing" },
  elasticloadbalancingv2: { logo: "AwsElb", label: "Elastic Load Balancing" },
  acm: { logo: "AwsCertificateManager", label: "Certificate Manager" },
  wafv2: { logo: "AwsWaf", label: "WAF" },
  batch: { logo: "AwsBatch", label: "Batch" },
  glue: { logo: "AwsGlue", label: "Glue" },
  cloudformation: { logo: "AwsCloudformation", label: "CloudFormation" },
  codebuild: { logo: "AwsCodebuild", label: "CodeBuild" },
  codepipeline: { logo: "AwsCodebuild", label: "CodePipeline" },
  xray: { logo: "AwsXray", label: "X-Ray" },
  timestreamwrite: { logo: "AwsTimestream", label: "Timestream" },
  timestreamquery: { logo: "AwsTimestream", label: "Timestream" },
  ecr: { logo: "AwsEcr", label: "ECR" },
  iot: { logo: "AwsIotCore", label: "IoT Core" },
  iotdataplane: { logo: "AwsIotCore", label: "IoT Core" },
  location: { logo: "AwsLocationService", label: "Location Service" },
  sagemaker: { logo: "AwsSagemaker", label: "SageMaker" },
  sagemakerruntime: { logo: "AwsSagemaker", label: "SageMaker" },
  textract: { logo: "AwsTextract", label: "Textract" },
  rekognition: { logo: "AwsRekognition", label: "Rekognition" },
  comprehend: { logo: "AwsComprehend", label: "Comprehend" },
  translate: { logo: "AwsTranslate", label: "Translate" },
  polly: { logo: "AwsPolly", label: "Polly" },
  transcribe: { logo: "AwsTranscribe", label: "Transcribe" },
};

// Cloudflare's automatic tracing names a binding's spans by a prefix: r2_get, queue_send, images_output.
const CLOUDFLARE_SPANS: Array<{ prefix: string; logo: SpanMark; label: string }> = [
  { prefix: "r2_", logo: "CloudflareR2", label: "R2" },
  { prefix: "kv_", logo: "CloudflareKv", label: "Workers KV" },
  { prefix: "d1_", logo: "CloudflareD1", label: "D1" },
  { prefix: "durable_object", logo: "CloudflareDurableObjects", label: "Durable Objects" },
  { prefix: "queue_", logo: "CloudflareQueues", label: "Queues" },
  { prefix: "images_", logo: "CloudflareImages", label: "Images" },
  { prefix: "cache_", logo: DatabaseZapIcon, label: "Cache API" },
  { prefix: "browser_rendering", logo: MonitorIcon, label: "Browser Rendering" },
  { prefix: "ratelimit_", logo: GaugeIcon, label: "Rate Limiting" },
  { prefix: "send_email", logo: MailIcon, label: "Email" },
  { prefix: "reply_email", logo: MailIcon, label: "Email" },
  { prefix: "forward_email", logo: MailIcon, label: "Email" },
];

// The domain or any of its subdomains, and not another domain that ends the same: pineapple.com is not apple.com.
const isOn = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

const HOSTS: Array<{ match: (host: string) => boolean; logo: SpanLogo; label: string }> = [
  { match: (host) => host === "api.stripe.com", logo: "Stripe", label: "Stripe" },
  { match: (host) => host === "api.openai.com", logo: "Openai", label: "OpenAI" },
  { match: (host) => host.endsWith(".openai.azure.com"), logo: "AzureOpenai", label: "Azure OpenAI" },
  { match: (host) => host === "gateway.ai.cloudflare.com", logo: "CloudflareAiGateway", label: "AI Gateway" },
  { match: (host) => host === "api.anthropic.com", logo: "Anthropic", label: "Anthropic" },
  { match: (host) => host === "generativelanguage.googleapis.com", logo: "GoogleGemini", label: "Gemini" },
  // A region is a prefix of the name, as in us-central1-aiplatform.googleapis.com.
  { match: (host) => /(^|[.-])aiplatform\.googleapis\.com$/.test(host), logo: "GcpVertexai", label: "Vertex AI" },
  { match: (host) => host.startsWith("bedrock") && host.endsWith(".amazonaws.com"), logo: "AwsBedrock", label: "Bedrock" },
  { match: (host) => host === "api.mistral.ai", logo: "Mistral", label: "Mistral" },
  { match: (host) => host === "api.cohere.com" || host === "api.cohere.ai", logo: "Cohere", label: "Cohere" },
  { match: (host) => host === "api.deepseek.com", logo: "Deepseek", label: "DeepSeek" },
  { match: (host) => host === "api.perplexity.ai", logo: "Perplexity", label: "Perplexity" },
  { match: (host) => host === "api.x.ai", logo: "Xai", label: "xAI" },
  { match: (host) => host === "openrouter.ai", logo: "Openrouter", label: "OpenRouter" },
  { match: (host) => host === "api.together.xyz" || host === "api.together.ai", logo: "TogetherAi", label: "Together AI" },
  { match: (host) => isOn(host, "huggingface.co") || host.endsWith(".hf.space"), logo: "HuggingFace", label: "Hugging Face" },
  { match: (host) => host === "fcm.googleapis.com", logo: "Firebase", label: "Firebase Cloud Messaging" },
  { match: (host) => host === "storage.googleapis.com", logo: "GcpCloudStorage", label: "Cloud Storage" },
  { match: (host) => host === "bigquery.googleapis.com", logo: "GcpBigquery", label: "BigQuery" },
  { match: (host) => host === "firestore.googleapis.com", logo: "GcpFirestore", label: "Firestore" },
  { match: (host) => host === "cloudtasks.googleapis.com", logo: "GcpCloudTasks", label: "Cloud Tasks" },
  { match: (host) => host === "pubsub.googleapis.com", logo: "GcpPubsub", label: "Pub/Sub" },
  { match: (host) => host === "secretmanager.googleapis.com", logo: "GoogleCloud", label: "Secret Manager" },
  { match: (host) => isOn(host, "googleapis.com"), logo: "Google", label: "Google" },
  { match: (host) => isOn(host, "apple.com"), logo: "Apple", label: "Apple" },
  { match: (host) => isOn(host, "pinecone.io"), logo: "Pinecone", label: "Pinecone" },
  { match: (host) => isOn(host, "psdb.cloud"), logo: "Planetscale", label: "PlanetScale" },
  { match: (host) => host === "api.github.com", logo: "Github", label: "GitHub" },
  { match: (host) => isOn(host, "slack.com"), logo: "Slack", label: "Slack" },
  { match: (host) => isOn(host, "supabase.co"), logo: "Supabase", label: "Supabase" },
  { match: (host) => isOn(host, "neon.tech"), logo: "Neon", label: "Neon" },
  { match: (host) => isOn(host, "turso.io"), logo: "Turso", label: "Turso" },
  { match: (host) => host === "qstash.upstash.io", logo: "UpstashQstash", label: "QStash" },
  { match: (host) => isOn(host, "upstash.io"), logo: "Upstash", label: "Upstash" },
  { match: (host) => isOn(host, "twilio.com"), logo: "Twilio", label: "Twilio" },
  { match: (host) => isOn(host, "sendgrid.com"), logo: "Sendgrid", label: "SendGrid" },
  { match: (host) => host === "api.resend.com", logo: "Resend", label: "Resend" },
  { match: (host) => isOn(host, "mailgun.net"), logo: "Mailgun", label: "Mailgun" },
  { match: (host) => host.endsWith(".auth0.com"), logo: "Auth0", label: "Auth0" },
  { match: (host) => host === "api.clerk.com" || host.endsWith(".clerk.accounts.dev"), logo: "Clerk", label: "Clerk" },
  { match: (host) => isOn(host, "sentry.io"), logo: "Sentry", label: "Sentry" },
  { match: (host) => /(^|\.)datadoghq\.(com|eu)$/.test(host), logo: "Datadog", label: "Datadog" },
  { match: (host) => isOn(host, "posthog.com"), logo: "Posthog", label: "PostHog" },
  { match: (host) => host === "api.segment.io", logo: "Segment", label: "Segment" },
  { match: (host) => isOn(host, "launchdarkly.com"), logo: "Launchdarkly", label: "LaunchDarkly" },
  { match: (host) => host === "discord.com" || host === "discordapp.com", logo: "Discord", label: "Discord" },
  { match: (host) => host.endsWith(".myshopify.com"), logo: "Shopify", label: "Shopify" },
  { match: (host) => isOn(host, "paypal.com"), logo: "Paypal", label: "PayPal" },
  { match: (host) => host.endsWith(".snowflakecomputing.com"), logo: "Snowflake", label: "Snowflake" },
  { match: (host) => host.endsWith(".tmprl.cloud"), logo: "Temporal", label: "Temporal" },
  { match: (host) => isOn(host, "qdrant.io"), logo: "Qdrant", label: "Qdrant" },
  { match: (host) => isOn(host, "weaviate.cloud") || isOn(host, "weaviate.network"), logo: "Weaviate", label: "Weaviate" },
  { match: (host) => host === "api.trychroma.com", logo: "Chroma", label: "Chroma" },
  { match: (host) => isOn(host, "zillizcloud.com"), logo: "Milvus", label: "Zilliz" },
  { match: (host) => isOn(host, "meilisearch.io"), logo: "Meilisearch", label: "Meilisearch" },
  { match: (host) => isOn(host, "typesense.net"), logo: "Typesense", label: "Typesense" },
  { match: (host) => host.endsWith(".es.io") || isOn(host, "elastic-cloud.com"), logo: "Elasticsearch", label: "Elastic Cloud" },
  { match: (host) => isOn(host, "influxdata.com"), logo: "Influxdb", label: "InfluxDB" },
  { match: (host) => isOn(host, "cloud.couchbase.com"), logo: "Couchbase", label: "Couchbase" },
  { match: (host) => isOn(host, "algolia.net") || isOn(host, "algolianet.com"), logo: "Algolia", label: "Algolia" },
  { match: (host) => host === "api.hubapi.com", logo: "Hubspot", label: "HubSpot" },
  { match: (host) => isOn(host, "mixpanel.com"), logo: "Mixpanel", label: "Mixpanel" },
  { match: (host) => isOn(host, "amplitude.com"), logo: "Amplitude", label: "Amplitude" },
  { match: (host) => isOn(host, "sanity.io"), logo: "Sanity", label: "Sanity" },
  { match: (host) => isOn(host, "contentful.com"), logo: "Contentful", label: "Contentful" },
  { match: (host) => host === "api.telegram.org", logo: "Telegram", label: "Telegram" },
  { match: (host) => host === "graph.facebook.com", logo: "Meta", label: "Meta Graph API" },
  { match: (host) => isOn(host, "zendesk.com"), logo: "Zendesk", label: "Zendesk" },
  { match: (host) => isOn(host, "okta.com"), logo: "Okta", label: "Okta" },
  { match: (host) => host === "api.workos.com", logo: "Workos", label: "WorkOS" },
  { match: (host) => isOn(host, "intercom.io"), logo: "Intercom", label: "Intercom" },
  { match: (host) => host === "api.notion.com", logo: "Notion", label: "Notion" },
  { match: (host) => host === "api.linear.app", logo: "Linear", label: "Linear" },
  { match: (host) => isOn(host, "mapbox.com"), logo: "Mapbox", label: "Mapbox" },
  { match: (host) => isOn(host, "cloudinary.com"), logo: "Cloudinary", label: "Cloudinary" },
  { match: (host) => isOn(host, "salesforce.com") || isOn(host, "force.com"), logo: "Salesforce", label: "Salesforce" },
  { match: (host) => isOn(host, "replicate.com"), logo: "Replicate", label: "Replicate" },
  { match: (host) => isOn(host, "convex.cloud"), logo: "Convex", label: "Convex" },
  { match: (host) => isOn(host, "inngest.com"), logo: "Inngest", label: "Inngest" },
  { match: (host) => isOn(host, "trigger.dev"), logo: "Triggerdev", label: "Trigger.dev" },
  { match: (host) => host === "api.vercel.com", logo: "Vercel", label: "Vercel" },
  { match: (host) => host === "api.cloudflare.com", logo: "Cloudflare", label: "Cloudflare" },
  { match: (host) => host.includes("appsync-api.") && host.endsWith(".amazonaws.com"), logo: "AwsAppsync", label: "AppSync" },
  { match: (host) => host === "api.heroku.com", logo: "Heroku", label: "Heroku" },
  { match: (host) => isOn(host, "blob.core.windows.net"), logo: "AzureStorageAccount", label: "Blob Storage" },
  { match: (host) => isOn(host, "vault.azure.net"), logo: "Azure", label: "Key Vault" },
  { match: (host) => host.includes(".execute-api.") && host.endsWith(".amazonaws.com"), logo: "AwsApigateway", label: "API Gateway" },
];

const FRAMEWORKS: Array<{ match: string; logo: SpanLogo }> = [
  { match: "express", logo: "Expressjs" },
  { match: "nestjs", logo: "Nestjs" },
  { match: "hono", logo: "Hono" },
  { match: "next.js", logo: "NextJs" },
  { match: "remix", logo: "Remix" },
  { match: "sveltekit", logo: "Svelte" },
  { match: "trpc", logo: "Trpc" },
  { match: "otel-cf-workers", logo: "CloudflareWorkers" },
  { match: "fastify", logo: "Fastify" },
  { match: "apollo", logo: "Apollo" },
  { match: "graphql", logo: "Graphql" },
  { match: "grpc", logo: "Grpc" },
  { match: "nuxt", logo: "Nuxt" },
  { match: "astro", logo: "Astro" },
  { match: "django", logo: "Django" },
  { match: "flask", logo: "Flask" },
  { match: "fastapi", logo: "Fastapi" },
  { match: "spring", logo: "Spring" },
  { match: "instrumentation::rails", logo: "Rails" },
  { match: "actionpack", logo: "Rails" },
  { match: "laravel", logo: "Laravel" },
  { match: "sidekiq", logo: "Sidekiq" },
  { match: "kafka", logo: "Kafka" },
  { match: "amqplib", logo: "Rabbitmq" },
  { match: "rabbitmq", logo: "Rabbitmq" },
  { match: "temporal", logo: "Temporal" },
  { match: "celery", logo: "Celery" },
  { match: "symfony", logo: "Symfony" },
  { match: "llama_index", logo: "LlamaIndex" },
  { match: "llamaindex", logo: "LlamaIndex" },
  { match: "langchain", logo: "Langchain" },
];

const LANGUAGES: Record<string, SpanLogo> = {
  nodejs: "NodeJs",
  python: "Python",
  go: "Golang",
  java: "Java",
  ruby: "Ruby",
  php: "Php",
  rust: "Rust",
  dotnet: "MicrosoftNet",
  webjs: "Javascript",
  swift: "Swift",
  cpp: "CPlusplus",
  erlang: "Erlang",
};

// A language's logo and name, by its telemetry.sdk.language value: the service map shows both on a service.
export function languageLogo(language: string | null | undefined): SpanLogo | null {
  return language ? (LANGUAGES[language.toLowerCase()] ?? null) : null;
}
const LANGUAGE_NAMES: Record<string, string> = {
  nodejs: "Node.js",
  python: "Python",
  go: "Go",
  java: "Java",
  ruby: "Ruby",
  php: "PHP",
  rust: "Rust",
  dotnet: ".NET",
  webjs: "JavaScript",
  swift: "Swift",
  cpp: "C++",
  erlang: "Erlang",
};
export function languageName(language: string | null | undefined): string | null {
  return language ? (LANGUAGE_NAMES[language.toLowerCase()] ?? language) : null;
}

function text(source: Source, ...keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value) return value;
    if (typeof value === "number") return String(value);
  }
  return "";
}

function numberOf(source: Source, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = Number(source[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function databaseLogo(system: string): SpanLogo | null {
  const value = system.toLowerCase();
  if (value.includes("cockroach")) return "Cockroachdb";
  if (value.includes("postgres")) return "Postgresql";
  if (value.includes("mariadb")) return "Mariadb";
  if (value.includes("mysql")) return "Mysql";
  if (value.includes("mssql") || value.includes("sql_server") || value.includes("sqlserver")) return "AzureSqlDatabase";
  if (value.includes("mongo")) return "Mongodb";
  if (value.includes("valkey")) return "Valkey";
  if (value.includes("redis")) return "Redis";
  if (value.includes("memcached")) return "Memcached";
  if (value.includes("sqlite")) return "Sqlite";
  if (value.includes("clickhouse")) return "Clickhouse";
  if (value.includes("dynamodb")) return "AwsDynamodb";
  if (value.includes("elasticsearch")) return "Elasticsearch";
  if (value.includes("opensearch")) return "Opensearch";
  if (value.includes("cassandra") || value.includes("scylla")) return "Cassandra";
  if (value.includes("couchbase")) return "Couchbase";
  if (value.includes("cosmosdb")) return "AzureCosmosDb";
  if (value.includes("firestore")) return "GcpFirestore";
  if (value.includes("spanner")) return "GcpCloudSpanner";
  if (value.includes("bigquery")) return "GcpBigquery";
  if (value.includes("redshift")) return "AwsRedshift";
  if (value.includes("documentdb")) return "AwsDocumentdb";
  if (value.includes("snowflake")) return "Snowflake";
  if (value.includes("duckdb")) return "Duckdb";
  if (value.includes("aerospike")) return "Aerospike";
  if (value.includes("influx")) return "Influxdb";
  if (value.includes("singlestore")) return "Singlestore";
  if (value.includes("pinecone")) return "Pinecone";
  if (value.includes("qdrant")) return "Qdrant";
  if (value.includes("weaviate")) return "Weaviate";
  if (value.includes("chroma")) return "Chroma";
  if (value.includes("milvus")) return "Milvus";
  if (value.includes("meilisearch")) return "Meilisearch";
  if (value.includes("typesense")) return "Typesense";
  if (value.includes("trino")) return "Trino";
  if (value.includes("couchdb")) return "Couchdb";
  if (value.includes("neo4j")) return "Neo4j";
  if (value.includes("libsql") || value.includes("turso")) return "Turso";
  if (value.includes("d1")) return "CloudflareD1";
  if (value === "cloudflare-kv") return "CloudflareKv";
  if (value.includes("durable-object") || value.includes("durable_object")) return "CloudflareDurableObjects";
  if (value.includes("durable")) return "CloudflareDurableObjects";
  if (value.includes("kv")) return "CloudflareKv";
  if (value.includes("r2")) return "CloudflareR2";
  return null;
}

function messagingLogo(system: string): SpanLogo | null {
  const value = system.toLowerCase();
  if (value.includes("sqs")) return "AwsSqs";
  if (value.includes("sns")) return "AwsSns";
  if (value.includes("kinesis")) return "AwsKinesis";
  if (value.includes("pubsub")) return "GcpPubsub";
  if (value.includes("eventbridge")) return "AwsEventbridge";
  if (value.includes("kafka")) return "Kafka";
  if (value.includes("rabbitmq")) return "Rabbitmq";
  if (value.includes("nats")) return "Nats";
  if (value.includes("servicebus")) return "AzureServiceBus";
  if (value.includes("eventhubs")) return "AzureEventHubs";
  if (value.includes("redis")) return "Redis";
  if (value.includes("rocketmq")) return "Rocketmq";
  if (value.includes("pulsar")) return "Pulsar";
  if (value.includes("activemq")) return "AwsMq";
  if (value.includes("sidekiq")) return "Sidekiq";
  if (value.includes("cloudflare") || value.includes("queue")) return "CloudflareQueues";
  return null;
}

// An RPC system's logo; an AWS call's is its service's, by the rpc.service the map names the node after.
function rpcLogo(system: string, service: string): SpanLogo | null {
  const value = system.toLowerCase();
  if (value === "grpc") return "Grpc";
  if (value === "aws-api") return AWS_SERVICES[service.toLowerCase().replace(/[^a-z0-9]/g, "")]?.logo ?? "Aws";
  // A model call made over RPC, such as Bedrock through the AWS SDK, carries its provider as the system.
  return genAiLogo(value);
}

// The provider of a generative AI call, by gen_ai.provider.name or the older gen_ai.system.
function genAiLogo(provider: string): SpanLogo | null {
  if (provider.includes("azure") || provider.startsWith("az.")) return "AzureOpenai";
  if (provider.includes("openai")) return "Openai";
  if (provider.includes("anthropic")) return "Anthropic";
  if (provider.includes("bedrock")) return "AwsBedrock";
  if (provider.includes("vertex")) return "GcpVertexai";
  if (provider.includes("gemini") || provider === "gcp.gen_ai") return "GoogleGemini";
  if (provider.includes("mistral")) return "Mistral";
  if (provider.includes("cohere")) return "Cohere";
  if (provider.includes("deepseek")) return "Deepseek";
  if (provider.includes("perplexity")) return "Perplexity";
  if (provider === "xai" || provider === "x_ai") return "Xai";
  if (provider.includes("ollama")) return "Ollama";
  if (provider.includes("huggingface") || provider.includes("hugging_face")) return "HuggingFace";
  if (provider.includes("openrouter")) return "Openrouter";
  if (provider.includes("together")) return "TogetherAi";
  return null;
}

// The logo for a service-map node that is not a service: a database, queue or RPC service by its system,
// an outside host by its name. Null when the package has none, and the node keeps its type icon.
export function mapNodeLogo(type: string, name: string, system: string | null): SpanLogo | null {
  if (type === "database") return system ? databaseLogo(system) : null;
  if (type === "queue") return system ? messagingLogo(system) : null;
  if (type === "rpc") return system ? rpcLogo(system, name) : null;
  if (type === "http") return HOSTS.find((host) => host.match(name.toLowerCase()))?.logo ?? null;
  return null;
}

function splitMethod(name: string): { prefix: string; name: string } {
  const match = HTTP_METHOD.exec(name);
  return match ? { prefix: match[1] ?? "", name: match[2] ?? name } : { prefix: "", name };
}

// The start of what a tool was given, without the JSON's punctuation.
const argumentsLine = (source: TelemetryEvent["source"]) =>
  text(source, "gen_ai.tool.call.arguments", "ai.toolCall.args", "input.value")
    .replace(/[{}"]/g, "")
    .replace(/([,:])(?=\S)/g, "$1 ")
    .slice(0, 200);

// Read from the OpenTelemetry semantic conventions first and the instrumentation scope second,
// so a span from any SDK gets the logo of what it called.
export function spanIdentity(event: TelemetryEvent): SpanIdentity {
  const source = event.source;
  const meta = event.$metadata;
  const spanName = meta.spanName || text(source, "name") || meta.transactionName || meta.message || "span";
  const scope = text(source, "scope.name").toLowerCase();
  const status = numberOf(source, "http.response.status_code", "http.status_code") ?? meta.statusCode;
  const method = text(source, "http.request.method", "http.method");

  const rpcSystem = text(source, "rpc.system.name", "rpc.system");
  const awsService = text(source, "rpc.service", "aws.service")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (rpcSystem === "aws-api" || scope.includes("aws-sdk") || scope.includes("botocore")) {
    const service = AWS_SERVICES[awsService];
    const resource = text(
      source,
      "aws.s3.bucket",
      "aws.dynamodb.table_names",
      "aws.dynamodb.table_names.0",
      "messaging.destination.name",
      "faas.invoked_name",
      "aws.lambda.invoked_arn",
      "aws.sqs.queue_url",
      "aws.sns.topic_arn",
    );
    return {
      logo: service?.logo ?? "Aws",
      prefix: text(source, "rpc.method", "aws.operation"),
      name: service?.label ?? (text(source, "rpc.service") || spanName),
      detail: resource,
    };
  }

  // Ingest marked it: a model call, an agent or a tool, whatever its SDK calls it.
  const aiKind = text(source, "$ai.kind");
  if (aiKind === "model")
    return {
      logo: modelLogo(text(source, "$ai.model"), text(source, "$ai.provider")) ?? frameworkLogo(source, spanName) ?? "i-lucide-cpu",
      prefix: "",
      name: text(source, "$ai.model") || spanName,
      detail: "",
    };
  if (aiKind === "tool") {
    const tool = text(source, "$ai.tool");
    return {
      logo: toolLogo(tool) ?? (text(source, "mcp.method.name") || tool.startsWith("mcp__") ? "Mcp" : "i-lucide-wrench"),
      prefix: "",
      name: tool || spanName,
      detail: argumentsLine(source),
    };
  }
  if (aiKind === "agent") return { logo: frameworkLogo(source, spanName) ?? "i-lucide-bot", prefix: "", name: text(source, "$ai.agent") || spanName, detail: "" };

  // A step of a framework that is none of these: its hooks, its waiting, the provider's own request.
  const instrumentation = instrumentationLogo(source, spanName);
  if (instrumentation && !method) return { logo: instrumentation, prefix: "", name: spanName, detail: "" };

  const provider = text(source, "gen_ai.provider.name", "gen_ai.system").toLowerCase();
  const genAi = genAiLogo(provider) ?? modelLogo(null, provider);
  if (genAi)
    return {
      logo: genAi,
      prefix: text(source, "gen_ai.operation.name"),
      name: text(source, "gen_ai.request.model", "gen_ai.tool.name", "gen_ai.agent.name") || spanName,
      detail: "",
    };

  if (rpcSystem === "grpc") return { logo: "Grpc", prefix: text(source, "rpc.method"), name: text(source, "rpc.service") || spanName, detail: text(source, "server.address") };

  const graphqlOperation = text(source, "graphql.operation.type");
  if (graphqlOperation)
    return { logo: scope.includes("apollo") ? "Apollo" : "Graphql", prefix: graphqlOperation, name: text(source, "graphql.operation.name") || spanName, detail: "" };
  const graphqlField = text(source, "graphql.field.name");
  if (graphqlField)
    return {
      logo: scope.includes("apollo") ? "Apollo" : "Graphql",
      prefix: "",
      name: [text(source, "graphql.parent.name"), graphqlField].filter(Boolean).join("."),
      detail: text(source, "graphql.field.path"),
    };

  const dbSystem = text(source, "db.system.name", "db.system");
  if (scope === "prisma" || scope.includes("prisma"))
    return { logo: "Prisma", prefix: "", name: spanName.replace(/^prisma:(client:|engine:)?/, ""), detail: text(source, "db.query.text", "db.statement") };
  if (dbSystem) {
    const operation = text(source, "db.operation.name", "db.operation") || spanName.split(" ")[0] || "";
    const target = text(source, "db.collection.name", "db.mongodb.collection", "db.sql.table", "db.namespace", "db.name");
    return {
      logo: databaseLogo(dbSystem) ?? "Opentelemetry",
      prefix: operation.toUpperCase() === operation ? operation : operation.charAt(0).toUpperCase() + operation.slice(1),
      name: target || spanName.slice(operation.length).trim() || dbSystem,
      detail: text(source, "db.query.text", "db.statement"),
    };
  }

  const messaging = text(source, "messaging.system.name", "messaging.system");
  if (messaging) {
    return {
      logo: messagingLogo(messaging) ?? "Opentelemetry",
      prefix: text(source, "messaging.operation.name", "messaging.operation.type", "messaging.operation"),
      name: text(source, "messaging.destination.name") || spanName,
      detail: messaging,
    };
  }

  const url = parseUrl(text(source, "url.full", "http.url"));
  const serverAddress = text(source, "server.address", "net.peer.name", "http.host");
  const kind = text(source, "kind", "span.kind").toLowerCase();
  const isClient = kind.includes("client") || (!!url && !text(source, "http.route"));
  if (method && isClient && (url || serverAddress)) {
    const host = (url?.hostname ?? serverAddress).toLowerCase();
    const known = HOSTS.find((entry) => entry.match(host));
    const path = url?.pathname ?? text(source, "url.path", "http.target").split("?")[0] ?? "";
    if (known) return { logo: known.logo, prefix: method, name: path || host, detail: known.label };
    return { logo: status && status >= 400 ? "HttpRed" : "Http", prefix: method, name: host, detail: path };
  }

  const faasName = text(source, "faas.name");
  if (faasName && text(source, "cloud.provider") === "aws") return { logo: "AwsLambda", prefix: "", name: faasName, detail: text(source, "faas.trigger") };

  const framework = FRAMEWORKS.find((entry) => scope.includes(entry.match));
  const cloudflare = text(source, "cloud.provider") === "cloudflare" || scope.includes("otel-cf-workers");
  const route = text(source, "http.route", "url.path", "http.target").split("?")[0] ?? "";
  if (method && route) {
    const logo = framework?.logo ?? (cloudflare ? "CloudflareWorkers" : status && status >= 400 ? "HttpRed" : "Http");
    return { logo, prefix: method, name: route, detail: "" };
  }

  const split = splitMethod(spanName);
  if (framework) return { logo: framework.logo, ...split, detail: "" };
  if (cloudflare) {
    const binding = CLOUDFLARE_SPANS.find((entry) => spanName.startsWith(entry.prefix));
    if (binding)
      return {
        logo: binding.logo,
        prefix: spanName.slice(binding.prefix.length).replace(/^_/, ""),
        name: text(source, "cloudflare.r2.bucket", "cloudflare.binding.name", "cloudflare.queue.name") || binding.label,
        detail: text(source, "cloudflare.r2.request.key", "cache.request.url"),
      };
    return { logo: "CloudflareWorkers", ...split, detail: "" };
  }
  if (split.prefix) return { logo: status && status >= 400 ? "HttpRed" : "Http", ...split, detail: "" };

  const language = LANGUAGES[text(source, "telemetry.sdk.language").toLowerCase()];
  return { logo: language ?? "Opentelemetry", ...split, detail: "" };
}
