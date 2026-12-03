import { BadRequestException, Injectable } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { decryptJson, encryptJson } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';

const nullableText = { type: ['string', 'null'] };
const GEMINI_BASE = process.env.GEMINI_API_BASE ?? 'https://generativelanguage.googleapis.com';
const GROQ_BASE = process.env.GROQ_API_BASE ?? 'https://api.groq.com';

export type AiProvider = 'claude' | 'gemini' | 'groq';

export interface AiSettingsInput {
  provider: AiProvider;
  enabled: boolean;
  claude_model: string;
  gemini_model: string;
  groq_model: string;
  groq_vision_model: string;
  brand_name: string;
  claude_key?: string;
  gemini_key?: string;
  groq_key?: string;
}

class ProviderError extends Error {}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'extracted', 'next_stage', 'handover_reason', 'lost_reason'],
  properties: {
    reply: { type: 'string' },
    extracted: {
      type: 'object',
      additionalProperties: false,
      required: ['art_type', 'purpose', 'style', 'deadline', 'budget_tier', 'budget_amount', 'budget_currency', 'recipient', 'occasion', 'commercial_use', 'notes'],
      properties: {
        art_type: nullableText,
        purpose: nullableText,
        style: nullableText,
        deadline: { ...nullableText, description: 'YYYY-MM-DD' },
        budget_tier: { enum: ['basic', 'standard', 'premium', null] },
        budget_amount: { type: ['number', 'null'] },
        budget_currency: nullableText,
        recipient: nullableText,
        occasion: nullableText,
        commercial_use: { type: ['boolean', 'null'] },
        notes: nullableText,
      },
    },
    next_stage: { enum: ['Qualifying', 'Analysing', 'Quoted', 'Awaiting payment', 'Handover', 'Lost', null] },
    handover_reason: nullableText,
    lost_reason: nullableText,
  },
};

const orNull = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const geminiText = orNull({ type: 'string' });

/** Same fields as OUTPUT_SCHEMA, written in the form Gemini documents. */
const GEMINI_SCHEMA = {
  type: 'object',
  required: OUTPUT_SCHEMA.required,
  properties: {
    reply: { type: 'string' },
    extracted: {
      type: 'object',
      required: OUTPUT_SCHEMA.properties.extracted.required,
      properties: {
        art_type: geminiText,
        purpose: geminiText,
        style: geminiText,
        deadline: orNull({ type: 'string', description: 'YYYY-MM-DD' }),
        budget_tier: orNull({ type: 'string', enum: ['basic', 'standard', 'premium'] }),
        budget_amount: orNull({ type: 'number' }),
        budget_currency: geminiText,
        recipient: geminiText,
        occasion: geminiText,
        commercial_use: orNull({ type: 'boolean' }),
        notes: geminiText,
      },
    },
    next_stage: orNull({ type: 'string', enum: ['Qualifying', 'Analysing', 'Quoted', 'Awaiting payment', 'Handover', 'Lost'] }),
    handover_reason: geminiText,
    lost_reason: geminiText,
  },
};

interface GroqResponse {
  choices?: { message?: { content?: string | null } }[];
  error?: { message?: string };
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  error?: { message?: string };
}

export const botOutputSchema = z.object({
  reply: z.string().trim().max(1500),
  extracted: z.object({
    art_type: z.string().trim().max(80).nullable(),
    purpose: z.string().trim().max(200).nullable(),
    style: z.string().trim().max(120).nullable(),
    deadline: z.iso.date().nullable().catch(null),
    budget_tier: z.enum(['basic', 'standard', 'premium']).nullable(),
    budget_amount: z.number().nonnegative().nullable(),
    budget_currency: z.string().trim().toUpperCase().length(3).nullable().catch(null),
    recipient: z.string().trim().max(120).nullable(),
    occasion: z.string().trim().max(120).nullable(),
    commercial_use: z.boolean().nullable(),
    notes: z.string().trim().max(1000).nullable(),
  }),
  next_stage: z.string().nullable(),
  handover_reason: z.string().trim().max(300).nullable(),
  lost_reason: z.string().trim().max(300).nullable(),
});

export type BotOutput = z.infer<typeof botOutputSchema>;

const RISK = ['none', 'low', 'medium', 'high'];

/** What the Design Analyst returns for one reference image (PDF section 8.4). */
const DESIGN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'art_type', 'style', 'subjects', 'subject_count', 'framing', 'background', 'complexity', 'photo_quality',
    'ip_risk', 'copy_risk', 'policy_flag', 'risk_reason', 'suggested_tier', 'suggested_days',
    'text_in_image', 'ai_made_signs', 'notes', 'plain_reading',
  ],
  properties: {
    art_type: { ...nullableText, description: 'What artwork this reference suits, e.g. Portrait' },
    style: { ...nullableText, description: 'Visual style the client seems to want, e.g. realistic, watercolor, cartoon' },
    subjects: { type: 'array', items: { type: 'string' }, description: 'Who or what is in the image, e.g. "1 adult woman", "1 dog"' },
    subject_count: { type: 'integer', description: 'Number of people or animals to draw' },
    framing: { enum: ['headshot', 'half_body', 'full_body', null] },
    background: { enum: ['none', 'simple', 'detailed', null] },
    complexity: { type: 'integer', description: '1 very simple to 5 very complex' },
    photo_quality: { enum: ['good', 'ok', 'poor'] },
    ip_risk: { enum: RISK, description: 'Copyrighted characters, brand logos or a famous real person' },
    copy_risk: { enum: RISK, description: 'Looks like a finished artwork by another artist that may be copied exactly' },
    policy_flag: { enum: ['clear', 'review', 'blocked'], description: 'blocked: nudity, sexual content, minors in suggestive content, hate symbols, gore' },
    risk_reason: { ...nullableText, description: 'Short reason when any risk is above none or policy is not clear' },
    suggested_tier: { enum: ['basic', 'standard', 'premium'] },
    suggested_days: { type: ['integer', 'null'] },
    text_in_image: { ...nullableText, description: 'Any readable text in the image' },
    ai_made_signs: { type: 'boolean', description: 'True if the reference itself looks AI-generated' },
    notes: { type: 'string', description: 'Short notes for the artist' },
    plain_reading: { type: 'string', description: 'One or two short sentences for the client, in the client language, describing what you see. No prices.' },
  },
};

const riskLevel = z.enum(['none', 'low', 'medium', 'high']).catch('medium');
export const designReadingSchema = z.object({
  art_type: z.string().trim().max(80).nullable().catch(null),
  style: z.string().trim().max(120).nullable().catch(null),
  subjects: z.array(z.string().trim().max(80)).max(12).catch([]),
  subject_count: z.coerce.number().int().min(0).max(50).catch(1),
  framing: z.enum(['headshot', 'half_body', 'full_body']).nullable().catch(null),
  background: z.enum(['none', 'simple', 'detailed']).nullable().catch(null),
  complexity: z.coerce.number().int().min(1).max(5).catch(3),
  photo_quality: z.enum(['good', 'ok', 'poor']).catch('ok'),
  // When the model gives an unknown value, assume risk so a human looks.
  ip_risk: riskLevel,
  copy_risk: riskLevel,
  policy_flag: z.enum(['clear', 'review', 'blocked']).catch('review'),
  risk_reason: z.string().trim().max(300).nullable().catch(null),
  suggested_tier: z.enum(['basic', 'standard', 'premium']).catch('standard'),
  suggested_days: z.coerce.number().int().min(1).max(120).nullable().catch(null),
  text_in_image: z.string().trim().max(300).nullable().catch(null),
  ai_made_signs: z.boolean().catch(false),
  notes: z.string().trim().max(600).catch(''),
  plain_reading: z.string().trim().min(1).transform((text) => text.slice(0, 400)),
});
export type DesignReading = z.infer<typeof designReadingSchema>;

const PAYMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['looks_like_payment', 'amount', 'currency', 'date', 'reference', 'payer_name'],
  properties: {
    looks_like_payment: { type: 'boolean' },
    amount: { type: ['number', 'null'] },
    currency: { ...nullableText, description: '3 letter code such as PKR or USD' },
    date: { ...nullableText, description: 'YYYY-MM-DD' },
    reference: nullableText,
    payer_name: nullableText,
  },
};

export const paymentReadingSchema = z.object({
  looks_like_payment: z.boolean().catch(false),
  amount: z.coerce.number().nonnegative().nullable().catch(null),
  currency: z.string().trim().toUpperCase().length(3).nullable().catch(null),
  date: z.iso.date().nullable().catch(null),
  reference: z.string().trim().max(120).nullable().catch(null),
  payer_name: z.string().trim().max(120).nullable().catch(null),
});
export type PaymentReading = z.infer<typeof paymentReadingSchema>;

export interface ImageInput {
  mime_type: string;
  data: Buffer;
}
export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

@Injectable()
export class AiService {
  constructor(private readonly prisma: PrismaService) {}

  async config() {
    return this.prisma.aiConfig.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
  }

  /** True when the chosen provider has a saved key. */
  isReady(row: { enabled: boolean; provider: string; key_encrypted: string | null; gemini_key_encrypted: string | null; groq_key_encrypted: string | null }) {
    return row.enabled && Boolean(this.keyFor(row, row.provider));
  }

  /** True when the chosen provider has a key, even if the bot is switched off. */
  hasKey(row: { provider: string; key_encrypted: string | null; gemini_key_encrypted: string | null; groq_key_encrypted: string | null }) {
    return Boolean(this.keyFor(row, row.provider));
  }

  private keyFor(row: { key_encrypted: string | null; gemini_key_encrypted: string | null; groq_key_encrypted: string | null }, provider: string) {
    if (provider === 'gemini') return row.gemini_key_encrypted;
    if (provider === 'groq') return row.groq_key_encrypted;
    return row.key_encrypted;
  }

  async status() {
    const row = await this.config();
    return {
      provider: row.provider as AiProvider,
      enabled: row.enabled,
      claude_model: row.model,
      gemini_model: row.gemini_model,
      groq_model: row.groq_model,
      groq_vision_model: row.groq_vision_model,
      brand_name: row.brand_name,
      has_claude_key: Boolean(row.key_encrypted),
      has_gemini_key: Boolean(row.gemini_key_encrypted),
      has_groq_key: Boolean(row.groq_key_encrypted),
      last_ok_at: row.last_ok_at,
      last_error: row.last_error,
    };
  }

  async save(input: AiSettingsInput) {
    const current = await this.config();
    const key_encrypted = input.claude_key ? encryptJson(input.claude_key) : current.key_encrypted;
    const gemini_key_encrypted = input.gemini_key ? encryptJson(input.gemini_key) : current.gemini_key_encrypted;
    const groq_key_encrypted = input.groq_key ? encryptJson(input.groq_key) : current.groq_key_encrypted;
    const activeKey = this.keyFor({ key_encrypted, gemini_key_encrypted, groq_key_encrypted }, input.provider);
    if (input.enabled && !activeKey) throw new BadRequestException('Add the API key first.');
    await this.prisma.aiConfig.update({
      where: { id: 1 },
      data: {
        provider: input.provider,
        enabled: input.enabled,
        model: input.claude_model,
        gemini_model: input.gemini_model,
        groq_model: input.groq_model,
        groq_vision_model: input.groq_vision_model,
        brand_name: input.brand_name,
        key_encrypted,
        gemini_key_encrypted,
        groq_key_encrypted,
        last_error: null,
      },
    });
    return this.status();
  }

  private claude(row: Awaited<ReturnType<AiService['config']>>) {
    if (!row.key_encrypted) throw new BadRequestException('Add the Claude API key first.');
    return new Anthropic({ apiKey: decryptJson<string>(row.key_encrypted), maxRetries: 1, timeout: 45_000 });
  }

  private async callClaude(row: Awaited<ReturnType<AiService['config']>>, system: string, messages: ChatTurn[], schema: Record<string, unknown> = OUTPUT_SCHEMA) {
    const response = await this.claude(row).messages.create({
      model: row.model,
      max_tokens: 700,
      system,
      messages,
      output_config: { format: { type: 'json_schema', schema } },
    });
    return response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
  }

  private async geminiRequest(row: Awaited<ReturnType<AiService['config']>>, body: unknown) {
    if (!row.gemini_key_encrypted) throw new BadRequestException('Add the Gemini API key first.');
    let response: Response;
    try {
      response = await fetch(`${GEMINI_BASE}/v1beta/models/${encodeURIComponent(row.gemini_model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': decryptJson<string>(row.gemini_key_encrypted) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
    } catch {
      throw new ProviderError('Gemini could not be reached.');
    }
    const data = (await response.json().catch(() => ({}))) as GeminiResponse;
    return { status: response.status, data };
  }

  private geminiError(status: number, data: GeminiResponse) {
    const message = data.error?.message ?? '';
    if (status === 429) return new ProviderError('Gemini free limit reached. Try again later.');
    if (/api key/i.test(message) || status === 401 || status === 403) return new ProviderError('The Gemini API key was rejected.');
    if (status === 404) return new ProviderError('This Gemini model was not found.');
    return new ProviderError(message.slice(0, 200) || 'Gemini could not answer.');
  }

  private async callGemini(row: Awaited<ReturnType<AiService['config']>>, system: string, messages: ChatTurn[], schema: Record<string, unknown> = OUTPUT_SCHEMA) {
    const contents = messages.map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    }));
    const request = (instruction: string, generationConfig: Record<string, unknown>) => ({
      systemInstruction: { parts: [{ text: instruction }] },
      contents,
      generationConfig: { maxOutputTokens: 1500, responseMimeType: 'application/json', ...generationConfig },
    });
    const written = () => this.geminiRequest(row, request(`${system}\n\nReturn only JSON matching this schema:\n${JSON.stringify(schema)}`, {}));
    // Phase 13: other schemas (the order reader) use the written form.
    let result = schema === OUTPUT_SCHEMA ? await this.geminiRequest(row, request(system, { responseJsonSchema: GEMINI_SCHEMA })) : await written();
    // Some models refuse a schema. They can still follow it as written instructions.
    if (schema === OUTPUT_SCHEMA && result.status === 400 && !/api key/i.test(result.data.error?.message ?? '')) {
      result = await written();
    }
    if (result.status !== 200) throw this.geminiError(result.status, result.data);
    const text = (result.data.candidates?.[0]?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    if (!text) throw new ProviderError('Gemini returned no answer.');
    return text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
  }

  private async groqRequest(row: Awaited<ReturnType<AiService['config']>>, body: Record<string, unknown>, model = row.groq_model) {
    if (!row.groq_key_encrypted) throw new BadRequestException('Add the Groq API key first.');
    let response: Response;
    try {
      response = await fetch(`${GROQ_BASE}/openai/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${decryptJson<string>(row.groq_key_encrypted)}` },
        body: JSON.stringify({ model, ...body }),
        signal: AbortSignal.timeout(45_000),
      });
    } catch {
      throw new ProviderError('Groq could not be reached.');
    }
    const data = (await response.json().catch(() => ({}))) as GroqResponse;
    return { status: response.status, data };
  }

  private async callGroq(row: Awaited<ReturnType<AiService['config']>>, system: string, messages: ChatTurn[], schema: Record<string, unknown> = OUTPUT_SCHEMA) {
    const chat = [{ role: 'system', content: system }, ...messages];
    const base = { messages: chat, max_completion_tokens: 2000, temperature: 0.4 };
    let result = await this.groqRequest(row, {
      ...base,
      response_format: { type: 'json_schema', json_schema: { name: schema === OUTPUT_SCHEMA ? 'bot_reply' : 'reading', strict: true, schema } },
    });
    // Models without schema support still return JSON in JSON mode.
    if (result.status === 400 && !/api key/i.test(result.data.error?.message ?? '')) {
      result = await this.groqRequest(row, {
        ...base,
        messages: [{ role: 'system', content: `${system}\n\nReturn only JSON matching this schema:\n${JSON.stringify(schema)}` }, ...messages],
        response_format: { type: 'json_object' },
      });
    }
    return groqText(result.status, result.data);
  }

  /** Reads one reference image. The model only describes; the code decides what happens next. */
  async analyseImage(image: ImageInput, context: string): Promise<DesignReading> {
    const row = await this.config();
    const instruction = [
      `You are the design analyst for ${row.brand_name}, a studio of hand-made commissioned artwork.`,
      'Look at the reference image a client sent and fill every field.',
      'ip_risk: medium or high for copyrighted characters, brand logos, or a famous real person.',
      'copy_risk: medium or high when the image is a finished artwork by another artist that the client may want copied.',
      'policy_flag: blocked for nudity, sexual content, minors in any suggestive pose, hate symbols or gore; review when unsure.',
      'An ordinary family photo of private people has ip_risk none.',
      'plain_reading must be short, friendly and in the language the client uses. Never mention prices.',
      context,
    ].join('\n');
    let lastError = 'Invalid reading';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const text =
        row.provider === 'groq' ? await this.visionGroq(row, image, instruction)
        : row.provider === 'gemini' ? await this.visionGemini(row, image, instruction)
        : await this.visionClaude(row, image, instruction);
      try {
        const reading = designReadingSchema.parse(JSON.parse(text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()));
        await this.prisma.aiConfig.update({ where: { id: 1 }, data: { last_ok_at: new Date(), last_error: null } });
        return reading;
      } catch (error) {
        lastError = error instanceof Error ? error.message.slice(0, 200) : lastError;
      }
    }
    throw new Error(`The image reading was not valid JSON: ${lastError}`);
  }

  private async visionClaude(row: Awaited<ReturnType<AiService['config']>>, image: ImageInput, instruction: string, schema: Record<string, unknown> = DESIGN_SCHEMA) {
    const response = await this.claude(row).messages.create({
      model: row.model,
      max_tokens: 1200,
      system: instruction,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: image.mime_type as 'image/jpeg', data: image.data.toString('base64') } },
            { type: 'text', text: 'Read this reference image.' },
          ],
        },
      ],
      output_config: { format: { type: 'json_schema', schema } },
    });
    return response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
  }

  private async visionGemini(row: Awaited<ReturnType<AiService['config']>>, image: ImageInput, instruction: string, schema: Record<string, unknown> = DESIGN_SCHEMA) {
    const request = (system: string, generationConfig: Record<string, unknown>) => ({
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: 'user',
          parts: [{ inline_data: { mime_type: image.mime_type, data: image.data.toString('base64') } }, { text: 'Read this reference image.' }],
        },
      ],
      generationConfig: { maxOutputTokens: 2000, responseMimeType: 'application/json', ...generationConfig },
    });
    // Gemini documents a smaller schema dialect, so the written schema is used here.
    const result = await this.geminiRequest(row, request(`${instruction}\n\nReturn only JSON matching this schema:\n${JSON.stringify(schema)}`, {}));
    if (result.status !== 200) throw this.geminiError(result.status, result.data);
    const text = (result.data.candidates?.[0]?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    if (!text) throw new ProviderError('Gemini returned no answer.');
    return text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
  }

  private async visionGroq(row: Awaited<ReturnType<AiService['config']>>, image: ImageInput, instruction: string, schema: Record<string, unknown> = DESIGN_SCHEMA) {
    const body = {
      messages: [
        { role: 'system', content: `${instruction}\n\nReturn only JSON matching this schema:\n${JSON.stringify(schema)}` },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Read this reference image.' },
            { type: 'image_url', image_url: { url: `data:${image.mime_type};base64,${image.data.toString('base64')}` } },
          ],
        },
      ],
      max_completion_tokens: 2000,
      temperature: 0.2,
      response_format: { type: 'json_object' },
    };
    let result = await this.groqRequest(row, { ...body, reasoning_effort: 'none' }, row.groq_vision_model);
    // Not every vision model accepts reasoning_effort. Try once without it.
    if (result.status === 400 && /reasoning/i.test(result.data.error?.message ?? '')) {
      result = await this.groqRequest(row, body, row.groq_vision_model);
    }
    if (result.status === 413) throw new ProviderError('This image is too large for Groq. Ask the client for a smaller photo.');
    return groqText(result.status, result.data);
  }

  /** Reads amount, date and reference from a payment screenshot. A person still decides. */
  async readPaymentProof(image: ImageInput): Promise<PaymentReading> {
    const row = await this.config();
    const instruction = [
      'You read payment screenshots (bank transfer, Easypaisa, JazzCash, PayPal, crypto) for a studio.',
      'Copy what the screenshot shows. Use null when a value is not visible. Never guess.',
      'date must be YYYY-MM-DD. amount is a number without commas. reference is the transaction or receipt ID.',
    ].join('\n');
    const text =
      row.provider === 'groq' ? await this.visionGroq(row, image, instruction, PAYMENT_SCHEMA)
      : row.provider === 'gemini' ? await this.visionGemini(row, image, instruction, PAYMENT_SCHEMA)
      : await this.visionClaude(row, image, instruction, PAYMENT_SCHEMA);
    return paymentReadingSchema.parse(JSON.parse(text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()));
  }

  async test() {
    const row = await this.config();
    try {
      let model = row.model;
      if (row.provider === 'groq') {
        model = row.groq_model;
        await this.callGroq(row, 'Reply with a short greeting in the "reply" field. Use null for every other value.', [{ role: 'user', content: 'Hello' }]);
      } else if (row.provider === 'gemini') {
        model = row.gemini_model;
        await this.callGemini(row, 'Reply with a short greeting in the "reply" field. Use null for every other value.', [{ role: 'user', content: 'Hello' }]);
      } else {
        await this.claude(row).messages.create({ model: row.model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] });
      }
      await this.prisma.aiConfig.update({ where: { id: 1 }, data: { last_ok_at: new Date(), last_error: null } });
      return { ok: true, model };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      const message = friendlyError(error);
      await this.prisma.aiConfig.update({ where: { id: 1 }, data: { last_error: message } });
      throw new BadRequestException(message);
    }
  }

  /** The AI writes text and extracts fields only. One retry on invalid JSON. */
  async reply(system: string, turns: ChatTurn[], correction?: string): Promise<BotOutput> {
    const row = await this.config();
    const messages: ChatTurn[] = correction
      ? [...turns, { role: 'user', content: `System check: ${correction} Write the reply again.` }]
      : turns;
    let lastError = 'Invalid reply';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const text =
        row.provider === 'groq' ? await this.callGroq(row, system, messages)
        : row.provider === 'gemini' ? await this.callGemini(row, system, messages)
        : await this.callClaude(row, system, messages);
      try {
        const parsed = botOutputSchema.parse(JSON.parse(text));
        await this.prisma.aiConfig.update({ where: { id: 1 }, data: { last_ok_at: new Date(), last_error: null } });
        return parsed;
      } catch (error) {
        lastError = error instanceof Error ? error.message.slice(0, 200) : lastError;
      }
    }
    throw new Error(`The AI returned invalid JSON: ${lastError}`);
  }

  /** Phase 13: reads structured facts from a chat (the order reader). One retry on invalid JSON. */
  async read<T>(system: string, turns: ChatTurn[], schema: Record<string, unknown>, parse: (value: unknown) => T): Promise<T> {
    const row = await this.config();
    let lastError = 'Invalid reading';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const text =
        row.provider === 'groq' ? await this.callGroq(row, system, turns, schema)
        : row.provider === 'gemini' ? await this.callGemini(row, system, turns, schema)
        : await this.callClaude(row, system, turns, schema);
      try {
        return parse(JSON.parse(text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()));
      } catch (error) {
        lastError = error instanceof Error ? error.message.slice(0, 200) : lastError;
      }
    }
    throw new Error(`The AI returned an invalid reading: ${lastError}`);
  }

  async recordFailure(error: unknown) {
    await this.prisma.aiConfig.updateMany({ where: { id: 1 }, data: { last_error: friendlyError(error) } });
  }
}

function groqText(status: number, data: GroqResponse) {
  if (status !== 200) {
    const message = data.error?.message ?? '';
    if (status === 429) throw new ProviderError('Groq free limit reached. Try again later.');
    if (status === 401 || /api key/i.test(message)) throw new ProviderError('The Groq API key was rejected.');
    if (status === 404 || /model/i.test(message)) throw new ProviderError(`Groq: ${message.slice(0, 160) || 'model not found'}`);
    throw new ProviderError(message.slice(0, 200) || 'Groq could not answer.');
  }
  const text = data.choices?.[0]?.message?.content ?? '';
  if (!text) throw new ProviderError('Groq returned no answer.');
  return text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
}

export function friendlyError(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (error instanceof Anthropic.AuthenticationError) return 'The Claude API key was rejected.';
  if (error instanceof Anthropic.NotFoundError) return 'This Claude model was not found.';
  if (error instanceof Anthropic.RateLimitError) return 'Claude rate limit or credit limit reached.';
  if (error instanceof Anthropic.APIError) return error.message.slice(0, 200);
  return error instanceof Error ? error.message.slice(0, 200) : 'Claude could not be reached.';
}
