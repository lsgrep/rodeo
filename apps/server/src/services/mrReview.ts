import { z } from 'zod';

export const mrReviewCheckSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Use lowercase letters, digits, hyphens or underscores for check IDs.'),
    title: z.string().trim().min(1).max(160),
    criteria: z.string().trim().min(1).max(8000),
    enabled: z.boolean(),
  })
  .strict();

export const mrReviewChecksSchema = z
  .array(mrReviewCheckSchema)
  .min(1, 'Keep at least one review check.')
  .max(40)
  .refine(
    (items) => new Set(items.map((item) => item.id)).size === items.length,
    'Use a unique ID for each review check.'
  )
  .refine(
    (items) => items.some((item) => item.enabled),
    'Enable at least one review check.'
  );

// Plain ZodObject so upgradePlanner can derive .partial().strict() cleanly.
export const mrReviewSchema = z
  .object({
    provider: z.enum(['', 'claude', 'codex', 'agy']),
    checks: mrReviewChecksSchema,
    replyFormat: z.string().trim().min(1).max(16000),
  })
  .strict();
