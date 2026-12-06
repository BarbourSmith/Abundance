"""Check who is calling an index Lambda, using their GitHub token.

For writes, the browser sends the signed-in user's GitHub token in the
request body as ``githubToken``; for reads (GET routes, Lambda proxy
integration) in an ``Authorization: Bearer`` header. These helpers ask
GitHub who the token belongs to and what it can see or push to, so a Lambda
can refuse writes, or hide private projects from, callers who aren't
allowed.

AUTH_MODE (Lambda environment variable) controls what happens on failure:

- ``log`` (default): log the problem and allow the write, or return the
  private data anyway. Use this while the updated site rolls out, then
  check the logs for "AUTH" lines.
- ``enforce``: refuse the write, or leave the private data out.
- ``off``: skip the checks entirely.

Deploying: each function makes up to two GitHub calls (3 s timeout each),
so set the function timeout to at least 10 s. The functions need outbound
internet access, as check-github already has.

This file is copied next to each Lambda that uses it (deploy it with the
function). The canonical copy is ``Lambda AWS Functions/shared/github_auth.py``;
a test keeps the copies identical.
"""

import hashlib
import json
import logging
import os
import time
import urllib.error
import urllib.request

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)

GITHUB_API = "https://api.github.com"
_CACHE_SECONDS = 300
_cache = {}


class AuthError(Exception):
    """The caller isn't allowed to make this write."""


def auth_mode():
    mode = os.environ.get("AUTH_MODE", "log").strip().lower()
    return mode if mode in ("log", "enforce", "off") else "log"


def pop_token(event):
    """Remove and return the caller's token so it is never stored or logged."""
    if not isinstance(event, dict):
        return None
    token = event.pop("githubToken", None)
    return token if isinstance(token, str) and token.strip() else None


def token_from_headers(event):
    """The caller's token from an ``Authorization: Bearer`` header, or None."""
    headers = event.get("headers") if isinstance(event, dict) else None
    if not isinstance(headers, dict):
        return None
    for key, value in headers.items():
        if isinstance(key, str) and key.lower() == "authorization" and isinstance(value, str):
            parts = value.strip().split(None, 1)
            if len(parts) == 2 and parts[0].lower() in ("bearer", "token"):
                return parts[1].strip() or None
    return None


def _github_get(path, token):
    key = (path, hashlib.sha256((token or "").encode()).hexdigest())
    hit = _cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "abundance-index-lambda",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(GITHUB_API + path, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            result = (response.status, json.loads(response.read() or b"null"))
    except urllib.error.HTTPError as error:
        result = (error.code, None)
    if result[0] in (200, 404):
        _cache[key] = (time.time() + _CACHE_SECONDS, result)
    return result


def caller_login(token):
    """The GitHub login the token belongs to. Raises AuthError if invalid."""
    if not token:
        raise AuthError("missing githubToken")
    status, user = _github_get("/user", token)
    if status != 200 or not isinstance(user, dict) or not user.get("login"):
        raise AuthError(f"GitHub rejected the token ({status})")
    return user["login"]


def repo_info(owner, repo, token=None):
    """GitHub's data for owner/repo as the caller sees it, or None if not found."""
    if not _is_name(owner) or not _is_name(repo):
        return None
    status, data = _github_get(f"/repos/{owner}/{repo}", token)
    if status == 404:
        return None
    if status != 200 or not isinstance(data, dict):
        raise AuthError(f"could not read {owner}/{repo} from GitHub ({status})")
    return data


def require_push(owner, repo, token):
    """Return the caller's login if they can push to owner/repo."""
    login = caller_login(token)
    data = repo_info(owner, repo, token)
    if data is None:
        raise AuthError(f"{login} cannot see {owner}/{repo}")
    if not (data.get("permissions") or {}).get("push"):
        raise AuthError(f"{login} cannot push to {owner}/{repo}")
    return login


def require_login(user, token):
    """Return the caller's login if the token belongs to ``user``."""
    login = caller_login(token)
    if not same_login(login, user):
        raise AuthError(f"{login} is not {user}")
    return login


def require_visible(owner, repo, token):
    """Raise AuthError unless the caller can see owner/repo on GitHub."""
    if repo_info(owner, repo, token) is None:
        raise AuthError(f"the caller cannot see {owner}/{repo}")


def same_login(a, b):
    return isinstance(a, str) and isinstance(b, str) and a.lower() == b.lower()


def check(description, test):
    """Run ``test()``; on AuthError, refuse (enforce) or log and allow.

    Returns None when the write may go ahead, or an error message when it
    must be refused.
    """
    mode = auth_mode()
    if mode == "off":
        return None
    try:
        test()
        return None
    except AuthError as error:
        message = f"AUTH {'REFUSED' if mode == 'enforce' else 'WOULD REFUSE'}: {description}: {error}"
        logger.warning(message)
        return str(error) if mode == "enforce" else None
    except Exception:  # GitHub down or unexpected data: don't block in log mode
        logger.exception("AUTH check failed: %s", description)
        return "could not verify the caller" if mode == "enforce" else None


def may_see_private(description, test):
    """For reads: whether to include private data for this caller.

    ``test()`` raises AuthError when the caller may not see it. ``off`` and
    ``log`` always return True (``log`` also logs what ``enforce`` would
    hide); ``enforce`` returns whether the test passed.
    """
    return check(description, test) is None


def _is_name(value):
    return (
        isinstance(value, str)
        and 0 < len(value) <= 100
        and all(c.isalnum() or c in "-_." for c in value)
    )
