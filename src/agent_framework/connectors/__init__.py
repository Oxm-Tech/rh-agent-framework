"""Conectores a sistemas externos (cada uno es un módulo independiente)."""

from __future__ import annotations

from .base import Connector
from .mock import MockRecordsConnector

__all__ = ["Connector", "MockRecordsConnector"]
