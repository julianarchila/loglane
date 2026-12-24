import { z } from "@hono/zod-openapi";

const target = (what: string) => z.string().trim().min(1).max(256).openapi({ description: what });

export const zAiScore = z
  .object({
    id: z.string(),
    name: z.string(),
    value: z.number(),
    comment: z.string().nullable(),
    conversationId: z.string().nullable(),
    traceId: z.string().nullable(),
    spanId: z.string().nullable(),
    user: z.string().nullable(),
    createdBy: z.string(),
    createdAt: z.number(),
  })
  .openapi("AiScore");

export const zCreateAiScore = z
  .object({
    name: z.string().trim().min(1).max(100).openapi({ description: "What was judged, for example `thumbs`, `helpfulness` or `resolved`.", example: "thumbs" }),
    value: z.number().finite().openapi({ description: "The score. For a thumbs up or down send 1 or 0; the average is then the share of thumbs up.", example: 1 }),
    comment: z.string().trim().max(5000).optional(),
    conversationId: target("The conversation the score is about, as in `gen_ai.conversation.id`.").optional(),
    traceId: target("The trace the score is about.").optional(),
    spanId: target("One span of the trace. Needs `traceId`.").optional(),
    user: target("The end user who gave the score.").optional(),
  })
  .refine((score) => score.conversationId || score.traceId, { message: "Send a conversationId or a traceId." })
  .refine((score) => !score.spanId || score.traceId, { message: "A score on a span needs its traceId too." })
  .openapi("CreateAiScore");

const rate = z.number().finite().min(0).max(1_000_000);
export const zAiPriceInput = z
  .object({
    model: z.string().trim().min(1).max(200).openapi({ description: "The model's name as sent, or a pattern where `*` matches anything.", example: "acme-large-*" }),
    input: rate.openapi({ description: "US dollars per million input tokens." }),
    output: rate.openapi({ description: "US dollars per million output tokens." }),
    cacheRead: rate.nullable().optional().openapi({ description: "Per million input tokens read from the provider's cache. Without it they cost the input price." }),
    cacheWrite: rate.nullable().optional().openapi({ description: "Per million input tokens written to the provider's cache. Without it they cost the input price." }),
  })
  .openapi("AiPriceInput");

export const zAiPrice = z
  .object({
    model: z.string(),
    input: z.number(),
    output: z.number(),
    cacheRead: z.number().nullable(),
    cacheWrite: z.number().nullable(),
    lastEditedBy: z.string(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .openapi("AiPrice");
