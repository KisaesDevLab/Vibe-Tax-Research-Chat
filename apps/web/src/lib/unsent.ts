// The question a send could not deliver because the session had ended. The page
// is replaced by the sign-in form, so the text waits here and returns to the
// same person's chat. Memory only: nothing typed about a client may outlive the
// tab, and nobody else may be shown it.
let unsent: { userId: string; chatId: string; text: string } | null = null;

export function keepUnsent(userId: string, chatId: string, text: string): void {
  unsent = { userId, chatId, text };
}

export function clearUnsent(): void {
  unsent = null;
}

/** The kept text if it belongs to this person and chat, otherwise ''. */
export function unsentFor(userId: string | undefined, chatId: string): string {
  return unsent && unsent.userId === userId && unsent.chatId === chatId ? unsent.text : '';
}
