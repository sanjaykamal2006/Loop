/**
 * Bounded JSON body reader for API routes.
 *
 * `req.json()` buffers the whole body before any validation runs, so a
 * caller could force the server to allocate an arbitrarily large payload.
 * This helper rejects oversized bodies (via Content-Length when present,
 * and again on the actual bytes read) before parsing.
 */
export type ReadJsonResult =
  | { ok: true; value: unknown }
  | { ok: false; error: "too_large" | "invalid_json" };

export async function readJsonBody(
  req: Request,
  maxBytes: number
): Promise<ReadJsonResult> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, error: "too_large" };
  }

  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, error: "invalid_json" };
  }

  // Byte length, not character length: multibyte input must not sneak past.
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { ok: false, error: "too_large" };
  }

  if (!text.trim()) {
    return { ok: true, value: {} };
  }

  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, error: "invalid_json" };
  }
}
