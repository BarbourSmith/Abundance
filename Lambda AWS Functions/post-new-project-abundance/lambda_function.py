import boto3
import os
import json
from datetime import datetime

from github_auth import check, pop_token, require_push


def lambda_handler(event: any, context: any):

    returnObject = {}

    # create a dynamodb client
    dynamodb = boto3.resource("dynamodb")
    # get the item from the table
    table_name = os.environ["TABLE_NAME"]
    table = dynamodb.Table(table_name)

    # Take the token out first so it is never stored or logged.
    token = pop_token(event)
    print("Received event:", event)

    owner, repoName = event.get("owner"), event.get("repoName")
    refused = check(
        f"post-new-project {owner}/{repoName}",
        lambda: require_push(owner, repoName, token),
    )
    if refused:
        return {
            "statusCode": 403,
            "headers": {"Content-Type": "application/json"},
            "body": json.dumps(refused),
        }
    print("Using DynamoDB table:", table_name)
    # ISO 8601, the format update-item writes on every save, so the list sorts
    # new projects among saved ones (an ordinal day sorts above all of them)
    newDate = datetime.now().isoformat() + "Z"

    try:
        owner = event["owner"]
        description = event["description"]
        repoName = event["repoName"]
        ranking = event["ranking"]
        searchField = event["searchField"]
        forks = event["forks"]
        topMoleculeID = event.get("topMoleculeID", "")
        topics = event["topics"]
        readMe = event["readme"]
        contentURL = event["contentURL"]
        svgURL = event["svgURL"]
        dateCreated = event["dateCreated"]
        parentRepo = event["parentRepo"]
        githubMoleculesUsed = event["githubMoleculesUsed"]
        html_url = event["html_url"]
        dateModified = newDate

        newYear = datetime.now().year

        itemToPut = {"owner": owner,
                     "description": description,
                     "repoName": repoName,
                     "ranking": ranking,
                     "searchField": searchField,
                     "forks": forks,
                     "topMoleculeID": topMoleculeID,
                     "svgURL": svgURL,
                     "topics": topics,
                     "readMe": readMe,
                     "dateCreated": dateCreated,
                     "contentURL": contentURL,
                     "parentRepo": parentRepo,
                     "githubMoleculesUsed": githubMoleculesUsed,
                     "yyyy": newYear,
                     "html_url": html_url,
                     "dateModified": dateModified}

        print("Item to put:", json.dumps(itemToPut))
        response = table.put_item(Item=itemToPut)
        print("DynamoDB put_item response:", response)
        returnObject['statusCode'] = 200
        message = "Success put item"

    except Exception as e:
        print("Exception occurred:", str(e))
        returnObject['statusCode'] = 400
        message = f'Something went wrong: {str(e)}'

    returnObject['headers'] = {}
    returnObject["body"] = json.dumps(message)
    returnObject['headers']['Content-Type'] = 'application/json'

    return returnObject
