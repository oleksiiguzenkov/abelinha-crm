// One uploaded file from a multipart form. Any multipart problem (no boundary, garbage, cut off) is a 400 and a file past
// `max` a 413, so every upload route answers with a field error, never a 500, and saves nothing (review F1 and its follow-up).
import type { FastifyRequest } from 'fastify';
import { log, errCode } from '../lib/log.ts';

export type Upload = { buf: Buffer; filename: string; fields: Record<string, string> };

export async function readUpload(req: FastifyRequest, max: number): Promise<Upload | { error: 400 | 413 }> {
  try {
    const part = await req.file({ limits: { fileSize: max + 1, files: 1 } });
    if (!part) return { buf: Buffer.alloc(0), filename: '', fields: {} };
    const buf = await part.toBuffer();
    if (part.file.truncated || buf.length > max) return { error: 413 };
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(part.fields ?? {})) {
      const f = (Array.isArray(v) ? v[0] : v) as { type?: string; value?: unknown } | undefined;
      if (f?.type === 'field' && typeof f.value === 'string') fields[k] = f.value;
    }
    return { buf, filename: part.filename ?? '', fields };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') return { error: 413 };
    if (code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') return { buf: Buffer.alloc(0), filename: '', fields: {} };
    log('upload_unreadable', { err: errCode(e) });
    return { error: 400 };
  }
}
