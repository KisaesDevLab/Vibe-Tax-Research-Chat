/**
 * What this version of Vibe Tax Research knows about license keys. THE place to add the
 * production signing key: a change here is a change to the program, and no
 * environment variable, setting or file can add a key that signs licenses.
 */
export interface ShippedLicensing {
  /** Who may sign a license key: its name (`kid`) and its Ed25519 public key as base64url. */
  keys: Readonly<Record<string, string>>;
  /** The signed list of cancelled keys (VMFR1 text), or null. */
  revocations: string | null;
}

export const SHIPPED_LICENSING: ShippedLicensing = {
  // Empty until the production signing key exists. Until then the app has no
  // License section, no "Licensed to", no license endpoints, and reads no key file.
  keys: {},
  revocations: null,
};
