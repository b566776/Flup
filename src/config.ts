import 'dotenv/config';

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  botName: process.env.BOT_NAME || 'Flup',
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
    visionModel: process.env.LLM_VISION_MODEL || process.env.LLM_MODEL || 'gpt-4o-mini',
    transcribeModel: process.env.TRANSCRIBE_MODEL || 'whisper-1',
  },
  minRuleScore: num(process.env.MIN_RULE_SCORE, 2),
  mcp: {
    port: num(process.env.MCP_PORT, 3333),
    token: process.env.MCP_TOKEN || '',
  },
  authDir: process.env.AUTH_DIR || './data/auth',
  dbFile: process.env.DB_FILE || './data/db.json',
};
