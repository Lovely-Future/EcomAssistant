"""回归检索证据边界与跨MCP的只读拒绝提示，不连接模型或业务数据库。"""
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

# 测试仅使用内存引擎，导入配置时也不读取日常业务连接。
os.environ["DATABASE_URL"] = "sqlite://"
os.environ["QUERY_DATABASE_URL"] = "sqlite://"

from app.agent import nodes
from app.mcp_client import client
from app.mcp_server import tools_mysql
from app.services import action_decision, nl2sql_service, relevance_service


def review(rid, *, verified=False, source="semantic"):
    return {"id": rid, "review_id": rid, "product_id": 9,
            "product_name": "测试商品", "rating": 1, "content": "评价原文",
            "similarity": 0.99, "sources": [source],
            "evidence_type": "review", "topic_relevant": verified}


class RelevanceTests(unittest.TestCase):
    def test_empty_candidates_do_not_call_model(self):
        with patch.object(relevance_service.llm_service, "complete_text") as call:
            self.assertEqual(relevance_service.filter_records("开裂", "review", []), [])
            call.assert_not_called()

    def test_selection_uses_only_returned_ids_and_keeps_retrieval_order(self):
        records = [review(7), review(11), review(19)]
        with patch.object(relevance_service.llm_service, "complete_text",
                          return_value='{"relevant_ids":[19,7]}') as call:
            result = relevance_service.filter_records("开裂", "review", records)
        self.assertEqual([r["id"] for r in result], [7, 19])
        self.assertTrue(all(r["topic_relevant"] is True for r in result))
        self.assertFalse(records[0]["topic_relevant"])
        prompt = json.loads(call.call_args.args[1])
        self.assertEqual(prompt["question"], "开裂")
        self.assertNotIn("rating", prompt["candidates"][0])

    def test_invalid_model_output_cannot_fall_back_to_candidates(self):
        for raw in ['not json', '[]', '{}', '{"relevant_ids":[999]}',
                    '{"relevant_ids":[true]}', '{"relevant_ids":["7"]}',
                    '{"relevant_ids":[7,7]}', '{"relevant_ids":[{}]}',
                    '{"relevant_ids":7}', '{"relevant_ids":[],"extra":1}']:
            with self.subTest(raw=raw), patch.object(
                relevance_service.llm_service, "complete_text", return_value=raw
            ):
                with self.assertRaises(ValueError):
                    relevance_service.filter_records("开裂", "review", [review(7)])

    def test_valid_empty_selection_keeps_no_evidence(self):
        with patch.object(relevance_service.llm_service, "complete_text",
                          return_value='{"relevant_ids":[]}'):
            self.assertEqual(relevance_service.filter_records("开裂", "review", [review(7)]), [])

    def test_model_failure_is_not_replaced_with_unverified_rows(self):
        with patch.object(relevance_service.llm_service, "complete_text",
                          side_effect=TimeoutError("model timeout")):
            with self.assertRaises(TimeoutError):
                relevance_service.filter_records("开裂", "review", [review(7)])

    def test_product_candidates_use_description(self):
        row = {"id": 23, "name": "测试杯", "category": "日用", "description": "可保温"}
        with patch.object(relevance_service.llm_service, "complete_text",
                          return_value='{"relevant_ids":[23]}') as call:
            result = relevance_service.filter_records("保温商品", "product", [row])
        self.assertEqual(json.loads(call.call_args.args[1])["candidates"][0]["text"], "可保温")
        self.assertEqual(json.loads(call.call_args.args[1])["candidates"][0]["category"], "日用")
        self.assertTrue(result[0]["topic_relevant"])


class EvidenceBoundaryTests(unittest.TestCase):
    def test_unverified_high_similarity_does_not_enter_final_evidence(self):
        state = {"structured_rows": [], "semantic_rows": [review(7), review(11, verified=True)],
                 "route": "semantic", "kind": "review", "truncated": False}
        result = nodes.node_prepare_result(state)
        self.assertEqual([r["review_id"] for r in result["evidence"]], [11])

    def test_sql_rows_are_retained_when_semantic_candidate_is_rejected(self):
        row = {"review_id": 7, "product_id": 9, "rating": 1, "content": "SQL原文"}
        state = {"structured_rows": [row], "semantic_rows": [review(7)],
                 "review_fields": {k: k for k in ['id', 'product_id', 'rating', 'content']},
                 "route": "sql", "kind": "review", "truncated": False}
        state["review_fields"]["id"] = "review_id"
        result = nodes.node_prepare_result(state)
        self.assertEqual(len(result["evidence"]), 1)
        self.assertEqual(result["evidence"][0]["content"], "SQL原文")
        self.assertEqual(result["evidence"][0]["sources"], ["sql"])

    def test_unverified_low_ratings_cannot_upgrade_verified_single_review(self):
        result = action_decision.decide_actions({"evidence": [review(7, verified=True), review(11), review(19)]})
        self.assertEqual(result["low_rating_counts"], {"9": 1})
        self.assertEqual([a["type"] for a in result["pending_actions"]], ["write_report"])
        self.assertFalse(result["need_human_confirm"])

    def test_missing_verification_is_also_rejected(self):
        row = review(7); row.pop("topic_relevant")
        self.assertEqual(action_decision.decide_actions({"evidence": [row]})["pending_actions"], [])

    def test_sql_evidence_still_drives_original_confirmation_rule(self):
        result = action_decision.decide_actions({"evidence": [review(i, source="sql") for i in [7, 11, 19]]})
        self.assertEqual(result["risk_level"], "high")
        self.assertTrue(result["need_human_confirm"])
        self.assertEqual(len(result["pending_actions"]), 3)


class RejectionTests(unittest.TestCase):
    def test_unsupported_model_response_is_specific_business_rejection(self):
        with patch.object(nl2sql_service.llm_service, "complete_text", return_value="UNSUPPORTED"):
            with self.assertRaisesRegex(nl2sql_service.QueryRejectedError, "只读查询.*不能修改数据"):
                nl2sql_service.generate_sql("把价格改为1元")

    def test_actual_update_is_rejected_before_database_execution(self):
        with self.assertRaises(nl2sql_service.QueryRejectedError):
            nl2sql_service.validate_sql("UPDATE products SET price=1 WHERE id=8")

    def test_business_error_survives_tool_and_client_boundary(self):
        message = "仅支持只读查询，不能修改数据"
        with patch.object(nl2sql_service, "query_by_question",
                          side_effect=nl2sql_service.QueryRejectedError(message)):
            data = tools_mysql.query_mysql("改价")
        result = SimpleNamespace(isError=False, structuredContent=data)
        parsed = client.parse_result(result)
        with patch.object(client, "call_tool", return_value=parsed):
            with self.assertRaisesRegex(nl2sql_service.QueryRejectedError, message):
                client.query_mysql("改价")

    def test_infrastructure_failure_is_not_labelled_business_rejection(self):
        with patch.object(nl2sql_service, "query_by_question", side_effect=ConnectionError("offline")):
            with self.assertRaises(ConnectionError):
                tools_mysql.query_mysql("查询价格")
        with self.assertRaisesRegex(ValueError, "MCP工具执行失败"):
            client.parse_result(SimpleNamespace(isError=True))


if __name__ == "__main__":
    unittest.main()
