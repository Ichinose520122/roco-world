import { json, requireSameOrigin } from "../../_lib/http.js";

export async function onRequestGet({ env }) {
  const { results } = await env.DB.prepare(`SELECT id, variant_state AS stage
    FROM gallery_items WHERE variant_state IS NOT NULL`).all();
  return json({ jobs: results }, { headers: { "Cache-Control": "no-store" } });
}

export async function onRequestPost({ request, env }) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const retried = await env.DB.prepare(`UPDATE gallery_items SET variant_state = 'queued'
    WHERE variant_state = 'failed'`).run();
  env.queue.wake();
  return json({ ok: true, retried: retried.meta.changes });
}
