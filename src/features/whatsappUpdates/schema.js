import { z } from 'zod';

/** What an instruction asks for. legend-delivery uses the same values. */
const ACTIONS = ['CANCEL', 'POSTPONE', 'HOLD', 'ADDRESS_CHANGE', 'NOTE', 'PROCEED'];

const ItemSchema = z.object({
  orderNo: z
    .string()
    .describe(
      'The Salla order number exactly as written in the message, digits only (convert Arabic-Indic digits ' +
        'to 0-9). Salla order numbers have 9 digits and start with 30, 26, 27, 28 or 29.',
    ),
  action: z
    .enum(ACTIONS)
    .describe(
      'CANCEL = cancel the order; POSTPONE = deliver later / on another date; HOLD = do not ship until told; ' +
        'ADDRESS_CHANGE = new address, district or city; NOTE = any other delivery instruction; ' +
        'PROCEED = explicitly confirmed, deliver as normal',
    ),
  details: z
    .string()
    .nullable()
    .describe(
      'Short summary of the instruction (new date, reason, new address), in the language of the message; null if nothing beyond the action',
    ),
  newCity: z
    .string()
    .nullable()
    .describe(
      'ADDRESS_CHANGE only: the new city as written; null otherwise or if no city is given',
    ),
});

/** What the model reads off one WhatsApp update (screenshot and/or pasted text). */
const WhatsappExtractionSchema = z.object({
  readable: z
    .boolean()
    .describe(
      'False if the screenshot or text cannot be read, or it holds no instruction for any order number',
    ),
  conflict: z
    .boolean()
    .describe(
      'True if the update gives contradictory instructions for the same order and it is unclear which one stands',
    ),
  notes: z
    .string()
    .nullable()
    .describe(
      'Short note, in English, for the person who confirms: anything unclear, an instruction with no order number, ' +
        'a number that may not be an order number. Null if nothing.',
    ),
  items: z.array(ItemSchema).describe('One entry per order and instruction'),
});

export { ACTIONS, WhatsappExtractionSchema };
