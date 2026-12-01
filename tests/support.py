"""API test client with model warmup and login checks stubbed."""
from unittest.mock import patch

from fastapi.testclient import TestClient as FastAPITestClient

from app import grader, transcribe


class TestClient(FastAPITestClient):
    def __enter__(self):
        with patch.object(transcribe, "warm"), patch.object(grader, "check_health"):
            return super().__enter__()
