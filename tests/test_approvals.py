from agent_framework import ApprovalManager, AuditLog, ProposalSpec


def make(manager, calls, title="Hacer algo"):
    def execute():
        calls.append(1)
        return "hecho"

    return manager.create("herramienta", ProposalSpec(title=title, execute=execute, details=["d"], effects=["e"], warnings=["w"]))


def test_crear_una_propuesta_no_ejecuta_nada():
    calls, mgr = [], ApprovalManager()
    p = make(mgr, calls)
    assert calls == []
    assert mgr.get(p.id) is p
    assert "_execute" not in p.to_public()


def test_confirmar_ejecuta_una_sola_vez():
    calls, mgr = [], ApprovalManager()
    p = make(mgr, calls)
    first = mgr.confirm(p.id, approver="ana")
    assert first.ok and first.message == "hecho" and calls == [1]
    second = mgr.confirm(p.id)
    assert not second.ok and calls == [1]  # un doble clic no repite la acción


def test_cancelar_quita_la_propuesta_y_no_ejecuta():
    calls, mgr = [], ApprovalManager()
    p = make(mgr, calls)
    assert mgr.cancel(p.id) is True
    assert mgr.cancel(p.id) is False
    assert not mgr.confirm(p.id).ok and calls == []


def test_caduca():
    now = [1000.0]
    calls, mgr = [], ApprovalManager(ttl_seconds=60, clock=lambda: now[0])
    p = make(mgr, calls)
    now[0] += 61
    assert mgr.pending() == []
    result = mgr.confirm(p.id)
    assert not result.ok and calls == []


def test_un_error_al_ejecutar_no_se_reintenta_ni_expone_detalles():
    mgr = ApprovalManager()

    def boom():
        raise RuntimeError("detalle interno secreto")

    p = mgr.create("t", ProposalSpec(title="falla", execute=boom))
    result = mgr.confirm(p.id)
    assert not result.ok and result.status == "failed"
    assert "secreto" not in result.message
    assert not mgr.confirm(p.id).ok  # ya no existe


def test_tope_de_pendientes_descarta_la_mas_antigua():
    now = [0.0]
    mgr = ApprovalManager(max_pending=2, clock=lambda: now[0])
    calls = []
    first = make(mgr, calls, "uno")
    now[0] += 1
    make(mgr, calls, "dos")
    now[0] += 1
    make(mgr, calls, "tres")
    assert len(mgr.pending()) == 2
    assert mgr.get(first.id) is None


def test_todo_queda_en_la_bitacora():
    audit = AuditLog()
    mgr = ApprovalManager(audit=audit)
    calls = []
    a, b = make(mgr, calls), make(mgr, calls)
    mgr.confirm(a.id)
    mgr.cancel(b.id)
    kinds = [e["event"] for e in audit.events]
    assert kinds == ["proposal_created", "proposal_created", "proposal_confirmed", "proposal_cancelled"]
