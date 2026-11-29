# Global360 Security Review Summary

**Target:** https://itsglobal360.com
**Review date:** 2026-11-29
**Assessment:** Read-only source review and safe public verification

## Summary

One confirmed LOW-severity security-hardening gap was identified in the public homepage response. No confirmed exploitable application vulnerability was identified in the reviewed repository or safe public checks. No application, infrastructure, or database configuration was changed during the audit.

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | ⚪ LOW | Live homepage response: `https://itsglobal360.com/` | N/A | Missing browser security headers on the HTML response (confirmed hardening gap; no exploit demonstrated) | 9/10 |

## Finding 1: Homepage security headers

- **Status:** Confirmed response observation; not a demonstrated exploit.
- **Evidence:** On 2026-11-29, `https://itsglobal360.com/` returned `200 OK` with `Content-Type: text/html` and no `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, or `Permissions-Policy` headers.
- **Affected configuration:** The live homepage response. The specific hosting/CDN/application configuration responsible could not be mapped to a repository file.
- **Comparison:** `/api/health` returned `200 OK` and JSON with CSP, HSTS (`max-age=31536000; includeSubDomains`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `Referrer-Policy: no-referrer`; it did not include `Permissions-Policy`. API response headers do not protect the HTML document.
- **Impact:** Missing headers reduce browser-side defense in depth against script injection impact, framing/clickjacking, content-type confusion, referrer leakage, and transport downgrade on an initial visit. No exploit path was established.
- **Recommended fix:** Configure frontend-appropriate security headers on the homepage response. Test CSP against the site's assets and integrations before enforcement. Enable HSTS only after verifying HTTPS coverage and redirect behavior for all relevant hostnames.
- **Expected impact:** Improves browser protections and makes the frontend response consistent with the API's security posture.

## Other reviewed areas

The source review covered authentication and authorization, registration, profiles, courses and enrollments, internship tasks and attachments, certificates and payments, admin APIs, database configuration, storage, and dependencies. No confirmed SQL injection, XSS, authentication bypass, IDOR, unsafe redirect, or unauthorized private-file/certificate/payment access was identified. Reviewed controls include validated request schemas, server-side ownership/permission checks, ORM or bound SQL, CSRF checks, explicit CORS origins, production cookie/TLS/JWT checks, and private upload storage with file-type validation.

Public checks on 2026-11-29 observed HTTPS homepage and health responses with status 200, Cloudflare nameservers and Cloudflare-looking edge addresses, and valid HTTPS certificate validation. The certificate issuer/expiry and HTTP-to-HTTPS redirect were not verified. Cloudflare WAF/DDoS, DNSSEC, TLS mode/origin exposure, Namecheap/cPanel settings, and deployed Node.js version require dashboard or additional authorized verification. No dependency advisory scan was run. No `.env` files, secrets, private user data, database operations, login attempts, or active scans were accessed or performed.
