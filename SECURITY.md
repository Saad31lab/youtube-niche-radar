# Security policy

Niche Radar runs on your own computer and drives your own logged-in browser profile, so a bug can expose your accounts. Please report security problems privately.

## Reporting

Use GitHub's **Report a vulnerability** button on the Security tab of this repository. Do not open a public issue for a security problem.

Include what you found, how to reproduce it, and what an attacker could do with it. We will reply as soon as we can and credit you in the fix unless you prefer otherwise.

## Things to know

- The dashboard (`research/ui/server.mjs`) listens on `127.0.0.1` only and has no login. Do not expose it to a network or the internet: anyone who can reach it can start runs and change settings.
- The ixBrowser Local API (`127.0.0.1:53200`) is local only. Niche Radar never sends its data elsewhere.
- Never put passwords, proxy details or API keys in `niche_config.json` or in an issue.
