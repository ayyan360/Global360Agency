# Global360 Security Audit

**Target:** https://itsglobal360.com  
**Review date:** 2026-11-29  
**Assessment type:** Read-only source review and low-impact public verification

## Executive summary

The review identified **one confirmed security-hardening gap**: the public homepage response does not include several browser security headers. This is not a demonstrated exploit, and no confirmed exploitable application vulnerability was identified in the reviewed source or safe public checks.

The API health response includes several security headers, but those headers do not protect the separate HTML homepage response. A prioritized remediation plan is included below. No repository changes, database access, login attempts, active scans, or private-record access were performed as part of the audit.

## Architecture and scope

Repository manifests and source indicate a React/Vite/Tailwind frontend, a Node.js/Express backend, Sequelize, and PostgreSQL. The public API is served under `https://itsglobal360.com/api`. The declared runtime configuration is compatible with Node 24+, but the deployed Node.js version was not independently verified.

The review covered security-relevant client and server source, routes, controllers, validation, authentication and authorization middleware, services, models, migrations, deployment/database configuration, and dependency manifests and lockfiles. Specific areas included student/admin authentication and registration, profiles, courses and enrollments, internship tasks and attachments, certificates and payments, and admin APIs.

Public checks used safe HTTP requests and DNS/TLS observations only. No `.env` files, credentials, keys, or secrets were read.

## Findings summary

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | ⚪ LOW | Live homepage response: `https://itsglobal360.com/` | N/A | Missing browser security headers on the HTML response (confirmed hardening gap; no exploit demonstrated) | 9/10 |

## Detailed finding

### 1. Browser security headers missing from the homepage response

- **Severity:** LOW
- **Status:** Confirmed observation; not a demonstrated exploit
- **Affected configuration:** The live HTML response for `https://itsglobal360.com/`. The responsible hosting/CDN/application header configuration could not be mapped to a specific repository file.
- **Evidence:** On 2026-11-29, a captured `curl -I -L` response for the homepage returned `200 OK` with `Content-Type: text/html`. It did not include `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, or `Permissions-Policy`.
- **Comparison:** `https://itsglobal360.com/api/health` returned `200 OK` and `application/json; charset=utf-8`. Its response included:
  - `Content-Security-Policy: default-src 'self';base-uri 'self';font-src 'self' data:;form-action 'self';frame-ancestors 'none';img-src 'self' data: https:;object-src 'none';script-src 'self' https://www.youtube.com;script-src-attr 'none';style-src 'self' 'unsafe-inline';upgrade-insecure-requests;connect-src 'self' https://itsglobal360.com;frame-src https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com;media-src 'self' https:`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: SAMEORIGIN`
  - `Referrer-Policy: no-referrer`
  - No `Permissions-Policy`
- **Impact:** Without a policy on the HTML document, browser-side protections such as CSP and framing restrictions are not applied to the frontend page. Missing HSTS on the homepage also means a fresh browser receiving only that response does not learn the host's HSTS policy from it. These are defense-in-depth gaps; the audit did not establish an exploitable XSS, clickjacking, or downgrade path.
- **Recommended fix:** Configure the public HTML response to include a frontend-appropriate CSP and security headers. Consider `frame-ancestors 'none'` (or an explicitly justified framing allowlist), `X-Content-Type-Options: nosniff`, a restrictive `Referrer-Policy`, and a suitable `Permissions-Policy`. Add HSTS after verifying HTTPS availability and redirect behavior for all relevant hostnames. Test CSP against the site's actual assets and integrations (including Cloudflare Insights and video embeds) before enforcing it.
- **Expected impact of fixing:** Reduces exposure to classes of browser-side attacks and makes security policy consistent between the frontend document and API responses.

## Review results by area

### TLS, certificates, redirects, and mixed content

- HTTPS requests to the homepage succeeded with status `200`; certificate validation succeeded during the observed connection.
- The certificate issuer and expiry date were not established. Historical certificate-age and uptime results were not treated as current.
- HTTP on port 80 could not be reached during the safe check, so an HTTP-to-HTTPS redirect could not be verified.
- The captured homepage HTML used relative asset URLs and an HTTPS Cloudflare Insights script. No mixed-content reference was apparent in that response; this was not a full browser crawl of every route and runtime-loaded resource.

### Security headers

| Header | Homepage (`/`) | API health (`/api/health`) |
|---|---|---|
| Content-Security-Policy | Absent | Present |
| Strict-Transport-Security | Absent | `max-age=31536000; includeSubDomains` |
| X-Content-Type-Options | Absent | `nosniff` |
| X-Frame-Options | Absent | `SAMEORIGIN` |
| Referrer-Policy | Absent | `no-referrer` |
| Permissions-Policy | Absent | Absent |

The API health endpoint returns JSON; its document-oriented CSP and framing headers do not substitute for headers on the HTML homepage.

### DNS, CDN, WAF, DDoS, and origin

- Public DNS returned Cloudflare nameservers and Cloudflare-looking A/AAAA addresses.
- The observed DNS/CDN routing does not verify Cloudflare WAF or DDoS settings, DNSSEC status, TLS mode, origin restrictions, or whether the origin is otherwise exposed.
- Namecheap Stellar Plus and cPanel settings were not independently verified. Dashboard access would be required to confirm provider plan and configuration details.
- No origin IP was confirmed.

### Application security

No confirmed exploitable application vulnerability was identified in the reviewed paths. The review did not find high-confidence SQL injection, stored/reflected XSS, authentication bypass, unsafe redirect, or unauthorized certificate, payment, or file access.

The reviewed source uses server-side ownership/permission checks, validated request schemas, ORM queries or bound SQL parameters, CSRF checks, explicit CORS origins, permission middleware, and private upload storage with file-type checks. The client source review found no `dangerouslySetInnerHTML`, `innerHTML`, or `eval` use. These are source-review observations, not proof that every execution path is free of vulnerabilities.

### Authentication, authorization, and sensitive workflows

Student/admin login and registration, session/JWT/cookie handling, profile access, course enrollment, internship/task workflows, task attachments, certificates, payment requests, and admin APIs were included in the source review. No confirmed authorization or IDOR issue was identified. No login attempts or access to private user records were made.

### Database and file storage

Source review found production checks for secure cookies, remote-database TLS, rate-limit configuration, and JWT secret strength. The public `/api/health` response reported `database: ok` and `storage: configured`; it did not expose database records or storage contents. No database connection or migration was executed.

### Dependencies and supply chain

Dependency manifests and lockfiles were reviewed; lockfiles contain resolved versions and integrity hashes. No dependency advisory scan was run, so this audit does not certify that the current dependency tree is free of known advisories. Dependencies were not installed or changed.

## Prioritized remediation plan

1. **Add appropriate security headers to the homepage response.** Apply them at the hosting/CDN layer or the server that delivers the frontend. Tune and test CSP against the actual application and third-party integrations; ensure HSTS is enabled only with verified HTTPS and hostname coverage.
2. **Verify transport behavior and certificate lifecycle.** From a network that can reach port 80, confirm HTTP redirects to HTTPS; record the current certificate issuer and expiry, and confirm the intended HSTS policy.
3. **Verify infrastructure controls in provider dashboards.** Confirm Cloudflare DNSSEC, WAF/managed rules, DDoS protections, TLS mode, and origin restrictions, plus the Namecheap/cPanel Node.js runtime and deployment configuration.
4. **Run a dependency advisory review through an approved process.** The current audit reviewed lockfile integrity metadata but did not query an advisory database.

## Limitations

- Public observations are a point-in-time snapshot from 2026-11-29 and may change.
- No Cloudflare, Namecheap, or cPanel dashboard access was available; their private settings remain unverified.
- The deployed Node.js version and database server version were not independently verified.
- Certificate issuer/expiry and HTTP-to-HTTPS redirect behavior were not verified.
- No active vulnerability scanning, fuzzing, login attempts, private-data access, dependency advisory scan, database tests, or production configuration changes were performed.
- Historical Sentilio scores and uptime/certificate figures were not treated as current evidence.
