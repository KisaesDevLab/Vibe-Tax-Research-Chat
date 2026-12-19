// ANTHROPIC_KILL_SWITCH stops every call that sends content to an outside AI
// service: Claude, and the embeddings provider.
export function killSwitchOn(): boolean {
  const v = (process.env.ANTHROPIC_KILL_SWITCH ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on';
}
