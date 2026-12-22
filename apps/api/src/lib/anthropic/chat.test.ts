import { describe, it, expect } from 'vitest';
import { buildSystemPrompt } from './chat.js';
import { QUESTION_MODE_INSTRUCTION } from './question-mode.js';
import { WEB_ALLOWLIST, WEB_ALLOWLIST_JURISDICTIONS } from '@vibe/shared';

// These two rules are the whole reason the 50-state allowlist expansion is safe.
// Without them the model cannot tell an out-of-scope source from a broken tool,
// and a zero-result search degrades into a memory answer whose self-flagged
// citations are indistinguishable from verified ones.
describe('buildSystemPrompt — question mode', () => {
  it('is absent unless the chat flag is on', () => {
    expect(buildSystemPrompt({})).not.toMatch(/Question mode/);
    expect(buildSystemPrompt({ question_mode: false })).not.toMatch(/Question mode/);
  });

  it('quotes the operator instruction verbatim and names the three states', () => {
    const prompt = buildSystemPrompt({ question_mode: true });
    expect(prompt).toContain(QUESTION_MODE_INSTRUCTION);
    expect(prompt).toMatch(/ask exactly ONE\s+question/i);
    expect(prompt).toMatch(/95% confidence/);
    for (const state of ['Interviewing', 'Ready', 'Proceeding']) {
      expect(prompt).toContain(state);
    }
    expect(prompt).toMatch(/tagged "clarify"/);
    // The interview rules come last so "before you do any work" is the final word.
    expect(prompt.trim().endsWith('above it.')).toBe(true);
  });
});

describe('buildSystemPrompt — web grounding', () => {
  const prompt = buildSystemPrompt({ firm_name: 'Acme CPA' });

  it('tells the model exactly which sources it can reach', () => {
    for (const entry of WEB_ALLOWLIST.filter((e) => e.scope === 'federal')) {
      expect(prompt).toContain(entry.domain);
    }
    expect(prompt).toContain(String(WEB_ALLOWLIST_JURISDICTIONS.length));
  });

  it('names the categories that are never reachable', () => {
    // Distinguishing "out of scope" from "absent" is what stops the model
    // reporting a tool malfunction it cannot actually observe.
    for (const absent of ['CCH', 'Checkpoint', 'Westlaw', 'municipal', 'non-U.S.']) {
      expect(prompt).toContain(absent);
    }
  });

  it('forbids claiming a tool is rate-limited or unavailable', () => {
    expect(prompt).toMatch(/Never tell the user a tool is rate-limited/i);
  });

  it('forbids answering from memory with citations flagged for verification', () => {
    expect(prompt).toMatch(/Do NOT fall back to reciting statutes/i);
    expect(prompt).toMatch(/An unverified citation is not a citation/i);
  });

  it('tells the model to report an exhausted budget rather than close the gap', () => {
    // \s+ because the prompt is hard-wrapped — the phrase spans a line break.
    expect(prompt).toMatch(/do not close the\s+gap from memory/i);
  });

  it('still carries the pre-existing citation and sidecar contract', () => {
    // Guard against a future edit dropping these while rewriting the section.
    expect(prompt).toContain('[CITATION NEEDED — search: <query>]');
    expect(prompt).toContain('verified_this_turn');
    expect(prompt).toContain('compliance-ssts-circular230');
  });
});

describe('buildSystemPrompt — where to get a file', () => {
  it('names the Planning module only when the firm has it', () => {
    expect(buildSystemPrompt({ planning_enabled: true })).toContain('Planning module');
    expect(buildSystemPrompt({})).not.toContain('Planning');
    expect(buildSystemPrompt({})).toContain('Download PDF');
  });
});
