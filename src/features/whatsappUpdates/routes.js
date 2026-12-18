import express from 'express';
import { z } from 'zod';
import { HttpError } from '../../middlewares/errorHandler.js';
import { extractUpdate } from './service.js';

// legend-delivery accepts screenshots up to 10 MB; base64 adds a third.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const JSON_LIMIT = '15mb';
const IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
];

const Body = z
  .object({
    text: z.string().max(5000).nullish(),
    image: z
      .object({
        mime: z.string(),
        data: z.string().min(1),
      })
      .nullish(),
  })
  .refine((b) => (b.text && b.text.trim()) || b.image, { message: 'text or image is required' });

/**
 * Body parser for this route only: screenshots arrive as base64 JSON, larger
 * than the service-wide 100 kB limit. Mount it (after serviceAuth) before the
 * global parser so unauthenticated callers never get the larger limit.
 */
const whatsappJson = express.json({ limit: JSON_LIMIT });

/** POST /v1/whatsapp/extract: read a WhatsApp update into order instructions. */
function whatsappRoutes(deps) {
  const router = express.Router();
  router.post('/v1/whatsapp/extract', async (req, res) => {
    const body = Body.parse(req.body);
    let image = null;
    if (body.image) {
      if (!IMAGE_TYPES.includes(body.image.mime))
        throw new HttpError(422, 'UNSUPPORTED_IMAGE', `Unsupported image type ${body.image.mime}`);
      image = Buffer.from(body.image.data, 'base64');
      if (!image.length) throw new HttpError(400, 'VALIDATION', 'image.data is not base64');
      if (image.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'IMAGE_TOO_LARGE');
    }
    const out = await extractUpdate({ text: body.text?.trim() || null, image }, deps);
    res.json(out);
  });
  return router;
}

export { whatsappRoutes, whatsappJson };
