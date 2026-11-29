// Short-lived conversational memory. It only keeps what the user said, what
// the agent replied, and AWS-visible outcomes. The region is never stored here
// as a fallback: live console state remains the only region source.

export class ConversationMemory {
  constructor({ maxTurns = 20 } = {}) {
    this.maxTurns = Math.max(4, Number(maxTurns) || 20);
    this.turns = [];
    this.outcome = null;
  }

  add(role, text) {
    const content = String(text || '').trim();
    if (!content) return;
    this.turns.push({ role, text: content.slice(0, 4000), time: new Date().toISOString() });
    if (this.turns.length > this.maxTurns) this.turns.shift();
  }

  user(text) { this.add('user', text); }
  agent(text) { this.add('assistant', text); }

  // AWS-visible results are stored as short facts so follow-ups like "stop it"
  // or "do the same in S3" can resolve the resource from the earlier workflow.
  recordOutcome(text) {
    this.outcome = String(text || '').trim().slice(0, 1000);
  }

  view() {
    return this.turns.map(({ role, text }) => ({ role, text }));
  }

  clear() {
    this.turns = [];
    this.outcome = null;
  }
}
