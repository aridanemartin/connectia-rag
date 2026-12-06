import { z } from "./zod.js";

export const relatedLinkSchema = z
  .object({
    text: z.string(),
    url: z.url(),
  })
  .strict()
  .openapi("RelatedLink");
