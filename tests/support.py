"""API test client with model warmup and login checks stubbed."""
from contextlib import ExitStack
from unittest.mock import patch

from fastapi.testclient import TestClient as FastAPITestClient

from app import llm_status, transcribe


class TestClient(FastAPITestClient):
    def __enter__(self):
        with ExitStack() as stack:
            stack.enter_context(patch.object(transcribe, "warm"))
            stack.enter_context(patch.object(llm_status, "availability", return_value={
                "backends": {"claude": {"state": "ready"}},
            }))
            result = super().__enter__()
            self._test_patches = stack.pop_all()
            return result

    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self._test_patches.close()
