"""
Which projects the ranked listings return for each way a record stores parentRepo.

Not part of the deployed Lambda. It runs the handler against moto's in-memory
DynamoDB, so nothing touches AWS:

    pip install boto3 moto pytest
    pytest "Lambda AWS Functions/scanAbundanceTable"
"""
import importlib.util
import json
import pathlib

import pytest

boto3 = pytest.importorskip("boto3")
moto = pytest.importorskip("moto")

TABLE = "abundance-projects-test"

# repoName -> the attributes that decide whether it is listed. The first two are
# the same kind of project stored two ways: records rebuilt by
# recover-project-metadata have no parentRepo, and projects created from the app
# store it as NULL.
PROJECTS = {
    "no-parent-attribute": {},
    "null-parent": {"parentRepo": None},
    "fork": {"parentRepo": "someone/no-parent-attribute"},
    "private": {"parentRepo": None, "privateRepo": True},
    "tutorial-default": {"parentRepo": None},
}
LISTED = {"no-parent-attribute", "null-parent"}


@pytest.fixture
def handler(monkeypatch):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "testing")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-2")
    monkeypatch.delenv("AWS_PROFILE", raising=False)
    monkeypatch.setenv("TABLE_NAME", TABLE)

    with moto.mock_aws():
        table = boto3.resource("dynamodb").create_table(
            TableName=TABLE,
            KeySchema=[
                {"AttributeName": "owner", "KeyType": "HASH"},
                {"AttributeName": "repoName", "KeyType": "RANGE"},
            ],
            AttributeDefinitions=[
                {"AttributeName": "owner", "AttributeType": "S"},
                {"AttributeName": "repoName", "AttributeType": "S"},
                {"AttributeName": "ranking", "AttributeType": "N"},
                {"AttributeName": "dateCreated", "AttributeType": "S"},
            ],
            GlobalSecondaryIndexes=[{
                "IndexName": "usageRanking",
                "KeySchema": [
                    {"AttributeName": "ranking", "KeyType": "HASH"},
                    {"AttributeName": "dateCreated", "KeyType": "RANGE"},
                ],
                "Projection": {"ProjectionType": "ALL"},
            }],
            BillingMode="PAY_PER_REQUEST",
        )
        # One project in each ranking tier, so every tier's query is filtered.
        for tier, (repo_name, attributes) in enumerate(PROJECTS.items(), start=1):
            table.put_item(Item={
                "owner": "someone",
                "repoName": repo_name,
                "ranking": tier,
                "dateCreated": "2026-01-01T00:00:00Z",
                "searchField": repo_name + " someone",
                **attributes,
            })

        # Loaded by path: every Lambda folder has its own lambda_function.py.
        spec = importlib.util.spec_from_file_location(
            "scan_abundance_table",
            pathlib.Path(__file__).with_name("lambda_function.py"),
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        yield module.lambda_handler


@pytest.mark.parametrize("params", [{"mode": "all"}, {}], ids=["all", "default"])
def test_listing_hides_only_real_forks(handler, params):
    response = handler({"queryStringParameters": params}, None)

    assert response["statusCode"] == 200
    repos = json.loads(response["body"])["repos"]
    assert {repo["repoName"] for repo in repos} == LISTED
