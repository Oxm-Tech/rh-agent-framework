"""Memoria de conversación: historial en memoria con límite configurable."""

from __future__ import annotations

from .types import Message


class ConversationMemory:
    """Guarda los últimos ``max_messages`` mensajes.

    Al recortar siempre se descarta desde el principio y la conversación recortada empieza
    en un mensaje de la persona: así nunca queda un resultado de herramienta huérfano, que
    las APIs de los modelos rechazan.
    """

    def __init__(self, max_messages: int = 20) -> None:
        if max_messages < 1:
            raise ValueError("max_messages debe ser al menos 1.")
        self.max_messages = max_messages
        self._messages: list[Message] = []

    def add(self, message: Message) -> None:
        self._messages.append(message)
        self._trim()

    def _trim(self) -> None:
        while len(self._messages) > self.max_messages:
            self._messages.pop(0)
        while self._messages and self._messages[0].role != "user":
            self._messages.pop(0)

    @property
    def messages(self) -> list[Message]:
        return list(self._messages)

    def clear(self) -> None:
        self._messages.clear()

    def __len__(self) -> int:
        return len(self._messages)
