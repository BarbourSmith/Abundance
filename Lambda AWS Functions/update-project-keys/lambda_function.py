import boto3
import os
import json

import decimal

import json


def convert_decimals(obj):
    if isinstance(obj, list):
        return [convert_decimals(i) for i in obj]
    elif isinstance(obj, dict):
        return {k: convert_decimals(v) for k, v in obj.items()}
    elif isinstance(obj, decimal.Decimal):
        # Convert to int if no fractional part, else float
        if obj % 1 == 0:
            return int(obj)
        else:
            return float(obj)
    else:
        return obj

def lambda_handler(event, context):

    if isinstance(event, str):
        event = json.loads(event)
    elif "body" in event:
        event = json.loads(event["body"])


    dynamodb = boto3.resource("dynamodb")
    table = dynamodb.Table(os.environ["TABLE_NAME"])

    print("Received event:", json.dumps(event))

    try:
        old_owner = event["oldOwner"]
        old_repo = event["oldRepoName"]
        new_owner = event["newOwner"]
        new_repo = event["newRepoName"]
    except KeyError as e:
        print(f"Missing key in event: {e}")
        return {"statusCode": 400, "body": json.dumps(f"Missing key: {e}")}

    # Get old item
    try:
        old_item_response = table.get_item(Key={'owner': old_owner, 'repoName': old_repo})
        old_item = old_item_response.get('Item')
        if not old_item:
            print("Old item not found")
            return {"statusCode": 404, "body": json.dumps("Old item not found")}
    except Exception as e:
        print(f"Error fetching old item: {e}")
        return {"statusCode": 500, "body": json.dumps("Error fetching old item")}

    # Update keys in item
    old_item['owner'] = new_owner
    old_item['repoName'] = new_repo

    # Update additional attributes if provided
    for attr in ["searchField", "html_url", "readMe", "contentURL", "svgURL"]:
        if attr in event:
            old_item[attr] = event[attr]

    # Put new item
    try:
        table.put_item(Item=old_item)
        print("New item created with updated keys and attributes")
    except Exception as e:
        print(f"Error creating new item: {e}")
        return {"statusCode": 500, "body": json.dumps("Error creating new item")}

    # Delete old item
    try:
        table.delete_item(Key={'owner': old_owner, 'repoName': old_repo})
        print("Old item deleted")
    except Exception as e:
        print(f"Error deleting old item: {e}")
    
    print(json.dumps(convert_decimals(old_item)))

    # Return the updated item
    return {
    "statusCode": 200,
     "headers": {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "OPTIONS,POST,GET"
    },
    "body": json.dumps(convert_decimals(old_item))
}