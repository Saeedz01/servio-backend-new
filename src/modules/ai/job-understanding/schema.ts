import { z } from 'zod';

export const TIME_SLOTS = ['MORNING', 'AFTERNOON', 'EVENING'] as const;
export const NO_CATEGORY = 'unclear';

// What the model must answer for one request. Every field is
// required (nullable instead of optional), as OpenAI's strict
// structured output wants. "Evidence" fields quote the person's own
// words, so the server can drop a value the words do not support.
export function modelAnswerSchema(categorySlugs: readonly string[]) {
  return z.strictObject({
    isServiceRequest: z
      .boolean()
      .describe('True when the person asks for a home or repair service. False for a greeting, a question about the app, or anything else.'),
    category: z
      .enum([NO_CATEGORY, ...categorySlugs] as [string, ...string[]])
      .describe(`The service category slug, or "${NO_CATEGORY}" when the words do not say which service is needed.`),
    categoryConfidence: z
      .number()
      .describe('How sure you are of the category, from 0 to 1. Below 0.6 when two categories fit equally well.'),
    categoryEvidence: z
      .string()
      .nullable()
      .describe('The word or words of the person that point to the category, copied exactly as written, or null.'),
    subcategory: z.string().nullable().describe('One subcategory name from the list of the chosen category, or null.'),
    title: z
      .string()
      .describe('A short title for the job, 3 to 8 words, in the SAME language and script as the person wrote, e.g. "Kitchen ka nalka leak" or "گیزر گرم پانی نہیں دے رہا".'),
    summaryEn: z.string().describe('The problem in one short English sentence, for the team that reviews requests.'),
    urgent: z.boolean().describe('True only when the person needs someone right now: abhi, foran, emergency, jaldi.'),
    dayOffset: z
      .number()
      .int()
      .nullable()
      .describe('The day the person wants the work, as days from today using the calendar given (0 today, 1 tomorrow), or null when no day is said.'),
    whenEvidence: z
      .string()
      .nullable()
      .describe('The words of the person that say when, copied exactly (e.g. "kal subah", "jumme ko"), or null.'),
    timeSlot: z.enum(TIME_SLOTS).nullable().describe('MORNING, AFTERNOON or EVENING when said, else null.'),
    budgetMin: z.number().int().nullable().describe('Lowest amount in rupees, only for a range like "1500 se 2000", else null.'),
    budgetMax: z.number().int().nullable().describe('Highest (or only) amount in rupees the person will pay, else null.'),
    budgetEvidence: z
      .string()
      .nullable()
      .describe('The words of the person that give the amount, copied exactly (e.g. "do hazar tak"), or null.'),
    placeText: z
      .string()
      .nullable()
      .describe('The town, village, area, mohalla, colony, market or road where the work is, copied exactly as the person wrote it (e.g. "Dharmewala", "DHA phase 5", "گلبرگ"). Never a house or street number, never a phone number. Null when no place is named.'),
    question: z
      .string()
      .nullable()
      .describe('ONE short, polite follow-up question in the SAME language and script as the person, only when the service is unclear or it is not a service request yet. Else null.'),
  });
}

export type ModelAnswer = z.infer<ReturnType<typeof modelAnswerSchema>>;
