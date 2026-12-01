"""Modelo SIMULADO por reglas para probar el ejemplo sin clave de ningún proveedor.

No es un modelo de lenguaje: reconoce unas pocas intenciones por palabras (saldo de vacaciones, registrar una solicitud,
buscar en la base de conocimiento) y arma la respuesta con lo que devuelven las herramientas. Sirve para ver el ciclo
completo (herramientas, fuentes, propuestas con confirmación) antes de conectar un modelo real.
"""

from __future__ import annotations

import re
import unicodedata

from agent_framework import LLMProvider
from agent_framework.llm import text_response, tool_call_response
from agent_framework.types import LLMResponse, Message, ToolDefinition


def _norm(text: str) -> str:
    return unicodedata.normalize("NFD", text.lower()).encode("ascii", "ignore").decode()


class DemoProvider(LLMProvider):
    name = "demo"
    model = "demo (simulado, sin modelo real)"

    def complete(self, *, system: str, messages: list[Message], tools: list[ToolDefinition], max_tokens: int = 1024) -> LLMResponse:
        last = messages[-1]
        names = {t.name for t in tools}

        if last.role == "tool":  # ya hay resultados de herramientas: se redacta la respuesta con ellos
            results: list[str] = []
            for m in reversed(messages):
                if m.role != "tool":
                    break
                results.append(m.content)
            return text_response(self._summarize("\n\n".join(reversed(results))))

        if last.content.startswith("[sistema]"):
            return text_response("Entendido.")

        text = _norm(last.content)
        employee = re.search(r"\bej-\d{3}\b", text)
        dates = re.findall(r"\d{4}-\d{2}-\d{2}", last.content)

        if "registrar_solicitud_vacaciones" in names and "vacacion" in text and ("registr" in text or "solicit" in text):
            if employee and len(dates) >= 2:
                return tool_call_response(
                    "registrar_solicitud_vacaciones",
                    {"empleado_id": employee.group(0).upper(), "fecha_inicio": dates[0], "fecha_fin": dates[1]},
                )
            return text_response("Para registrar vacaciones necesito el id del empleado (por ejemplo EJ-001) y las fechas de inicio y fin (AAAA-MM-DD).")

        if "consultar_saldo_vacaciones" in names and employee and ("saldo" in text or "dias" in text or "vacacion" in text):
            return tool_call_response("consultar_saldo_vacaciones", {"empleado_id": employee.group(0).upper()})

        if "buscar_en_conocimiento" in names and len(text.split()) >= 2:
            return tool_call_response("buscar_en_conocimiento", {"consulta": last.content})

        return text_response("Soy el modo demo. Prueba: «¿Cuántos días de vacaciones tiene EJ-001?», «¿Cuál es la política de trabajo remoto?» o «Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15».")

    @staticmethod
    def _summarize(tool_text: str) -> str:
        if tool_text.startswith("Propuesta"):
            return "Preparé la propuesta. Revisa la tarjeta y confirma si está bien: todavía no se registró nada."
        if tool_text.startswith("Sin resultados"):
            return "No tengo esa información en mi base de conocimiento."
        if "[1] " in tool_text:
            body = tool_text.split("\n\nResponde solo con estos fragmentos")[0]
            return "Esto encontré en la base de conocimiento:\n\n" + body
        return tool_text
