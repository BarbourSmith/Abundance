"""Tests for the caller checks on the index-write Lambdas.

Run from the repository root:
    python3 -m unittest discover -s "Lambda AWS Functions/tests"

GitHub and DynamoDB are faked; nothing leaves the machine.
"""

import filecmp
import importlib.util
import os
import sys
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TOKEN = "gho_dummy_token_for_tests"


class FakeTable:
    def __init__(self):
        self.calls = []

    def update_item(self, **kwargs):
        self.calls.append(("update_item", kwargs))

    def put_item(self, **kwargs):
        self.calls.append(("put_item", kwargs))
        return {}

    def get_item(self, **kwargs):
        return {}


TABLE = FakeTable()
sys.modules["boto3"] = types.SimpleNamespace(
    resource=lambda *_: types.SimpleNamespace(Table=lambda *_: TABLE)
)
botocore = types.ModuleType("botocore")
botocore.exceptions = types.ModuleType("botocore.exceptions")
botocore.exceptions.ClientError = type("ClientError", (Exception,), {})
sys.modules["botocore"] = botocore
sys.modules["botocore.exceptions"] = botocore.exceptions


def load(function_dir):
    """Import a Lambda with its own copy of github_auth."""
    sys.modules.pop("github_auth", None)
    sys.path.insert(0, os.path.join(ROOT, function_dir))
    try:
        spec = importlib.util.spec_from_file_location(
            function_dir.replace("-", "_"),
            os.path.join(ROOT, function_dir, "lambda_function.py"),
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module, sys.modules["github_auth"]
    finally:
        sys.path.pop(0)


def fake_github(login="alice", repos=None, private=None):
    """GitHub where TOKEN belongs to `login` and `repos` maps "o/r" to push access.

    `private` maps "o/r" to its visibility; those repos report a `private`
    field, and private ones are 404 without TOKEN, as on GitHub.
    """
    repos = repos or {}
    private = private or {}

    def get(path, token):
        if path == "/user":
            return (200, {"login": login}) if token == TOKEN else (401, None)
        name = path[len("/repos/"):]
        if name in repos:
            if private.get(name) and token != TOKEN:
                return 404, None
            data = {"full_name": name, "permissions": {"push": repos[name]}}
            if name in private:
                data["private"] = private[name]
            return 200, data
        return 404, None

    return get


class Base(unittest.TestCase):
    function_dir = None

    def setUp(self):
        TABLE.calls.clear()
        self.module, self.auth = load(self.function_dir)
        self.auth._cache.clear()

    def run_with(self, event, mode, github):
        with mock.patch.dict(os.environ, {"AUTH_MODE": mode, "TABLE_NAME": "t"}):
            with mock.patch.object(self.auth, "_github_get", github):
                return self.module.lambda_handler(event, None)


class CopiesMatch(unittest.TestCase):
    def test_each_lambda_has_the_shared_helper(self):
        shared = os.path.join(ROOT, "shared", "github_auth.py")
        for d in ("update-abundance-item", "post-new-project-abundance", "updateUser"):
            copy = os.path.join(ROOT, d, "github_auth.py")
            self.assertTrue(
                filecmp.cmp(shared, copy, shallow=False),
                f"{d}/github_auth.py differs from shared/github_auth.py",
            )


class UpdateItem(Base):
    function_dir = "update-abundance-item"

    def event(self, updates, token=TOKEN, owner="alice", repo="proj"):
        e = {"owner": owner, "repoName": repo, "attributeUpdates": updates}
        if token:
            e["githubToken"] = token
        return e

    def test_owner_can_save(self):
        gh = fake_github(repos={"alice/proj": True})
        r = self.run_with(self.event({"description": "x", "pngURL": "u"}), "enforce", gh)
        self.assertEqual(r["statusCode"], 200)
        self.assertEqual(len(TABLE.calls), 1)

    def test_stranger_cannot_change_owner_fields(self):
        gh = fake_github(login="mallory", repos={"alice/proj": False})
        r = self.run_with(self.event({"parentRepo": "x"}), "enforce", gh)
        self.assertEqual(r["statusCode"], 403)
        r = self.run_with(self.event({"pullRequests": []}), "enforce", gh)
        self.assertEqual(r["statusCode"], 403)
        self.assertEqual(TABLE.calls, [])

    def test_missing_token_refused_for_owner_fields(self):
        gh = fake_github(repos={"alice/proj": True})
        r = self.run_with(self.event({"description": "x"}, token=None), "enforce", gh)
        self.assertEqual(r["statusCode"], 403)
        self.assertEqual(TABLE.calls, [])

    def test_ranking_only_by_one(self):
        gh = fake_github()
        self.assertEqual(self.run_with(self.event({"ranking": 1}, token=None), "enforce", gh)["statusCode"], 200)
        self.assertEqual(self.run_with(self.event({"ranking": 1000}, token=None), "enforce", gh)["statusCode"], 403)
        self.assertEqual(self.run_with(self.event({"ranking": -5}, token=None), "enforce", gh)["statusCode"], 403)

    def test_not_found_must_match_github(self):
        gh = fake_github(repos={"alice/proj": True})
        self.assertEqual(self.run_with(self.event({"notFound": True}, token=None), "enforce", gh)["statusCode"], 403)
        self.assertEqual(self.run_with(self.event({"notFound": False}, token=None), "enforce", gh)["statusCode"], 200)
        self.assertEqual(
            self.run_with(self.event({"notFound": True}, token=None, repo="gone"), "enforce", gh)["statusCode"],
            200,
        )

    def test_field_names_cannot_inject_expressions(self):
        gh = fake_github(repos={"alice/proj": True})
        bad = {"ranking = :x, #a": 1}
        self.assertEqual(self.run_with(self.event(bad), "enforce", gh)["statusCode"], 403)
        # In log mode the write goes ahead, but the name is passed as data.
        self.run_with(self.event(bad), "log", gh)
        expression = TABLE.calls[-1][1]["UpdateExpression"]
        self.assertNotIn("ranking = :x", expression)
        self.assertIn("ranking = :x, #a", TABLE.calls[-1][1]["ExpressionAttributeNames"].values())

    def test_log_mode_allows_but_logs(self):
        gh = fake_github(login="mallory", repos={"alice/proj": False})
        with self.assertLogs(self.auth.logger, "WARNING") as logs:
            r = self.run_with(self.event({"description": "x"}), "log", gh)
        self.assertEqual(r["statusCode"], 200)
        self.assertEqual(len(TABLE.calls), 1)
        self.assertIn("WOULD REFUSE", logs.output[0])

    def test_token_never_stored_or_logged(self):
        gh = fake_github(repos={"alice/proj": True})
        with mock.patch("builtins.print") as printed:
            self.run_with(self.event({"description": "x"}), "enforce", gh)
        self.assertNotIn(TOKEN, repr(printed.call_args_list))
        self.assertNotIn(TOKEN, repr(TABLE.calls))

    def stored_private_flag(self):
        call = TABLE.calls[-1][1]
        names = {v: k for k, v in call["ExpressionAttributeNames"].items()}
        if "privateRepo" not in names:
            return "missing"
        return call["ExpressionAttributeValues"][":v" + names["privateRepo"][2:]]

    def test_private_flag_comes_from_github(self):
        gh = fake_github(repos={"alice/proj": True}, private={"alice/proj": True})
        for mode in ("enforce", "log"):
            self.run_with(self.event({"privateRepo": False, "description": "x"}), mode, gh)
            self.assertIs(self.stored_private_flag(), True)
            # Added even when the caller didn't send it.
            self.run_with(self.event({"description": "x"}), mode, gh)
            self.assertIs(self.stored_private_flag(), True)

    def test_public_repo_cannot_be_hidden(self):
        gh = fake_github(repos={"alice/proj": True}, private={"alice/proj": False})
        self.run_with(self.event({"privateRepo": True}), "enforce", gh)
        self.assertIs(self.stored_private_flag(), False)

    def test_private_flag_kept_when_github_cannot_tell(self):
        # No token in log mode: GitHub says 404 for a private repo.
        gh = fake_github(repos={"alice/proj": True}, private={"alice/proj": True})
        self.run_with(self.event({"privateRepo": True}, token=None), "log", gh)
        self.assertIs(self.stored_private_flag(), True)

        def down(path, token):
            raise OSError("network down")

        self.run_with(self.event({"privateRepo": False}), "log", down)
        self.assertIs(self.stored_private_flag(), False)

    def test_private_flag_untouched_by_public_fields_and_off_mode(self):
        gh = fake_github(repos={"alice/proj": True}, private={"alice/proj": True})
        self.run_with(self.event({"ranking": 1}, token=None), "enforce", gh)
        self.assertEqual(self.stored_private_flag(), "missing")
        self.run_with(self.event({"privateRepo": False}), "off", gh)
        self.assertIs(self.stored_private_flag(), False)


class PostNewProject(Base):
    function_dir = "post-new-project-abundance"

    def event(self, token=TOKEN, owner="alice"):
        e = {
            k: "" for k in (
                "description", "searchField", "readme", "contentURL", "svgURL",
                "dateCreated", "parentRepo", "html_url",
            )
        }
        e.update(owner=owner, repoName="proj", ranking=0, forks=0, topics=[], githubMoleculesUsed=[])
        if token:
            e["githubToken"] = token
        return e

    def test_owner_can_post(self):
        gh = fake_github(repos={"alice/proj": True})
        r = self.run_with(self.event(), "enforce", gh)
        self.assertEqual(r["statusCode"], 200)
        self.assertNotIn(TOKEN, repr(TABLE.calls))

    def test_stranger_cannot_overwrite(self):
        gh = fake_github(login="mallory", repos={"alice/proj": False})
        r = self.run_with(self.event(), "enforce", gh)
        self.assertEqual(r["statusCode"], 403)
        self.assertEqual(TABLE.calls, [])

    def test_token_never_logged(self):
        gh = fake_github(repos={"alice/proj": True})
        with mock.patch("builtins.print") as printed:
            self.run_with(self.event(), "enforce", gh)
        self.assertNotIn(TOKEN, repr(printed.call_args_list))


class UpdateUser(Base):
    function_dir = "updateUser"

    def event(self, user="alice", updates=None, token=TOKEN):
        e = {"user": user, "updateType": "SET", "attributeUpdates": updates or {"numProjectsOwned": 1}}
        if token:
            e["githubToken"] = token
        return e

    def test_user_can_update_self(self):
        r = self.run_with(self.event(user="Alice"), "enforce", fake_github())
        self.assertEqual(r["statusCode"], 200)

    def test_cannot_update_someone_else(self):
        r = self.run_with(self.event(user="bob"), "enforce", fake_github())
        self.assertEqual(r["statusCode"], 403)
        self.assertEqual(TABLE.calls, [])

    def test_unknown_fields_refused(self):
        r = self.run_with(self.event(updates={"isAdmin": True}), "enforce", fake_github())
        self.assertEqual(r["statusCode"], 403)

    def test_off_mode_skips_checks(self):
        r = self.run_with(self.event(user="bob", token=None), "off", fake_github())
        self.assertEqual(r["statusCode"], 200)


if __name__ == "__main__":
    unittest.main()
