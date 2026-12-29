import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { api, ApiError } = vi.hoisted(() => ({
  api: vi.fn(),
  ApiError: class extends Error {
    constructor(
      public status: number,
      public body: { error: string; message?: string },
    ) {
      super(body.error);
    }
  },
}));
vi.mock('../lib/api', () => ({ api, ApiError }));

import { LicenseSection } from '../pages/admin/LicenseSection';
import { LicensedTo } from './LicensedTo';

const NONE = { firm_name: null, key_id: null, saved: null, file: null };
const SAVED = {
  firm_name: 'Example CPA LLC',
  key_id: 'VMF-TEST-0001',
  saved: { key_id: 'VMF-TEST-0001', problem: null },
  file: null,
};
let config: Record<string, unknown>;
let license: typeof NONE | typeof SAVED;
let refuse: Error | null;

beforeEach(() => {
  config = { planning_enabled: false, chat_masking_enabled: false, license_enabled: true };
  license = NONE;
  refuse = null;
  api.mockReset();
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/api/config') return config;
    if (refuse) throw refuse;
    if (init?.method === 'PUT') license = SAVED;
    if (init?.method === 'DELETE') license = NONE;
    return path === '/api/license' ? { firm_name: license.firm_name } : license;
  });
});

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <LicenseSection />
      <footer>
        <LicensedTo />
      </footer>
    </QueryClientProvider>,
  );
}
const asked = () => api.mock.calls.map(([path]) => path as string);

describe('Licensed to', () => {
  it('shows nothing and asks for nothing until the version can show a name', async () => {
    config = { planning_enabled: false, chat_masking_enabled: false };
    const { container } = show();
    await waitFor(() => expect(asked()).toContain('/api/config'));
    await new Promise((r) => setTimeout(r, 20));
    expect(new Set(asked())).toEqual(new Set(['/api/config']));
    expect(container).toHaveTextContent(/^$/);
  });

  it('says a key is optional, then shows the name after saving and drops it after removing', async () => {
    show();
    expect(await screen.findByText('No license key in use.')).toBeInTheDocument();
    expect(
      screen.getByText(/A license key is optional in this version.*No feature depends on it\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeEmptyDOMElement();

    fireEvent.change(screen.getByLabelText('License key'), { target: { value: 'VMF1.a.b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() =>
      expect(screen.getByRole('contentinfo')).toHaveTextContent('Licensed to Example CPA LLC'),
    );
    expect(screen.getByLabelText('License key')).toHaveValue('');

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
    await waitFor(() => expect(screen.getByRole('contentinfo')).toBeEmptyDOMElement());
  });

  it('reads a .vibekey file into the field, and shows why a key was refused', async () => {
    show();
    const file = new File(['VMF1.c.d\n'], 'firm.vibekey');
    file.text = async () => 'VMF1.c.d\n';
    fireEvent.change(await screen.findByLabelText('Or choose the .vibekey file'), {
      target: { files: [file] },
    });
    await waitFor(() => expect(screen.getByLabelText('License key')).toHaveValue('VMF1.c.d'));
    refuse = new ApiError(400, { error: 'license_key_refused', message: 'This key was canceled.' });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This key was canceled.');
  });

  it('a failed request only means no name', async () => {
    refuse = new ApiError(500, { error: 'internal_error' });
    show();
    await waitFor(() => expect(asked()).toContain('/api/license'));
    expect(screen.getByRole('contentinfo')).toBeEmptyDOMElement();
  });
});
