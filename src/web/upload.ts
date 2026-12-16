// One uploaded file from a multipart form. Any multipart problem (no boundary, garbage, cut off) is a 400 and a file past
// `max` a 413, so every upload route answers with a field error, never a 500, and saves nothing (review F1 and its follow-up).
import type { FastifyRequest } from 'fastify';
import { log, errCode } from '../lib/log.ts';

export type Upload = { buf: Buffer; filename: string; fields: Record<string, string> };

export async function readUpload(req: FastifyRequest, max: number): Promise<Upload | { error: 400 | 413; fields: Record<string, string> }> {
  let fields: Record<string, string> = {};
  try {
    const part = await req.file({ limits: { fileSize: max + 1, files: 1 } });
    if (!part) return { buf: Buffer.alloc(0), filename: '', fields: {} };
    // the fields sent before the file are known even when the file itself is refused, so a form can be shown again as typed
    fields = textFields(part.fields);
    const buf = await part.toBuffer();
    if (part.file.truncated || buf.length > max) return { error: 413, fields };
    fields = textFields(part.fields);
    return { buf, filename: part.filename ?? '', fields };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') return { error: 413, fields };
    if (code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') return { buf: Buffer.alloc(0), filename: '', fields: {} };
    log('upload_unreadable', { err: errCode(e) });
    return { error: 400, fields };
  }
}
function textFields(parts: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((parts ?? {}) as Record<string, unknown>)) {
    const f = (Array.isArray(v) ? v[0] : v) as { type?: string; value?: unknown } | undefined;
    if (f?.type === 'field' && typeof f.value === 'string') out[k] = f.value;
  }
  return out;
}
