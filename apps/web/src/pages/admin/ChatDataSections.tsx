// Settings that govern what happens to chat text: masking and retention.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { describeError } from '../../lib/error-text';

export function ChatMaskingSection() {
  const qc = useQueryClient();
  const { data } = useQuery<{ chat_masking_enabled?: boolean }>({
    queryKey: ['config'],
    queryFn: () => api('/api/config'),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api('/api/admin/settings/pii-strip-enabled', {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['config'] }),
  });
  const enabled = data?.chat_masking_enabled ?? false;
  return (
    <section className="border border-ink/10 rounded p-6 bg-white max-w-2xl mt-6">
      <h2 className="font-display text-xl mb-2">Mask identifiers in chats</h2>
      <p className="text-sm text-ink/60 mb-2">
        Replaces numbers that look like Social Security numbers, EINs and bank account numbers with
        a placeholder before a question is saved or sent to the AI. Text from attached files and
        earlier messages is masked when it is sent.
      </p>
      <p className="text-sm text-ink/60 mb-4">
        It matches number patterns only. Names, addresses, birth dates and unusually written numbers
        are not masked, and masked text in a saved question cannot be recovered. Staff should still
        leave out client identifiers.
      </p>
      <label className="flex items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={enabled}
          disabled={toggle.isPending || !data}
          onChange={(e) => toggle.mutate(e.target.checked)}
        />
        <span>{enabled ? 'Masking on' : 'Masking off'}</span>
      </label>
      {toggle.error && (
        <div className="text-oxblood text-sm mt-2">{describeError(toggle.error)}</div>
      )}
    </section>
  );
}

interface Retention {
  days: number | null;
  min: number;
  max: number;
}

export function ChatRetentionSection() {
  const qc = useQueryClient();
  const key = ['admin', 'settings', 'chat-retention'];
  const { data } = useQuery<Retention>({
    queryKey: key,
    queryFn: () => api('/api/admin/settings/chat-retention'),
  });
  const [draft, setDraft] = useState('');
  // Only a saved value fills the box: "off" arriving must not clear typing.
  useEffect(() => {
    if (data?.days) setDraft(String(data.days));
  }, [data?.days]);

  const save = useMutation({
    mutationFn: async (days: number | null) => {
      if (days !== null) {
        const { chats } = await api<{ chats: number }>(
          `/api/admin/settings/chat-retention/preview?days=${days}`,
        );
        const ok = window.confirm(
          `Delete chats that have not been used for ${days} days?\n\n` +
            `${chats} chat${chats === 1 ? '' : 's'} would be deleted in the next daily run, with ` +
            `the files attached to them. This cannot be undone.`,
        );
        if (!ok) return;
      }
      await api('/api/admin/settings/chat-retention', {
        method: 'PUT',
        body: JSON.stringify({ days }),
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const n = Number(draft);
  const valid = !!data && Number.isInteger(n) && n >= data.min && n <= data.max;
  return (
    <section className="border border-ink/10 rounded p-6 bg-white max-w-2xl mt-6">
      <h2 className="font-display text-xl mb-2">Chat retention</h2>
      <p className="text-sm text-ink/60 mb-4">
        Deletes chats nobody has used for the number of days you set, once a day, for every user.
        Chats opened from a plan and research archived to a client or the firm are kept. Backups
        made earlier still contain the deleted chats. Leave it off to keep chats for ever.
      </p>
      <div className="text-sm mb-3">
        {data
          ? data.days === null
            ? 'Off: chats are kept for ever.'
            : `On: chats unused for ${data.days} days are deleted.`
          : 'Loading…'}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="number"
          min={data?.min}
          max={data?.max}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Days without use before a chat is deleted"
          className="w-28 px-3 py-2 border border-ink/20 rounded font-mono text-sm"
        />
        <span className="text-sm text-ink/60">days</span>
        <button
          type="button"
          onClick={() => save.mutate(n)}
          disabled={!valid || save.isPending}
          className="px-3 py-2 bg-ink text-paper rounded text-sm disabled:opacity-50"
        >
          Save
        </button>
        {data?.days != null && (
          <button
            type="button"
            onClick={() => save.mutate(null)}
            disabled={save.isPending}
            className="px-3 py-2 border border-ink/20 rounded text-sm"
          >
            Turn off
          </button>
        )}
      </div>
      {data && draft !== '' && !valid && (
        <div className="text-xs text-ink/60 mt-2">
          Enter a whole number from {data.min} to {data.max}.
        </div>
      )}
      {save.error && <div className="text-oxblood text-sm mt-2">{describeError(save.error)}</div>}
    </section>
  );
}
