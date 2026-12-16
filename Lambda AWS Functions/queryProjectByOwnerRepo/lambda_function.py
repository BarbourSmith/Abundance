import boto3
import os
import json
from boto3.dynamodb.conditions import Key
import decimal

from github_auth import may_see_private, require_visible, token_from_headers


def owner_project_named(table, owner, repoName):
    """The owner's project whose name matches repoName ignoring case, as a list."""
    wanted = repoName.lower()
    args = {'KeyConditionExpression': Key('owner').eq(owner)}
    while True:
        page = table.query(**args)
        for item in page.get('Items', []):
            if str(item.get('repoName', '')).lower() == wanted:
                return [item]
        if not page.get('LastEvaluatedKey'):
            return []
        args['ExclusiveStartKey'] = page['LastEvaluatedKey']


def lambda_handler(event, context):
    # Helper class to convert a DynamoDB item to JSON.
    class DecimalEncoder(json.JSONEncoder):
        def default(self, o):
            if isinstance(o, decimal.Decimal):
                if o % 1 > 0:
                    return float(o)
                else:
                    return int(o)
            return super(DecimalEncoder, self).default(o)

    def build_response(status_code, body):
        return {
            'statusCode': status_code,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': "*"
            },
            'body': json.dumps(body, cls=DecimalEncoder)
        }

    dynamodb = boto3.resource("dynamodb")
    table_name = os.environ["TABLE_NAME"]
    table = dynamodb.Table(table_name)

    # Get owner and reponame from query string parameters
    params = event.get('queryStringParameters') or {}
    owner = params.get('owner')
    repoName = params.get('repoName')

    if not owner or not repoName:
        response_to_return = build_response(
            400, {"error": "Missing owner or repoName parameter"})
        print("RESPONSE:", response_to_return)
        return response_to_return

    try:
        # Query using both owner and repoName as key
        response = table.query(
            KeyConditionExpression=Key('owner').eq(
                owner) & Key('repoName').eq(repoName)
        )
        items = response.get('Items', [])
        if not items:
            # GitHub treats repository names as case-insensitive, so links
            # and typed URLs often differ in case from the stored name.
            # Look through this owner's projects for one that matches
            # ignoring case; the same private rule applies below.
            items = owner_project_named(table, owner, repoName)
        if not items:
            response_to_return = build_response(
                404, {"error": "No matching item found"})
            print("RESPONSE:", response_to_return)
            return response_to_return
        item = items[0]
        # From here on, use the stored name (it may differ in case).
        repoName = item['repoName']
        # A private project's details only go to callers who can see the
        # repository on GitHub. Others get just enough for the site to ask
        # them to sign in with access to private repositories.
        if item.get('privateRepo'):
            token = token_from_headers(event)
            if not may_see_private(
                f"read private project {owner}/{repoName}",
                lambda: require_visible(owner, repoName, token),
            ):
                item = {"owner": item["owner"], "repoName": item["repoName"],
                        "privateRepo": True, "restricted": True}
        response_to_return = build_response(200, {"item": item})
        print("RESPONSE:", response_to_return["statusCode"], owner, repoName)
        return response_to_return
    except Exception as e:
        print('Error:', e)
        response_to_return = build_response(400, {"error": str(e)})
        print("RESPONSE:", response_to_return)
        return response_to_return
