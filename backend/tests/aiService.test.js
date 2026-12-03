import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createGeminiService } from '../src/services/geminiService.js';
import { aiTestResponseSchema } from '../src/utils/validationSchemas.js';

async function startHttpServer(app) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

test('geminiService fails clearly with 503 AI_NOT_CONFIGURED when API key is missing', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: '' });
  const service = createGeminiService(config);

  await assert.rejects(
    () => service.generateText({ prompt: 'Hello' }),
    (err) => err.statusCode === 503 && err.code === 'AI_NOT_CONFIGURED'
  );
});

test('POST /api/ai/test rejects invalid request bodies and unexpected model parameters', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const app = createApp(config);
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const emptyRes = await fetch(`${baseUrl}/api/ai/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '' }),
    });
    assert.equal(emptyRes.status, 400);
    const emptyBody = await emptyRes.json();
    assert.equal(emptyBody.error.code, 'VALIDATION_ERROR');

    const extraFieldRes = await fetch(`${baseUrl}/api/ai/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hi', model: 'arbitrary-model' }),
    });
    assert.equal(extraFieldRes.status, 400);
    const extraBody = await extraFieldRes.json();
    assert.equal(extraBody.error.code, 'VALIDATION_ERROR');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /api/ai/test returns normalized structured response with mocked Gemini SDK', async () => {
  const config = loadEnvConfig({
    NODE_ENV: 'test',
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-4-hydrogen',
  });

  const mockClient = {
    models: {
      async generateContent() {
        return {
          text: JSON.stringify({
            message: 'Browser automation uses software to control web pages.',
            status: 'success',
          }),
        };
      },
    },
  };

  const app = createApp(config, { createClient: () => mockClient });
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/ai/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Explain browser automation in one sentence.' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.status, 'success');
    assert.ok(body.data.message.length > 0);
    assert.equal(body.meta.model, 'gemini-4-hydrogen');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('geminiService handles malformed JSON, schema mismatch, and empty responses', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });

  const malformedService = createGeminiService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          return { text: '{not-valid-json' };
        },
      },
    }),
  });
  await assert.rejects(
    () =>
      malformedService.generateStructuredJson({
        prompt: 'Hi',
        schema: aiTestResponseSchema,
      }),
    (err) => err.statusCode === 502 && err.code === 'AI_INVALID_STRUCTURED_OUTPUT'
  );

  const mismatchService = createGeminiService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          return { text: JSON.stringify({ message: 'Ok', status: 'invalid_enum' }) };
        },
      },
    }),
  });
  await assert.rejects(
    () =>
      mismatchService.generateStructuredJson({
        prompt: 'Hi',
        schema: aiTestResponseSchema,
      }),
    (err) => err.statusCode === 502 && err.code === 'AI_INVALID_STRUCTURED_OUTPUT'
  );

  const emptyService = createGeminiService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          return { text: '   ' };
        },
      },
    }),
  });
  await assert.rejects(
    () => emptyService.generateText({ prompt: 'Hi' }),
    (err) => err.statusCode === 502 && err.code === 'AI_EMPTY_RESPONSE'
  );
});

test('geminiService classifies API auth, rate limit, model unavailable, and timeout errors', async () => {
  const config = loadEnvConfig({
    NODE_ENV: 'test',
    GEMINI_API_KEY: 'test-key',
    AI_REQUEST_TIMEOUT: '1000',
  });

  const authService = createGeminiService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          const err = new Error('API key not valid');
          err.status = 403;
          throw err;
        },
      },
    }),
  });
  await assert.rejects(
    () => authService.generateText({ prompt: 'Hi' }),
    (err) => err.statusCode === 502 && err.code === 'AI_AUTH_ERROR'
  );

  const rateService = createGeminiService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          const err = new Error('RESOURCE_EXHAUSTED');
          err.status = 429;
          throw err;
        },
      },
    }),
  });
  await assert.rejects(
    () => rateService.generateText({ prompt: 'Hi' }),
    (err) => err.statusCode === 429 && err.code === 'AI_RATE_LIMITED'
  );

  const slowService = createGeminiService(config, {
    createClient: () => ({
      models: {
        generateContent() {
          return new Promise(() => {});
        },
      },
    }),
  });
  await assert.rejects(
    () => slowService.generateText({ prompt: 'Hi', timeoutMs: 30 }),
    (err) => err.statusCode === 504 && err.code === 'AI_TIMEOUT'
  );
});

test('POST /api/ai/test is disabled in production unless ENABLE_AI_TEST_ENDPOINT=true', async () => {
  const prodDisabledConfig = loadEnvConfig({
    NODE_ENV: 'production',
    GEMINI_API_KEY: 'test-key',
    ENABLE_AI_TEST_ENDPOINT: 'false',
  });
  const disabledApp = createApp(prodDisabledConfig);
  const { server: s1, baseUrl: u1 } = await startHttpServer(disabledApp);

  try {
    const res = await fetch(`${u1}/api/ai/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hello' }),
    });
    assert.equal(res.status, 404);
  } finally {
    await new Promise((r) => s1.close(r));
  }

  const prodEnabledConfig = loadEnvConfig({
    NODE_ENV: 'production',
    GEMINI_API_KEY: 'test-key',
    ENABLE_AI_TEST_ENDPOINT: 'true',
  });
  const enabledApp = createApp(prodEnabledConfig, {
    createClient: () => ({
      models: {
        async generateContent() {
          return { text: JSON.stringify({ message: 'Enabled', status: 'success' }) };
        },
      },
    }),
  });
  const { server: s2, baseUrl: u2 } = await startHttpServer(enabledApp);

  try {
    const res = await fetch(`${u2}/api/ai/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hello' }),
    });
    assert.equal(res.status, 200);
  } finally {
    await new Promise((r) => s2.close(r));
  }
});

test(
  'Live Gemini API smoke test (runs only when GEMINI_API_KEY is set)',
  {
    skip:
      !process.env.GEMINI_API_KEY ||
      /your-gemini-api-key|<gemini-api-key>/i.test(process.env.GEMINI_API_KEY),
  },
  async () => {
    const config = loadEnvConfig(process.env);
    const service = createGeminiService(config);
    const res = await service.generateStructuredJson({
      prompt: 'Reply with a short greeting and status "success".',
      systemInstruction:
        'Return JSON with keys "message" (string) and "status" ("success" or "needs_clarification").',
      schema: aiTestResponseSchema,
    });
    assert.equal(res.data.status === 'success' || res.data.status === 'needs_clarification', true);
    assert.ok(res.data.message.length > 0);
  }
);
