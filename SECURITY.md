# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report them privately through GitHub: on the repository page, open the **Security** tab and
choose **Report a vulnerability**. Describe what you found, how to reproduce it and what an
attacker could do with it.

What to expect:
- an acknowledgement within a week;
- an assessment and, if confirmed, a fix in a new release as soon as reasonably possible;
- credit in the release notes, unless you prefer to stay anonymous.

## Supported versions

Lidmaat is in early development. Only the latest release receives security fixes.
Self-hosters pin a version (`LIDMAAT_VERSION` in `.env`, see `compose.prod.yaml`) and should move it to the
newest release when one comes out: read its release notes, make a backup, then upgrade as described in
the README.
