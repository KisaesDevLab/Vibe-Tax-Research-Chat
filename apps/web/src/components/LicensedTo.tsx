// "Licensed to <firm name>" at the foot of the menu, from the firm's optional
// license key (Admin → Settings → License). No key, or any failure: nothing.
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAppConfig } from '../lib/app-config';

export function LicensedTo() {
  const { config } = useAppConfig();
  const { data } = useQuery<{ firm_name: string | null }>({
    queryKey: ['license'],
    queryFn: () => api('/api/license'),
    enabled: config.license_enabled === true,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  if (!data?.firm_name) return null;
  return <div className="break-words text-ink/50">Licensed to {data.firm_name}</div>;
}
