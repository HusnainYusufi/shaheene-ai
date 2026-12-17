import sharp from 'sharp';
import * as prompt from './prompts/extract.v1.js';
import { ACTIONS, WhatsappExtractionSchema } from './schema.js';
import { HttpError } from '../../middlewares/errorHandler.js';
import { retry } from '../../utils/retry.js';

const MAX_SIDE = 2000; // chat text stays readable; keeps vision tokens down

const toLatinDigits = (s) =>
  String(s || '').replace(/[٠-٩۰-۹]/g, (d) => {
    const c = d.charCodeAt(0);
    return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
  });

const text = (s, max) => {
  const v = String(s ?? '').trim();
  return v ? v.slice(0, max) : null;
};

/** Re-encode the screenshot for the model (EXIF stripped, rotated, size capped). */
async function prepareImage(buffer) {
  try {
    const jpeg = await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    return { mediaType: 'image/jpeg', data: jpeg.toString('base64') };
  } catch (err) {
    throw new HttpError(422, 'IMAGE_UNREADABLE', `The image could not be read: ${err.message}`);
  }
}

/** Digits only, Arabic-Indic converted; one item per order and action. */
function cleanItems(items) {
  const out = [];
  const seen = new Set();
  for (const it of items || []) {
    const orderNo = toLatinDigits(it.orderNo).replace(/\D/g, '');
    if (!orderNo || !ACTIONS.includes(it.action)) continue;
    const key = `${orderNo}|${it.action}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      orderNo,
      action: it.action,
      details: text(it.details, 500),
      newCity: it.action === 'ADDRESS_CHANGE' ? text(it.newCity, 100) : null,
    });
  }
  return out;
}

/**
 * Read one WhatsApp update.
 * input: { text: string|null, image: Buffer|null }
 * -> { readable, conflict, notes, items, model, promptVersion, usage }
 */
async function extractUpdate(input, deps) {
  const content = [];
  if (input.image) content.push({ type: 'image', ...(await prepareImage(input.image)) });
  content.push({ type: 'text', text: prompt.user({ hasImage: !!input.image, text: input.text }) });

  const { data, model, usage } = await retry(
    (signal) =>
      deps.llm.generateJson({
        system: prompt.system,
        content,
        schema: WhatsappExtractionSchema,
        maxTokens: 4096,
        signal,
      }),
    { retries: 2, timeoutMs: deps.timeoutMs },
  );

  const items = cleanItems(data.items);
  return {
    readable: data.readable && items.length > 0,
    conflict: data.conflict,
    notes: text(data.notes, 1000),
    items,
    model,
    promptVersion: prompt.VERSION,
    usage,
  };
}

export { extractUpdate, cleanItems, prepareImage };
