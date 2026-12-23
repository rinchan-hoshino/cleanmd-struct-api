import { createApp } from "./src/app.ts";

const app = createApp();

export default {
  fetch: app.fetch,
};

if (import.meta.main) {
  const port = Number(Deno.env.get("PORT") ?? "8000");
  Deno.serve({ port }, app.fetch);
}
