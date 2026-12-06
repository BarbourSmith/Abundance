import boto3
import os
import json
import datetime

from github_auth import (
    AuthError,
    auth_mode,
    check,
    pop_token,
    repo_info,
    require_push,
)

# Fields only someone who can push to the project's repository may change.
OWNER_FIELDS = {
    "privateRepo",
    "html_url",
    "searchField",
    "githubMoleculesUsed",
    "description",
    "topics",
    "projectInputs",
    "pngURL",
    "userSetAsThumbnail",
    "pullRequests",
}
# Fields any visitor may change, within limits checked below.
PUBLIC_FIELDS = {"ranking", "notFound"}


def response(status_code, body):
    return {
        "statusCode": status_code,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(body),
    }


def check_caller(owner, repoName, updates, token):
    """Raise AuthError if this caller may not make these updates."""
    keys = set(updates)
    unknown = keys - OWNER_FIELDS - PUBLIC_FIELDS
    if unknown:
        raise AuthError("fields not allowed: " + ", ".join(sorted(unknown)))
    if keys & OWNER_FIELDS:
        require_push(owner, repoName, token)
    if "ranking" in updates:
        ranking = updates["ranking"]
        if isinstance(ranking, bool) or ranking not in (0, 1):
            raise AuthError("ranking can only go up by 1")
    if "notFound" in updates:
        # Trust GitHub, not the caller, on whether the repository exists.
        exists = repo_info(owner, repoName, token) is not None
        if bool(updates["notFound"]) == exists:
            raise AuthError(
                f"notFound={updates['notFound']} but GitHub says the repo "
                + ("exists" if exists else "does not exist")
            )


def github_says_private(owner, repoName, token):
    """GitHub's private flag for the repo, or None when GitHub can't tell us.

    Without a token, or with one that can't see the repo, GitHub answers 404
    for a private repo, so None, not False.
    """
    try:
        data = repo_info(owner, repoName, token)
    except Exception as error:  # GitHub down or rate-limited: keep the caller's value
        print("update-item: could not read visibility from GitHub:", type(error).__name__)
        return None
    if not data or not isinstance(data.get("private"), bool):
        return None
    return data["private"]


def lambda_handler(event: any, context: any):
    token = pop_token(event)
    owner = event.get("owner")
    repoName = event.get("repoName")
    updates = event.get("attributeUpdates")
    if (
        not isinstance(owner, str)
        or not isinstance(repoName, str)
        or not isinstance(updates, dict)
        or not updates
    ):
        return response(400, "Invalid update request")
    print(
        "update-item",
        json.dumps({"owner": owner, "repoName": repoName, "fields": sorted(updates)}),
    )

    refused = check(
        f"update {owner}/{repoName} {sorted(updates)}",
        lambda: check_caller(owner, repoName, updates, token),
    )
    if refused:
        return response(403, refused)

    # Owner writes store GitHub's visibility, not the caller's, so a repo made
    # private after it was indexed stops being listed. Uses the repo lookup
    # require_push just cached. Skipped when AUTH_MODE=off (no GitHub calls).
    if set(updates) & OWNER_FIELDS and auth_mode() != "off":
        private = github_says_private(owner, repoName, token)
        if private is not None:
            if updates.get("privateRepo", private) != private:
                print(
                    "update-item",
                    json.dumps({"owner": owner, "repoName": repoName, "privateRepo": private}),
                    "(from GitHub)",
                )
            updates["privateRepo"] = private

    table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])

    # Format dateModified as ISO 8601 to match GitHub API format (dateCreated uses created_at)
    names = {"#dateModified": "dateModified"}
    values = {":dateModified": datetime.datetime.now().isoformat() + "Z"}
    expressions = ["#dateModified = :dateModified"]
    for index, (key, value) in enumerate(updates.items()):
        name, token_name = f"#f{index}", f":v{index}"
        names[name] = key
        values[token_name] = value
        if key == "ranking":
            expressions.append(f"{name} = {name} + {token_name}")
        else:
            expressions.append(f"{name} = {token_name}")

    table.update_item(
        Key={"owner": owner, "repoName": repoName},
        UpdateExpression="SET " + ", ".join(expressions),
        ExpressionAttributeNames=names,
        ExpressionAttributeValues=values,
    )

    return response(200, "hello")
