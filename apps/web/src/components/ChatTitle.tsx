// The chat's title in the header, with rename and delete for its owner.
import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ChatDTO } from '@vibe/shared';
import { api } from '../lib/api';
import { describeError } from '../lib/error-text';

export function ChatTitle({
  chat,
  editable,
  children,
}: {
  chat: ChatDTO | undefined;
  /** The viewer owns this chat and may change it. */
  editable: boolean;
  children?: ReactNode;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<string | null>(null);

  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api(`/api/chats/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
    onSuccess: async (_r, { id }) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['chat', id] }),
        qc.invalidateQueries({ queryKey: ['chats'] }),
      ]);
      setDraft(null);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/chats/${id}`, { method: 'DELETE' }),
    onSuccess: (_r, id) => {
      navigate('/research');
      qc.removeQueries({ queryKey: ['chat', id] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
    },
  });
  const error = rename.error ?? remove.error;

  function onRename(e: FormEvent) {
    e.preventDefault();
    const title = draft?.trim();
    if (chat && title) rename.mutate({ id: chat.id, title });
  }

  if (chat && draft !== null) {
    return (
      <form onSubmit={onRename} className="flex-1 min-w-0 flex flex-wrap items-center gap-2">
        <input
          autoFocus
          value={draft}
          maxLength={200}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setDraft(null);
          }}
          aria-label="Chat name"
          className="flex-1 min-w-0 px-2 py-1 border border-ink/20 rounded text-sm bg-white"
        />
        <button
          type="submit"
          disabled={!draft.trim() || rename.isPending}
          className="text-xs px-2 py-1 bg-ink text-paper rounded disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          onClick={() => setDraft(null)}
          className="text-xs px-2 py-1 border border-ink/20 rounded"
        >
          Cancel
        </button>
        {error && <div className="w-full text-xs text-oxblood">{describeError(error)}</div>}
      </form>
    );
  }

  return (
    <div className="flex-1 min-w-0">
      <div className="flex items-baseline gap-3 min-w-0">
        <div className="font-display text-base md:text-lg truncate min-w-0">
          {chat?.title ?? 'Loading…'}
          {children}
        </div>
        {chat && editable && (
          <div className="shrink-0 flex gap-2 text-xs text-ink/50">
            <button
              type="button"
              onClick={() => {
                rename.reset();
                setDraft(chat.title);
              }}
              className="underline hover:text-ink"
            >
              Rename
            </button>
            <button
              type="button"
              disabled={remove.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `Delete “${chat.title}”?\n\nIts questions, answers and attached files are removed for good.`,
                  )
                )
                  remove.mutate(chat.id);
              }}
              className="underline hover:text-oxblood disabled:opacity-50"
            >
              {remove.isPending ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        )}
      </div>
      {error && <div className="text-xs text-oxblood">{describeError(error)}</div>}
    </div>
  );
}
