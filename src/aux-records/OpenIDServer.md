# CasualOS as an OpenID Connect server

Tracking issue: [casual-simulation/casualos#625](https://github.com/casual-simulation/casualos/issues/625)

CasualOS can already act as an OpenID Connect **client** (relying party). Users can log in to CasualOS with Google, Privo, or a custom provider (see `GenericOpenIDClient`). This document covers the opposite direction: CasualOS as an OpenID Connect **server** (OpenID Provider / OAuth 2.0 authorization server). Other applications could then use "Log in with CasualOS", and they could call CasualOS APIs on a user's behalf with scoped access tokens.

The work is split into phases so that each pull request can be reviewed and deployed on its own. The feature stays off until `openIdServer` is set in the server config.

## Goals

-   Let third-party and first-party applications authenticate CasualOS users with standard OpenID Connect libraries (authorization code flow + PKCE).
-   Issue **scoped**, revocable access tokens that can call a subset of the CasualOS API. A third-party application must never get a full CasualOS session key.
-   Reuse the existing account system: login (email, SMS, WebAuthn, OpenID, Privo), sessions, revocation, and the auth site UI.

## Non-goals (for now)

-   Implicit and hybrid flows, and the resource owner password grant. These are deprecated by OAuth 2.1.
-   Dynamic client registration (RFC 7591).
-   Pairwise subject identifiers. `sub` is the CasualOS user ID (the `public` subject type).

## Architecture

### URLs

The backend only routes `/api/*` paths to `RecordsServer`, so every server endpoint lives under `/api/v2/oidc`. The issuer is therefore `https://<api origin>/api/v2/oidc`. OpenID Connect Discovery allows an issuer with a path. Clients load `<issuer>/.well-known/openid-configuration`.

| Endpoint              | URL                                                  | Phase |
| --------------------- | ---------------------------------------------------- | ----- |
| JWKS                  | `GET /api/v2/oidc/jwks`                              | 1 ✅  |
| Discovery             | `GET /api/v2/oidc/.well-known/openid-configuration`  | 2     |
| Authorization (UI)    | `https://<auth site>/oauth/authorize`                | 2     |
| Authorization (API)   | `POST /api/v2/oidc/authorize` (account origins only) | 2     |
| Token                 | `POST /api/v2/oidc/token`                            | 2     |
| UserInfo              | `GET`/`POST /api/v2/oidc/userinfo`                   | 2     |
| Revocation (RFC 7009) | `POST /api/v2/oidc/revoke`                           | 3     |
| End session           | `https://<auth site>/oauth/logout`                   | 3     |

The **authorization endpoint lives on the auth site** (the account origin) because that is where users log in and where the session key is stored. The auth site page:

1. Calls `POST /api/v2/oidc/authorize` with the raw request parameters to validate them (client, redirect URI, scopes, PKCE) and to get the client's display info. Errors that make the redirect URI untrustworthy are shown on the page. Other errors are redirected back to the client per RFC 6749 §4.1.2.1.
2. Makes sure the user is logged in. If not, it runs the normal login flow and then returns.
3. Shows a consent screen (unless the client is trusted or the user already consented to these scopes).
4. Calls `POST /api/v2/oidc/authorize` again with the user's session key and `approved: true`. The server issues an authorization code and returns the redirect URL. The page then navigates to it.

### Signing keys (phase 1, done)

-   Configured in `openIdServer.signingKeys` (see `OpenIDServerConfiguration.ts`). The supported algorithms are `RS256` (the OIDC default that every client supports), `ES256`, and `EdDSA`. RSA keys must be at least 2048 bits.
-   Keys are PKCS#8 PEM strings. A key can have only a `publicKey` (SPKI PEM). Such a key is still published, so that tokens it already signed keep verifying, but it no longer signs new tokens. Key rotation works like this: add the new key → make it active → wait for the old tokens to expire → change the old key to `publicKey` only → remove it.
-   `OpenIDServerController` loads the keys. It publishes only the public JWK members (`n`/`e`, `crv`/`x`/`y`), and signs and verifies JWTs (`iss`, `iat`, `exp`, `kid`, and `typ` are handled for the caller).
-   The keys are loaded and validated during startup. A bad key is logged and does not crash the server, and the JWKS endpoint then returns a server error.

### Clients (phase 2)

At first, clients are defined statically in `openIdServer.clients`:

```jsonc
{
    "clientId": "my-app",
    "name": "My App",
    "type": "public" | "confidential",
    "clientSecretHash": "...",          // confidential only, never the raw secret
    "redirectUris": ["https://my-app.example.com/callback"],   // exact match
    "postLogoutRedirectUris": [],
    "allowedScopes": ["openid", "profile", "email"],
    "trusted": false                     // first-party: skip the consent screen
}
```

-   PKCE (`S256`) is **required for every client**. Public clients (SPAs and native apps) have no secret.
-   Confidential clients authenticate with `client_secret_basic` or `client_secret_post`. Secrets are stored as hashes and compared in constant time.
-   Later, clients could be stored in the database and owned by a studio. A studio admin would then register their own applications. This needs a Prisma migration (see the CockroachDB `schema_locked` rules in `.github/instructions/prisma-migrations.instructions.md`).

### Authorization codes (phase 2)

-   A code is random (≥128 bits), single-use, and valid for 60 seconds.
-   The code is stored hashed in a short-lived store with an in-memory and a Redis implementation (the same pattern as `ServiceAccountNonceStore`). It needs no database migration. The stored record holds `clientId`, `userId`, `sessionId`, `redirectUri`, `scope`, `nonce`, `codeChallenge`, and `authTime`.
-   If a code is used a second time, the tokens already issued for it are revoked (RFC 6749 §4.1.2).

### Tokens (phase 2)

**Each grant creates a real CasualOS `AuthSession`** for the user, tagged with the `clientId` and the granted scopes. This gives us:

-   Revocation for free: the session shows up in the user's session list and can be revoked there or with `revokeAllSessions`.
-   Refresh tokens that map onto the existing session rotation (`nextSessionId`).
-   Ban and lockout handling that already applies to sessions.

The tokens:

-   **ID token**: a JWT (`typ: JWT`) with `iss`, `sub`, `aud`, `exp`, `iat`, `auth_time`, `nonce`, `at_hash`, `sid`, and `email`/`email_verified` (with the `email` scope) and `name` (with the `profile` scope).
-   **Access token**: a JWT (`typ: at+jwt`, RFC 9068) with `sub`, `client_id`, `scope`, `sid`, and `jti`. It is short-lived (default 1 hour). When it is verified, the signature is checked **and** the `sid` session must still be valid, so revocation takes effect right away.
-   **Refresh token**: an opaque token in the same format as a session key. It is rotated on every use.

### Using access tokens with the CasualOS API (phase 4)

Today every API endpoint treats `Authorization: Bearer` as a full session key. For OIDC access tokens:

-   `AuthController.validateSessionKey` (or a wrapper) recognizes our JWTs (three segments and `iss` equal to our issuer) and validates them as described above. The result includes the granted scopes.
-   Procedures declare the scope they need (for example `records.data.read`). A token without that scope is denied. Full session keys keep working as before (they are implicitly "all scopes").
-   Token-based access still goes through `PolicyController` as the user. Scopes can only **narrow** what the user could already do.

### Consent (phase 3)

The first version always shows the consent screen for clients that are not trusted. Remembered consents (per user + client + scope set) need a new table and are added in a later phase.

### Safety and abuse

-   Exact redirect URI matching. The `state` parameter is passed through, and `nonce` is copied into the ID token when the client sends it.
-   Accounts that need parental consent (Privo) and banned users cannot authorize third-party clients until a policy for them is decided.
-   The token and authorize endpoints are rate limited like the other API routes.
-   The token endpoint needs to accept `application/x-www-form-urlencoded` bodies. Today `server.ts` only reads `application/json` bodies as text for `/api/*`, so this route needs its own body parser.

## Phases

1. **Done:** the `openIdServer` config, `OpenIDServerController` (key loading, JWKS, JWT signing and verification), and `GET /api/v2/oidc/jwks`.
2. Static clients, discovery, the authorize API and auth site page, the token endpoint (`authorization_code` + PKCE, `refresh_token`), UserInfo, and the authorization code store.
3. Revocation, end session/logout, the consent screen polish, and remembered consents.
4. Scoped API access with access tokens. Database-stored clients owned by studios.
