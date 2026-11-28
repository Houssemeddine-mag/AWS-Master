// Diagnostic: probe every free model in OpenCode's "opencode" section.
// This is live and quota-dependent, so it is not part of the default test suite.
import { loadConfig } from '../server/config.js';
import { listZenModels } from '../server/zen.js';
import { chatWithTools } from '../server/model.js';

const cfg = loadConfig();
const models = (await listZenModels(cfg))
  .filter(model => model.section === 'opencode' && model.free && model.tools);

console.log(`[models] probing ${models.length} free opencode model(s)`);

const working = [];
const unavailable = [];

for (const entry of models) {
  const attemptConfig = {
    ...cfg,
    model: { ...cfg.model, model: entry.id, fallbackModels: [entry.id], provider: 'opencode-zen' }
  };
  try {
    const reply = await chatWithTools(attemptConfig, {
      messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
      tools: [],
      logger: () => {}
    });
    working.push(entry.id);
    console.log(`[models] OK      ${entry.id} → ${String(reply).slice(0, 40)}`);
  } catch (err) {
    unavailable.push(entry.id);
    console.log(`[models] FAIL    ${entry.id} → ${String(err.message).slice(0, 100)}`);
  }
}

console.log(`[models] summary: ${working.length} available, ${unavailable.length} unavailable`);
if (working.length) console.log(`[models] available: ${working.join(', ')}`);
