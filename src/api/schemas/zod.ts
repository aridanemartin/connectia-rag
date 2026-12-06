import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

// Adds `.openapi(...)` to every Zod schema before any schema module uses it.
extendZodWithOpenApi(z);

export { z };
