// Admin → Settings → License. A key is optional in this version and only shows
// the firm's name. The server checks the key and never sends it back.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useAppConfig } from '../../lib/app-config';
import { describeError } from '../../lib/error-text';

interface License {
  firm_name: string | null;
  key_id: string | null;
  saved: { key_id: string; problem: string | null } | null;
  file: { key_id: string | null; problem: string | null } | null;
}

// The server says in a sentence why it refused a key.
function whyNot(err: unknown): string {
  const body = err instanceof ApiError ? (err.body as { message?: unknown } | null) : null;
  return typeof body?.message === 'string' ? body.message : describeError(err);
}

export function LicenseSection() {
  const { config } = useAppConfig();
  // Not even asked for until this version can show the name.
  return config.license_enabled ? <LicenseForm /> : null;
}

function LicenseForm() {
  const qc = useQueryClient();
  const queryKey = ['admin', 'license'];
  const { data, error } = useQuery<License>({
    queryKey,
    queryFn: () => api('/api/admin/license'),
  });
  const [key, setKey] = useState('');
  const [fileError, setFileError] = useState('');

  const change = useMutation({
    mutationFn: (newKey: string | null) =>
      api<License>(
        '/api/admin/license',
        newKey === null
          ? { method: 'DELETE' }
          : { method: 'PUT', body: JSON.stringify({ key: newKey }) },
      ),
    onSuccess: (license) => {
      setKey('');
      qc.setQueryData(queryKey, license);
      void qc.invalidateQueries({ queryKey: ['license'] });
    },
  });

  const choose = async (file: File | undefined) => {
    if (!file) return;
    change.reset();
    setFileError('');
    if (file.size > 20_000) {
      setFileError('This file is too large to be a license key.');
      return;
    }
    try {
      setKey((await file.text()).trim());
    } catch {
      setFileError('This file could not be read.');
    }
  };
  const remove = () => {
    const then =
      data?.file && !data.file.problem
        ? 'The key file on the server is used instead.'
        : 'Your firm’s name no longer shows in the menu.';
    if (window.confirm(`Remove the license key? ${then} Nothing else changes.`)) {
      change.mutate(null);
    }
  };

  return (
    <section className="border border-ink/10 rounded p-6 bg-white max-w-2xl mt-6">
      <h2 className="font-display text-xl mb-2">License</h2>
      <p className="text-sm text-ink/60 mb-4">
        A license key is optional in this version: it only shows your firm’s name at the foot of the
        menu. No feature depends on it.
      </p>
      {error && <div className="text-oxblood text-sm">{describeError(error)}</div>}
      {data && (
        <>
          {data.firm_name ? (
            <div className="text-sm mb-3 break-words">
              Licensed to <strong>{data.firm_name}</strong>
              <div className="text-xs text-ink/60">Key ID {data.key_id}</div>
            </div>
          ) : (
            <div className="text-sm mb-3">No license key in use.</div>
          )}
          {data.saved?.problem && (
            <p className="text-sm text-ink/60 mb-3">
              The saved key {data.saved.key_id} is not used. {data.saved.problem}
            </p>
          )}
          {data.file && (
            <p className="text-sm text-ink/60 mb-3">
              {data.file.problem
                ? `A key file on the server is not used. ${data.file.problem}`
                : `A key file on the server holds key ${data.file.key_id}. The newest key is used.`}
            </p>
          )}
          <label className="block text-sm mb-3">
            <span className="block mb-1">License key</span>
            <textarea
              value={key}
              onChange={(e) => setKey(e.target.value)}
              rows={4}
              spellCheck={false}
              autoComplete="off"
              placeholder="VMF1.…"
              className="w-full px-3 py-2 border border-ink/20 rounded font-mono text-sm"
            />
          </label>
          <label className="block text-sm mb-4">
            <span className="block mb-1">Or choose the .vibekey file</span>
            <input
              type="file"
              accept=".vibekey,.vmf,.txt"
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                e.target.value = '';
              }}
              className="block w-full text-sm"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => change.mutate(key)}
              disabled={!key.trim() || change.isPending}
              className="px-3 py-2 bg-ink text-paper rounded text-sm disabled:opacity-50"
            >
              Save key
            </button>
            {data.saved && (
              <button
                type="button"
                onClick={remove}
                disabled={change.isPending}
                className="px-3 py-2 border border-ink/20 rounded text-sm"
              >
                Remove key
              </button>
            )}
          </div>
          {change.isSuccess && (
            <div role="status" className="text-moss text-sm mt-2">
              {change.variables === null ? 'License key removed.' : 'License key saved.'}
            </div>
          )}
          {(fileError || change.error) && (
            <div role="alert" className="text-oxblood text-sm mt-2">
              {fileError || whyNot(change.error)}
            </div>
          )}
        </>
      )}
    </section>
  );
}
