# Back_end_proxy_autho_final

Exchanges a GitHub OAuth code for an access token using the OAuth app's
client secret, which stays in this Lambda's environment.

Routes (GET with a query string, or POST with a JSON body):

- `/api/ourAutho`: development app, redirect `http://localhost:4444/callback`
- `/api/mobAutho`: mobile test app, redirect `${MOB_TEST_NETWORK}callback`
- `/api/deployAutho`: production app, redirect `https://abundance.maslowcnc.com/callback`

Each takes `code` and, when the app used PKCE, `code_verifier`, and answers
`{ success: true, message: <token> }` or `{ success: false, message: <error> }`
with a 4xx/5xx status. Codes, verifiers and tokens are never logged.

Environment: `CLIENT_SECRET_GIT`, `CLIENT_SECRET_GIT_MOB`,
`CLIENT_SECRET_GIT_DEPLOY`, `MOB_TEST_NETWORK`.

The site sends a PKCE challenge only when built with `VITE_OAUTH_PKCE="true"`.
Deploy this Lambda before turning that on: if GitHub got a challenge, the
exchange fails without the verifier.
