import boto3
import os
import json
from boto3.dynamodb.conditions import Attr
from boto3.dynamodb.conditions import Key
import decimal
import datetime
from datetime import datetime

from github_auth import may_see_private, require_login, token_from_headers


"""
Scans the Abundance projects table with flexible query modes to retrieve projects.

Modes:
  - "user" (with user param): Returns all projects by a specific user, optionally filtered by search query
  - "all" (default): Returns top-ranked public projects across all ranking tiers (1-5), sorted by dateCreated
  - Default: Returns top-ranked public projects, with pagination support

Uses the usageRanking index for efficient queries:
  - Partition key: ranking (1-5 tier system based on molecule usage)
  - Sort key: dateCreated (newest first)

Filters out private repos and the tutorial-default project (except in "user" mode,
which keeps private repos only for the user themself: the caller's GitHub token
comes in an Authorization header, see github_auth.py),
and forks from the ranked listings ("all" without a search query, and the default
mode). Search results keep forks.

A fork is a project whose parentRepo is an "owner/repo" string. A project that is
not a fork either has no parentRepo attribute or stores it as NULL, and both are
listed.
"""

# Tests for the string, not for the attribute: attribute_exists() is true for a
# parentRepo stored as NULL, which is how the app saves every project that is not
# a fork, so "NOT attribute_exists" hid all of them. attribute_type() is false for
# a NULL and for a missing attribute alike.
IS_FORK = Attr('parentRepo').attribute_type('S')


def lambda_handler(event: any, context: any):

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

    def lookForLast():
        if lastKey:
            lastKeyList = lastKey.split("~")
            lastKeyObj = {"owner": lastKeyList[1], "repoName": lastKeyList[0]}
            return lastKeyObj
        else:
            # need to change to null
            return None

    # create a dynamodb client
    dynamodb = boto3.resource("dynamodb")
    # get the item from the table
    table_name = os.environ["TABLE_NAME"]
    table = dynamodb.Table(table_name)

    # Support flexible query modes
    params = event.get('queryStringParameters', {})
    if params is None:
        params = {}
    mode = params.get('mode', 'public')
    user = params.get('user')
    # Default to repoName if not specified
    searchAttribute = params.get('attribute', 'repoName')
    query = params.get('query')
    lastKey = params.get('lastKey')
    year = params.get('yearShow')

    item_array = []
    # Get the current year
    current_year = datetime.now().year
    if not year:
        year = current_year
    else:
        year = int(year)

    try:
        response = None

        if mode == "user" and user:
            # Mode: user - return user's projects (public and private)
            if query:
                # User's projects matching search
                scan_args = {
                    'FilterExpression': (Attr('owner').eq(user)) & (Attr(searchAttribute).contains(query))
                }
                response = table.scan(**scan_args)
                item_array.extend(response.get('Items', []))
            else:
                # All user's projects
                key_condition_expression = Key('owner').eq(user)
                response = table.query(
                    KeyConditionExpression=key_condition_expression)
                item_array.extend(response.get('Items', []))

            if any(item.get('privateRepo') for item in item_array):
                token = token_from_headers(event)
                if not may_see_private(
                    f"list private projects of {user}",
                    lambda: require_login(user, token),
                ):
                    item_array = [i for i in item_array if not i.get('privateRepo')]

        elif mode == "all":
            # Mode: all - return ranked projects
            def get_ranking(item):
                return float(item.get('ranking', 0))

            if query:
                # Search mode: scan table for matches, limited to avoid excessive costs
                scan_args = {
                    'FilterExpression': ~(Attr('privateRepo').eq(True)) & ~(Attr('repoName').eq('tutorial-default')) & Attr(searchAttribute).contains(query)
                }

                items_scanned = 0
                max_scan_limit = 2000  # Scan max 2000 items to find matches

                while True:
                    response = table.scan(**scan_args)
                    item_array.extend(response.get('Items', []))
                    items_scanned += response.get('Count', 0)

                    # Stop if no more results or reached scan limit
                    if 'LastEvaluatedKey' not in response or items_scanned >= max_scan_limit:
                        break

                    scan_args['ExclusiveStartKey'] = response['LastEvaluatedKey']

                # Return all matching results found (no ranking sort, no limit)
            else:
                # Default mode: fetch all ranked projects across all ranking tiers (1-5),
                # sorted by dateCreated. Query all 5 ranking buckets once, fully paginating.
                ranking_tiers = [5, 4, 3, 2, 1]  # Query top tiers first

                for ranking_tier in ranking_tiers:
                    query_args = {
                        'IndexName': 'usageRanking',
                        'KeyConditionExpression': Key('ranking').eq(ranking_tier),
                        # Most recent first (by dateCreated)
                        'ScanIndexForward': False,
                        'FilterExpression': ~(Attr('privateRepo').eq(True)) & ~(Attr('repoName').eq('tutorial-default')) & ~IS_FORK,
                    }
                    while True:
                        response = table.query(**query_args)
                        item_array.extend(response.get('Items', []))
                        if 'LastEvaluatedKey' not in response:
                            break
                        query_args['ExclusiveStartKey'] = response['LastEvaluatedKey']
        else:
            # Default: public projects sorted by ranking and dateCreated
            exclusiveKey = lookForLast()
            ranking_tiers = [5, 4, 3, 2, 1]  # Query top tiers first

            for ranking_tier in ranking_tiers:
                query_args = {
                    'IndexName': 'usageRanking',
                    'KeyConditionExpression': Key('ranking').eq(ranking_tier),
                    # Most recent first (by dateCreated)
                    'ScanIndexForward': False,
                    'FilterExpression': ~(Attr('privateRepo').eq(True)) & ~(Attr('repoName').eq('tutorial-default')) & ~IS_FORK
                }
                if exclusiveKey and not item_array:  # Only apply pagination to first query
                    query_args['ExclusiveStartKey'] = exclusiveKey
                response = table.query(**query_args)
                item_array.extend(response.get('Items', []))
                if 'LastEvaluatedKey' in response:
                    break  # Stop after first tier with pagination key

        lastKeyForward = ""
        if response and 'LastEvaluatedKey' in response:
            lastKeyForward = response.get('LastEvaluatedKey')

        response_body = {'repos': item_array, "lastKey": lastKeyForward}

        return build_response(200, response_body)
    except Exception as e:
        return build_response(400, {"error": "Something went wrong"})
