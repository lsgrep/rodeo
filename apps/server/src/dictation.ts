import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const audio = z.object({
  format: z.enum(['mp4', 'webm', 'ogg']),
  data: z.string().min(4).max(8 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

const PROMPT = 'Software development dictation in Rodeo. Terms include Codex, Claude Code, Antigravity, GitHub, worktrees, pipelines, API, CLI, iOS, TypeScript and Swift.';

// Accept only bounded audio from the same authenticated clients as Live. Never persist the recording.
export function registerDictation(app: FastifyInstance, readKey: () => Promise<string>, request: typeof fetch) {
  app.post('/api/dictation', { bodyLimit: 8 * 1024 * 1024 + 128 }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = audio.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid dictation audio.' });
    const { data, format } = parsed.data;
    const bytes = Buffer.from(data, 'base64');
    const signature = { mp4: '66747970', webm: '1a45dfa3', ogg: '4f676753' }[format];
    const start = format === 'mp4' ? 4 : 0;
    if (bytes.toString('hex', start, start + 4) !== signature || bytes.toString('base64') !== data) {
      return reply.code(400).send({ error: 'Unsupported or empty recording.' });
    }
    const key = await readKey();
    if (!key) return reply.code(503).send({ error: 'Configure the OpenAI key for Live on your Rodeo host first.' });
    const body = new FormData();
    body.set('model', 'gpt-transcribe');
    body.set('file', new Blob([bytes], { type: 'audio/' + format }), 'prompt.' + format);
    body.set('prompt', PROMPT);
    try {
      const result = await request('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key }, body,
        signal: AbortSignal.timeout(45000), redirect: 'error',
      });
      if (!result.ok) {
        const error = result.status === 429 ? 'Check your OpenAI quota and rate limits.'
          : [401, 403, 404].includes(result.status) ? 'Check GPT-Transcribe access on the Rodeo host.'
          : 'Could not transcribe this recording. Try again.';
        return reply.code(502).send({ error });
      }
      const { text } = z.object({ text: z.string().trim() }).parse(await result.json());
      if (!text) return reply.code(422).send({ error: 'No speech detected. Try again.' });
      return { text };
    } catch {
      return reply.code(502).send({ error: 'Transcription failed. Check your connection and try again.' });
    }
  });
}
