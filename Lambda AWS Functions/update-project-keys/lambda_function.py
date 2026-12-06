"""Move a project's index record to its new name after a rename on GitHub.

The browser renames the repository on GitHub first, then calls this with
oldOwner/oldRepoName and newOwner/newRepoName (API Gateway Lambda proxy
integration, JSON body). The record is copied to the new key and the old
key deleted.

The caller must be able to push to the renamed repository, and GitHub must
show the old name redirecting to the new one (see check_rename). AUTH_MODE
works as in github_auth.py. These rules apply in every mode, since the site
never breaks them:

- the owner can't change, and the old and new names must differ (the same
  name used to put and then delete the record, removing it);
- links are built here from the new name, not taken from the request;
- an existing record at the new name is only replaced when the caller passed
  the checks above.

Deploy with github_auth.py next to this file; timeout at least 10 s.
"""

import decimal
import json
import os

import boto3
from botocore.exceptions import ClientError

from github_auth import AuthError, _is_name, check, pop_token, repo_info, require_push

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "OPTIONS,POST,GET",
}


def convert_decimals(obj):
    if isinstance(obj, list):
        return [convert_decimals(i) for i in obj]
    if isinstance(obj, dict):
        return {k: convert_decimals(v) for k, v in obj.items()}
    if isinstance(obj, decimal.Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    return obj


def response(status_code, body):
    return {
        "statusCode": status_code,
        "headers": CORS_HEADERS,
        "body": json.dumps(convert_decimals(body)),
    }


def read_body(event):
    """The request as a dict, from a proxy event or a direct invocation."""
    if isinstance(event, str):
        event = json.loads(event)
    if isinstance(event, dict) and "body" in event:
        body = event["body"]
        event = json.loads(body) if isinstance(body, str) and body else body
    return event if isinstance(event, dict) else {}


def check_rename(owner, old_repo, new_repo, token):
    """Raise AuthError unless the caller renamed owner/old_repo to new_repo."""
    require_push(owner, new_repo, token)
    # GitHub redirects a renamed repository's old name to the new one, so
    # this proves both names are the same repository.
    old = repo_info(owner, old_repo, token)
    expected = f"{owner}/{new_repo}".lower()
    if old is None or str(old.get("full_name", "")).lower() != expected:
        raise AuthError(f"GitHub does not show {owner}/{old_repo} renamed to {new_repo}")


def links(owner, repo):
    raw = f"https://raw.githubusercontent.com/{owner}/{repo}/master/"
    return {
        "html_url": f"https://github.com/{owner}/{repo}",
        "readMe": raw + "README.md?sanitize=true",
        "contentURL": raw + "project.abundance?sanitize=true",
        "svgURL": raw + "project.svg?sanitize=true",
    }


def moved_link(url, owner, old_repo, new_repo):
    """Point a raw.githubusercontent.com link at the renamed repository.

    Keeps the branch, path and query; leaves any other URL as it is.
    """
    old = f"https://raw.githubusercontent.com/{owner}/{old_repo}/"
    if isinstance(url, str) and url.startswith(old):
        return f"https://raw.githubusercontent.com/{owner}/{new_repo}/" + url[len(old):]
    return url


def search_field(repo, owner, item):
    topics = item.get("topics") or []
    words = [repo, owner, item.get("description") or "", " ".join(map(str, topics))]
    return " ".join(words).lower()


def lambda_handler(event, context):
    try:
        body = read_body(event)
    except (TypeError, ValueError):
        return response(400, "Invalid request body")
    # Take the token out first so it is never stored or logged.
    token = pop_token(body)

    old_owner = body.get("oldOwner")
    old_repo = body.get("oldRepoName")
    new_owner = body.get("newOwner")
    new_repo = body.get("newRepoName")
    print(
        "update-project-keys",
        json.dumps({"old": f"{old_owner}/{old_repo}", "new": f"{new_owner}/{new_repo}"}),
    )

    if not all(_is_name(v) for v in (old_owner, old_repo, new_owner, new_repo)):
        return response(400, "Invalid owner or repository name")
    if old_owner != new_owner:
        return response(400, "A rename can't change the owner")
    if old_repo == new_repo:
        return response(400, "The new name is the same as the old one")
    owner = old_owner

    verified = False

    def test():
        nonlocal verified
        check_rename(owner, old_repo, new_repo, token)
        verified = True

    refused = check(f"rename {owner}/{old_repo} -> {new_repo}", test)
    if refused:
        return response(403, refused)

    table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])

    item = table.get_item(Key={"owner": owner, "repoName": old_repo}).get("Item")
    if not item:
        return response(404, "Old item not found")

    item["repoName"] = new_repo
    item.update(links(owner, new_repo))
    if "readme" in item:  # older records store the README link under this name
        item["readme"] = item["readMe"]
    # The thumbnail link names the repository too (both the one saves write
    # and a hand-picked one), so it would point at the old name.
    if "pngURL" in item:
        item["pngURL"] = moved_link(item["pngURL"], owner, old_repo, new_repo)
    item["searchField"] = search_field(new_repo, owner, item)

    put = {"Item": item}
    if not verified:
        # Unverified callers (log mode) can't replace someone else's record.
        put["ConditionExpression"] = "attribute_not_exists(repoName)"
    try:
        table.put_item(**put)
    except ClientError as error:
        if error.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            print("update-project-keys: refused to replace an existing record")
            return response(409, "A project with the new name already exists")
        raise

    try:
        table.delete_item(Key={"owner": owner, "repoName": old_repo})
    except ClientError as error:
        print("update-project-keys: could not delete the old record:", error)

    return response(200, item)
