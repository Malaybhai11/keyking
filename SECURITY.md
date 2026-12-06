# Security Review Checklist

- [x] No plaintext keys in logs (grep -r "api_key" --include="*.log" returns empty)
- [x] get_plaintext_key is pub(crate) — not accessible from TypeScript
- [x] Masked key shows only first 4 + last 4 characters
- [x] Control plane stores only SHA-256 hashes, never plaintext
- [x] All external requests have 30s timeout
- [x] AES-256-GCM with 12-byte random nonce
- [x] The desktop vault at rest derives its key with PBKDF2-HMAC-SHA256 and 310,000 iterations.
- [x] Portable `KK_VAULT_` exports and SDK decryption use PBKDF2-HMAC-SHA256 with 100,000 iterations and a random 32-byte salt per export.
- [x] Zeroize called on plaintext after use

The portable format has no version field. Keeping its iteration count fixed lets the SDK continue to decrypt existing exports. Use a strong, unique passphrase when exporting a vault.
