import { json } from "../../_lib/http.js";

export async function onRequestGet({ env, request }) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const refresh = new URL(request.url).searchParams.get("refresh") === "1";
    return json(await env.readStatus({ refresh }), { headers });
  } catch (error) {
    console.error("系统状态读取失败", error);
    return json({ error: "系统状态读取失败，请检查应用日志。" }, { status: 503, headers });
  }
}
