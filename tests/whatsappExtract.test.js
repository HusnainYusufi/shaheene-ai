// Run: node tests/whatsappExtract.test.js
// POST /v1/whatsapp/extract with a fake LLM: no network, no database. Synthetic data only.
import assert from 'node:assert';
import crypto from 'node:crypto';
import sharp from 'sharp';

const TOKEN = 'test-service-token-0123456789abcdef0123';
Object.assign(process.env, {
  NODE_ENV: 'test',
  SERVICE_TOKEN: TOKEN,
  DATABASE_URL: 'postgres://nobody:nobody@127.0.0.1:1/none',
  LEGEND_DELIVERY_URL: 'http://127.0.0.1:1',
  LEGEND_DELIVERY_TOKEN: 'test-legend-token-0123456789abcdef0123',
  LLM_PROVIDER: 'anthropic',
  ANTHROPIC_API_KEY: 'test-key-not-used',
  BUSINESS_NAMES: 'legend sleep',
});

const { buildApp } = await import('../src/server.js');
const prompt = await import('../src/features/whatsappUpdates/prompts/extract.v1.js');

const calls = [];
let reply = null;
const fakeLlm = {
  generateJson: async (args) => {
    calls.push(args);
    if (reply instanceof Error) throw reply;
    return { data: args.schema.parse(reply), model: 'fake-model', usage: { input: 1, output: 1 } };
  },
};

const server = buildApp({ whatsappLlm: fakeLlm }).listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const post = (path, body, token = TOKEN) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { 'x-service-token': token } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

let failed = 0;
async function test(name, fn) {
  calls.length = 0;
  reply = null;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
}

const noisyPng = async (w, h) => {
  const raw = crypto.randomBytes(w * h * 3); // incompressible, so the PNG is large
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .png()
    .toBuffer();
};

await test('needs the service token', async () => {
  const res = await post('/v1/whatsapp/extract', { text: 'cancel 301234567' }, null);
  assert.strictEqual(res.status, 401);
  assert.strictEqual(calls.length, 0);
});

await test('a large body without the token is refused before it is read', async () => {
  const res = await post('/v1/whatsapp/extract', { text: 'x', pad: 'a'.repeat(300_000) }, 'wrong');
  assert.strictEqual(res.status, 401);
});

await test('pasted text: items cleaned (Arabic digits, duplicates, unknown numbers dropped)', async () => {
  reply = {
    readable: true,
    conflict: false,
    notes: null,
    items: [
      { orderNo: '٣٠١٢٣٤٥٦٧', action: 'CANCEL', details: 'العميل ألغى الطلب', newCity: 'ignored' },
      { orderNo: '301234567', action: 'CANCEL', details: 'duplicate', newCity: null },
      { orderNo: '29 111 2223', action: 'ADDRESS_CHANGE', details: 'حي جديد', newCity: 'عرعر' },
      { orderNo: 'n/a', action: 'NOTE', details: 'no number', newCity: null },
    ],
  };
  const res = await post('/v1/whatsapp/extract', { text: '  الغاء الطلب ٣٠١٢٣٤٥٦٧  ' });
  assert.strictEqual(res.status, 200);
  const out = await res.json();
  assert.deepStrictEqual(out.items, [
    { orderNo: '301234567', action: 'CANCEL', details: 'العميل ألغى الطلب', newCity: null },
    { orderNo: '291112223', action: 'ADDRESS_CHANGE', details: 'حي جديد', newCity: 'عرعر' },
  ]);
  assert.strictEqual(out.readable, true);
  assert.strictEqual(out.model, 'fake-model');
  assert.strictEqual(out.promptVersion, prompt.VERSION);
  // The stable system prompt is the cached prefix; the message goes in content.
  assert.strictEqual(calls[0].system, prompt.system);
  assert.strictEqual(calls[0].content.length, 1);
  assert.match(calls[0].content[0].text, /الغاء الطلب ٣٠١٢٣٤٥٦٧/);
});

await test('a screenshot over 100 kB is accepted, re-encoded as JPEG and capped at 2000 px', async () => {
  const png = await noisyPng(2600, 400);
  assert.ok(png.length > 200_000, `fixture is ${png.length} bytes`);
  reply = {
    readable: true,
    conflict: false,
    notes: null,
    items: [{ orderNo: '271234567', action: 'HOLD', details: null, newCity: null }],
  };
  const res = await post('/v1/whatsapp/extract', {
    text: null,
    image: { mime: 'image/png', data: png.toString('base64') },
  });
  assert.strictEqual(res.status, 200);
  const img = calls[0].content[0];
  assert.strictEqual(img.type, 'image');
  assert.strictEqual(img.mediaType, 'image/jpeg');
  const meta = await sharp(Buffer.from(img.data, 'base64')).metadata();
  assert.strictEqual(meta.format, 'jpeg');
  assert.strictEqual(Math.max(meta.width, meta.height), 2000);
  assert.match(calls[0].content[1].text, /screenshot/);
});

await test('no order instruction read: readable is false', async () => {
  reply = { readable: true, conflict: false, notes: 'Only a greeting', items: [] };
  const out = await (await post('/v1/whatsapp/extract', { text: 'hello' })).json();
  assert.strictEqual(out.readable, false);
  assert.deepStrictEqual(out.items, []);
  assert.strictEqual(out.notes, 'Only a greeting');
});

await test('bad input: neither text nor image, wrong type, unreadable image', async () => {
  let res = await post('/v1/whatsapp/extract', { text: '   ' });
  assert.strictEqual(res.status, 400);
  res = await post('/v1/whatsapp/extract', {
    image: { mime: 'application/pdf', data: 'aGVsbG8=' },
  });
  assert.strictEqual(res.status, 422);
  assert.strictEqual((await res.json()).error, 'UNSUPPORTED_IMAGE');
  res = await post('/v1/whatsapp/extract', { image: { mime: 'image/png', data: 'aGVsbG8=' } });
  assert.strictEqual(res.status, 422);
  assert.strictEqual((await res.json()).error, 'IMAGE_UNREADABLE');
  res = await post('/v1/whatsapp/extract', '{not json');
  assert.strictEqual(res.status, 400);
  assert.strictEqual(calls.length, 0);
});

await test('other routes keep the 100 kB limit', async () => {
  const res = await post('/jobs/review-verification', { reviewId: 'x', pad: 'a'.repeat(200_000) });
  assert.strictEqual(res.status, 413);
});

await test('an LLM failure is a 500, not a made-up answer', async () => {
  reply = Object.assign(new Error('model unavailable'), { status: 400 }); // not retried
  const res = await post('/v1/whatsapp/extract', { text: 'cancel 301234567' });
  assert.strictEqual(res.status, 500);
  assert.strictEqual(calls.length, 1);
});

server.close();
if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
process.exit(0);
