"""
Módulo: src/services/categorizer.py
Função: Classificar cada transação (tipo contábil, categoria, meio de pagamento e
        flag needs_review) usando as regras carregadas do Supabase (ou fallback local).
Regra de segurança contábil: Transações marcadas como POSSIBLE_DUPLICATE nunca são
        auto-confirmadas, garantindo revisão humana no PWA antes de entrar nos totais.
"""

from __future__ import annotations

import re

from src.domain.models import (
    RegraCategorizacao,
    StatusDuplicidade,
    TipoLancamento,
    Transacao,
)
from src.utils.normalizer import NormalizadorTexto


class CategorizadorTransacoes:
    """Motor de regras baseado em prioridade (menor priority = avaliado primeiro)."""

    def __init__(self, regras: list[RegraCategorizacao]) -> None:
        self.regras = sorted(regras, key=lambda r: r.priority)

    @staticmethod
    def inferir_meio_pagamento(operation_type: str) -> str:
        """Deduz o meio de pagamento pelo tipo de operação informado pelo Inter."""
        if "PIX" in operation_type:
            return "PIX"
        if "TITULO" in operation_type or "BOLETO" in operation_type:
            return "BOLETO"
        return "DEBITO"

    def aplicar(self, transacoes: list[Transacao]) -> None:
        """Classifica a lista de transações in-place."""
        for tx in transacoes:
            if tx.duplicate_status == StatusDuplicidade.DUPLICATA_EXATA:
                continue

            tx.payment_method = self.inferir_meio_pagamento(tx.operation_type)
            tx.kind = (
                TipoLancamento.RECEITA if tx.amount_cents > 0 else TipoLancamento.DESPESA
            )
            alvo = NormalizadorTexto.normalizar(f"{tx.operation_type} {tx.clean_merchant}")

            casou_regra = False
            for regra in self.regras:
                padrao = NormalizadorTexto.normalizar(regra.pattern)
                match = (
                    bool(re.search(regra.pattern, alvo, flags=re.IGNORECASE))
                    if regra.match_type == "REGEX"
                    else (padrao in alvo)
                )
                if match:
                    tx.kind = regra.kind
                    tx.category_code = regra.category_code
                    tx.category_id = regra.category_id
                    if regra.payment_method:
                        tx.payment_method = regra.payment_method
                    if regra.default_obs:
                        tx.obs = regra.default_obs
                    tx.needs_review = not regra.auto_confirm
                    casou_regra = True
                    break

            if not casou_regra:
                tx.needs_review = True

            # Redundância: possível duplicata sempre exige revisão manual
            if tx.duplicate_status == StatusDuplicidade.POSSIVEL_DUPLICATA:
                tx.needs_review = True


def regras_fallback_offline() -> list[RegraCategorizacao]:
    """Regras mínimas para testes locais com --offline (sem conexão ao Supabase)."""
    itens = [
        ("PAGAMENTO FATURA CARTAO", 10, TipoLancamento.PAGAMENTO_FATURA, "FATURA_CARTAO", "DEBITO"),
        ("COMPRA TD", 20, TipoLancamento.INVESTIMENTO, "INVESTIMENTO", "DEBITO"),
        ("INTER CONSERVADOR", 20, TipoLancamento.INVESTIMENTO, "INVESTIMENTO", "DEBITO"),
        ("SOCIEDADE GOIANA DE CULTURA", 30, TipoLancamento.DESPESA, "FIXO", "BOLETO"),
        ("RECEITA FEDERAL", 30, TipoLancamento.DESPESA, "OUTROS", "PIX"),
        ("DROGASIL", 40, TipoLancamento.DESPESA, "SAUDE", "DEBITO"),
        ("UBER DO BRASIL", 40, TipoLancamento.DESPESA, "TRANSPORTE", "PIX"),
        ("CONCEBRA", 40, TipoLancamento.DESPESA, "TRANSPORTE", "DEBITO"),
        ("POSTO ", 50, TipoLancamento.DESPESA, "TRANSPORTE", "DEBITO"),
        ("POSTOS ", 50, TipoLancamento.DESPESA, "TRANSPORTE", "DEBITO"),
        ("OLEO PLUS", 50, TipoLancamento.DESPESA, "TRANSPORTE", "DEBITO"),
        ("SUPERMERCADO", 50, TipoLancamento.DESPESA, "MERCADO", "DEBITO"),
        ("MERCADINHO", 50, TipoLancamento.DESPESA, "MERCADO", "DEBITO"),
        ("EMPORIO", 50, TipoLancamento.DESPESA, "MERCADO", "DEBITO"),
        ("CANTINA FACULDADE", 50, TipoLancamento.DESPESA, "ALIMENTACAO", "DEBITO"),
        ("PITDOG", 50, TipoLancamento.DESPESA, "ALIMENTACAO", "DEBITO"),
        ("RESTAURANTE", 50, TipoLancamento.DESPESA, "ALIMENTACAO", "DEBITO"),
        ("SANDUICHERIAS", 50, TipoLancamento.DESPESA, "ALIMENTACAO", "DEBITO"),
        ("ARENA FLORIPA", 50, TipoLancamento.DESPESA, "LAZER", "PIX"),
        ("ALPHA SPORTS", 50, TipoLancamento.DESPESA, "LAZER", "DEBITO"),
        ("CAJUINA", 50, TipoLancamento.DESPESA, "LAZER", "DEBITO"),
        ("MAESTA ENGENHARIA", 30, TipoLancamento.RECEITA, "SALARIO", "PIX"),
    ]
    return [
        RegraCategorizacao(
            pattern=pat,
            priority=prio,
            kind=kind,
            category_code=cat,
            payment_method=pm,
            auto_confirm=True,
        )
        for pat, prio, kind, cat, pm in itens
    ]
