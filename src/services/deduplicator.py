"""
Módulo: src/services/deduplicator.py
Função: Executar as verificações redundantes de duplicidade e integridade contábil:
        - Camada 2: Hash exato (tx_hash_exato) -> descarta reimportação idêntica
        - Camada 3: Hash flexível (tx_hash_flexivel) -> sinaliza POSSIBLE_DUPLICATE
                    contra registros JÁ EXISTENTES de outras fontes (Excel/CSV/OFX)
        - Auditoria matemática: verifica se Saldo(D) - Saldo(D-1) == Soma_Mov(D)
Entradas: Lista de Transacao + saldos diários + hashes já salvos no banco.
Saídas: Contadores de duplicidade e lista de ResultadoAuditoriaSaldo.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date

from src.domain.models import (
    ResultadoAuditoriaSaldo,
    StatusDuplicidade,
    Transacao,
)


class VerificadorRedundancia:
    """Aplica checagens cruzadas antes de qualquer gravação no Supabase."""

    def auditar_saldos_diarios(
        self,
        transacoes: list[Transacao],
        saldos_diarios_cents: dict[date, int],
    ) -> list[ResultadoAuditoriaSaldo]:
        """
        Compara a evolução do 'Saldo do dia' impresso no PDF com a soma real
        das transações extraídas. Divergência indica linha perdida ou extrato parcial.
        """
        mov_por_dia: dict[date, int] = defaultdict(int)
        for tx in transacoes:
            mov_por_dia[tx.tx_date] += tx.amount_cents

        dias_ordenados = sorted(saldos_diarios_cents.keys())
        resultados: list[ResultadoAuditoriaSaldo] = []

        for idx, dia in enumerate(dias_ordenados):
            saldo_pdf = saldos_diarios_cents[dia]
            mov_dia = mov_por_dia[dia]
            if idx == 0:
                # Primeiro dia do período não tem saldo anterior dentro do próprio PDF
                continue

            dia_anterior = dias_ordenados[idx - 1]
            saldo_esperado = saldos_diarios_cents[dia_anterior] + mov_dia
            resultados.append(
                ResultadoAuditoriaSaldo(
                    tx_date=dia,
                    saldo_esperado_cents=saldo_esperado,
                    saldo_pdf_cents=saldo_pdf,
                    movimento_dia_cents=mov_dia,
                    ok=(saldo_esperado == saldo_pdf),
                )
            )
        return resultados

    def classificar_duplicidades(
        self,
        transacoes: list[Transacao],
        exatos_existentes: set[str],
        flexiveis_existentes: dict[str, str],
    ) -> tuple[int, int]:
        """
        Marca cada lançamento do lote atual comparando APENAS contra o banco.
        Importante: não compara duas linhas do mesmo lote entre si para não
        acusar falso positivo em duas corridas de Uber idênticas no mesmo dia.

        Retorna: (qtd_duplicatas_exatas, qtd_possiveis_duplicatas)
        """
        qtd_exatas = 0
        qtd_possiveis = 0

        for tx in transacoes:
            if tx.tx_hash_exato in exatos_existentes:
                tx.duplicate_status = StatusDuplicidade.DUPLICATA_EXATA
                tx.needs_review = False
                qtd_exatas += 1
            elif tx.tx_hash_flexivel in flexiveis_existentes:
                # Mesma data + valor + direção + merchant canônico já existe por outra via
                tx.duplicate_status = StatusDuplicidade.POSSIVEL_DUPLICATA
                tx.duplicate_of_tx_id = flexiveis_existentes[tx.tx_hash_flexivel]
                tx.needs_review = True
                qtd_possiveis += 1
            else:
                tx.duplicate_status = StatusDuplicidade.UNICO

        return qtd_exatas, qtd_possiveis
