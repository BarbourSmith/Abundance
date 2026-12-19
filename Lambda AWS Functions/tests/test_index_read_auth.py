"""Tests for hiding private projects from the index's read Lambdas.

Run from the repository root:
    python3 -m unittest discover -s "Lambda AWS Functions/tests"

GitHub and DynamoDB are faked; nothing leaves the machine.
"""

import json
import os
import sys
import types
import unittest
from unittest import mock

# Sets up the fake boto3/botocore modules and the shared helpers.
from test_index_write_auth import TOKEN, fake_github, load


class Cond:
    """Enough of boto3's condition objects for these Lambdas: equality only."""

    def __init__(self, pairs=()):
        self.pairs = list(pairs)

    def __and__(self, other):
        return Cond(self.pairs + other.pairs)

    def __invert__(self):
        return Cond()


class Field:
    def __init__(self, name):
        self.name = name

    def eq(self, value):
        return Cond([(self.name, value)])

    def contains(self, value):
        return Cond()

    def attribute_type(self, value):
        return Cond()


conditions = types.ModuleType("boto3.dynamodb.conditions")
conditions.Key = conditions.Attr = Field
sys.modules["boto3.dynamodb"] = types.ModuleType("boto3.dynamodb")
sys.modules["boto3.dynamodb"].conditions = conditions
sys.modules["boto3.dynamodb.conditions"] = conditions


class ReadTable:
    def __init__(self):
        self.items = []

    def _match(self, pairs):
        return [dict(i) for i in self.items if all(i.get(k) == v for k, v in pairs)]

    def query(self, KeyConditionExpression, **kwargs):
        return {"Items": self._match(KeyConditionExpression.pairs)}

    def scan(self, FilterExpression=None, **kwargs):
        return {"Items": self._match(FilterExpression.pairs if FilterExpression else [])}

    def get_item(self, Key):
        found = self._match(Key.items())
        return {"Item": found[0]} if found else {}


TABLES = {"projects": ReadTable(), "users": ReadTable()}
_write_resource = sys.modules["boto3"].resource


def _batch_get_item(RequestItems):
    out = {}
    for name, request in RequestItems.items():
        out[name] = [i for k in request["Keys"] for i in TABLES[name]._match(k.items())]
    return {"Responses": out}


def _resource(*args):
    base = _write_resource(*args)
    return types.SimpleNamespace(
        Table=lambda name: TABLES.get(name) or base.Table(name),
        batch_get_item=_batch_get_item,
    )


sys.modules["boto3"].resource = _resource

PUBLIC = {"owner": "alice", "repoName": "box", "privateRepo": False, "description": "open"}
PRIVATE = {"owner": "alice", "repoName": "secret", "privateRepo": True, "description": "hidden"}


def no_github(path, token):
    raise AssertionError("GitHub should not be called for public data")


class ReadBase(unittest.TestCase):
    function_dir = None
    env = {}

    def setUp(self):
        TABLES["projects"].items = [dict(PUBLIC), dict(PRIVATE)]
        TABLES["users"].items = [
            {"user": "alice", "likedProjects": [
                {"owner": "alice", "repoName": "box"},
                {"owner": "alice", "repoName": "secret"},
            ]},
        ]
        self.module, self.auth = load(self.function_dir)
        self.auth._cache.clear()

    def call(self, params, mode="enforce", github=None, token=TOKEN, header="Authorization"):
        event = {"queryStringParameters": params, "headers": {}}
        if token:
            event["headers"][header] = "Bearer " + token
        env = {"AUTH_MODE": mode, **self.env}
        with mock.patch.dict(os.environ, env):
            with mock.patch.object(self.auth, "_github_get", github or fake_github()):
                result = self.module.lambda_handler(event, None)
        return result, json.loads(result["body"])

    def names(self, repos):
        return sorted(r["repoName"] for r in repos)


class SharedHelpers(unittest.TestCase):
    def test_token_from_headers(self):
        _, auth = load("scanAbundanceTable")
        read = auth.token_from_headers
        self.assertEqual(read({"headers": {"Authorization": "Bearer abc"}}), "abc")
        self.assertEqual(read({"headers": {"authorization": "token abc"}}), "abc")
        self.assertIsNone(read({"headers": {"Authorization": "Basic abc"}}))
        self.assertIsNone(read({"headers": {"Authorization": "Bearer "}}))
        self.assertIsNone(read({"headers": None}))
        self.assertIsNone(read({}))


class UserProjects(ReadBase):
    function_dir = "scanAbundanceTable"
    env = {"TABLE_NAME": "projects"}
    params = {"mode": "user", "user": "alice"}

    def test_owner_sees_private(self):
        _, body = self.call(self.params)
        self.assertEqual(self.names(body["repos"]), ["box", "secret"])

    def test_others_do_not(self):
        _, body = self.call(self.params, token=None)
        self.assertEqual(self.names(body["repos"]), ["box"])
        _, body = self.call(self.params, github=fake_github(login="mallory"))
        self.assertEqual(self.names(body["repos"]), ["box"])

    def test_search_path_also_filtered(self):
        _, body = self.call({**self.params, "query": "x"}, token=None)
        self.assertEqual(self.names(body["repos"]), ["box"])

    def test_lowercase_header(self):
        _, body = self.call(self.params, header="authorization")
        self.assertEqual(self.names(body["repos"]), ["box", "secret"])

    def test_log_and_off_modes_still_return_private(self):
        with self.assertLogs(self.auth.logger, "WARNING") as logs:
            _, body = self.call(self.params, mode="log", token=None)
        self.assertEqual(self.names(body["repos"]), ["box", "secret"])
        self.assertIn("WOULD REFUSE", logs.output[0])
        _, body = self.call(self.params, mode="off", token=None)
        self.assertEqual(self.names(body["repos"]), ["box", "secret"])

    def test_public_listing_needs_no_github(self):
        TABLES["projects"].items = [dict(PUBLIC)]
        _, body = self.call(self.params, token=None, github=no_github)
        self.assertEqual(self.names(body["repos"]), ["box"])


class SingleProject(ReadBase):
    function_dir = "queryProjectByOwnerRepo"
    env = {"TABLE_NAME": "projects"}

    def gh(self, **kw):
        return fake_github(repos={"alice/secret": True}, private={"alice/secret": True}, **kw)

    def test_viewer_who_can_see_gets_everything(self):
        _, body = self.call({"owner": "alice", "repoName": "secret"}, github=self.gh())
        self.assertEqual(body["item"]["description"], "hidden")

    def test_others_get_only_owner_and_name(self):
        expected = {"owner": "alice", "repoName": "secret", "privateRepo": True, "restricted": True}
        _, body = self.call({"owner": "alice", "repoName": "secret"}, github=self.gh(), token=None)
        self.assertEqual(body["item"], expected)
        stranger = fake_github(login="mallory", repos={}, private={})
        _, body = self.call({"owner": "alice", "repoName": "secret"}, github=stranger)
        self.assertEqual(body["item"], expected)

    def test_public_project_needs_no_github(self):
        _, body = self.call({"owner": "alice", "repoName": "box"}, token=None, github=no_github)
        self.assertEqual(body["item"]["description"], "open")

    def test_log_mode_returns_everything(self):
        _, body = self.call({"owner": "alice", "repoName": "secret"}, mode="log", github=self.gh(), token=None)
        self.assertEqual(body["item"]["description"], "hidden")

    def test_name_in_any_case_finds_the_project(self):
        result, body = self.call({"owner": "alice", "repoName": "BOX"}, token=None, github=no_github)
        self.assertEqual(result["statusCode"], 200)
        self.assertEqual(body["item"]["repoName"], "box")
        self.assertEqual(body["item"]["description"], "open")

    def test_private_project_in_any_case_still_restricted(self):
        expected = {"owner": "alice", "repoName": "secret", "privateRepo": True, "restricted": True}
        _, body = self.call({"owner": "alice", "repoName": "Secret"}, github=self.gh(), token=None)
        self.assertEqual(body["item"], expected)
        _, body = self.call({"owner": "alice", "repoName": "SECRET"}, github=self.gh())
        self.assertEqual(body["item"]["description"], "hidden")

    def test_unknown_name_is_still_not_found(self):
        result, _ = self.call({"owner": "alice", "repoName": "nothing"}, token=None, github=no_github)
        self.assertEqual(result["statusCode"], 404)

    def test_token_and_private_data_not_printed(self):
        with mock.patch("builtins.print") as printed:
            self.call({"owner": "alice", "repoName": "secret"}, github=self.gh())
        self.assertNotIn(TOKEN, repr(printed.call_args_list))
        self.assertNotIn("hidden", repr(printed.call_args_list))


class LikedProjects(ReadBase):
    function_dir = "queryReturnLikedProjects"
    env = {"TABLE_NAME": "users", "PROJECTS_TABLE_NAME": "projects"}

    def test_user_sees_own_private_likes(self):
        _, body = self.call({"user": "alice"})
        self.assertEqual(self.names(body["repos"]), ["box", "secret"])

    def test_others_do_not(self):
        _, body = self.call({"user": "alice"}, token=None)
        self.assertEqual(self.names(body["repos"]), ["box"])

    def test_missing_user(self):
        result, _ = self.call({}, token=None)
        self.assertEqual(result["statusCode"], 400)


class UserRecord(ReadBase):
    function_dir = "queryAbundanceUser"
    env = {"TABLE_NAME": "users"}

    def test_user_sees_own_likes(self):
        _, body = self.call({"user": "alice", "liked": "true"})
        self.assertEqual(len(body["repos"]), 2)

    def test_others_do_not(self):
        _, body = self.call({"user": "alice", "liked": "true"}, token=None)
        self.assertEqual(body["repos"], [])
        _, body = self.call({"user": "alice"}, token=None)
        self.assertNotIn("likedProjects", body[0])


if __name__ == "__main__":
    unittest.main()
