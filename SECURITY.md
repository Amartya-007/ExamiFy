# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Report them privately via one of these channels:

1. **GitHub private advisory** — go to the Security tab of this repository and click "Report a vulnerability".
2. **Email** — send details to the email address shown in the repository owner's GitHub profile.

### What to include

- A description of the vulnerability and its potential impact.
- Steps to reproduce or a proof-of-concept (against a local or staging environment only).
- Affected version(s) or commit range.
- Any suggested remediation.

If you have discovered an exposed credential, **rotate it immediately** before disclosing, then include the credential type (not the value) in your report.

## Response SLA

| Event | Target |
|---|---|
| Acknowledge receipt | Within 72 hours |
| Initial severity assessment | Within 7 days |
| Fix or mitigation shipped | Within 30 days for high/critical |

## Scope

**In scope:**
- Authentication and authorization bypass
- SQL injection, RLS bypass, or privilege escalation
- Credential or session token exposure
- Insecure direct object references
- Cross-site scripting (XSS) or CSRF in the web application

**Out of scope:**
- Vulnerabilities in dependencies not yet patched upstream
- Denial-of-service attacks requiring significant resources
- Social engineering of project maintainers
- Reports without a reproducible case

## Disclosure Policy

We follow coordinated disclosure. Please give us reasonable time to address the issue before public disclosure. We will credit researchers who follow this policy.
