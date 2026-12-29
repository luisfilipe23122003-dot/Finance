"""
Módulo: src/services/pipeline.py
Função: Orquestrar todo o fluxo ETL (Extrator -> Verificador -> Categorizador -> Supabase),
        permitindo execução normal, --dry-run (consulta banco sem gravar) e --offline
        (valida parser e auditoria matemática sem credenciais do Supabase).
"""

from __future__ import annotations

from pathlib import Path

from src.domain.models import StatusDuplicidade
from src.extractors.inter_pdf_extractor import ExtratorExtratoInter
from src.repositories.supabase_repo import RepositorioSupabase
from src.services.categorizer import CategorizadorTransacoes, regras_fallback_offline
from src.services.deduplicator import VerificadorRedundancia


class PipelineImportacaoInter:
    """Coordena extração, redundância, categorização e persistência."""

    def __init__(
        self,
        extrator: ExtratorExtratoInter,
        verificador: VerificadorRedundancia,
        repo: RepositorioSupabase | None = None,
    ) -> None:
        self.extrator = extrator
        self.verificador = verificador
        self.repo = repo

    def executar(
        self,
        pdf_path: str | Path,
        dry_run: bool = False,
        forcar_reprocessamento: bool = False,
    ) -> None:
        """Executa o pipeline completo e imprime relatório legível no terminal."""
        resultado = self.extrator.extrair(pdf_path)
        lote = resultado.lote
        transacoes = resultado.transacoes

        print(f"\n=== EXTRATO: {lote.source_file} ===")
        print(f"SHA-256 arquivo : {lote.file_sha256[:16]}...")
        print(f"Período         : {lote.period_start} a {lote.period_end}")
        print(f"Extraídas       : {len(transacoes)}")

        if resultado.linhas_nao_reconhecidas:
            print(f"[ALERTA] {len(resultado.linhas_nao_reconhecidas)} linha(s) não reconhecida(s) no corpo:")
            for pg, txt in resultado.linhas_nao_reconhecidas:
                print(f"  - P{pg}: {txt}")

        # Auditoria matemática do Saldo do dia
        auditoria = self.verificador.auditar_saldos_diarios(
            transacoes, resultado.saldos_diarios_cents
        )
        divergencias = [a for a in auditoria if not a.ok]
        lote.total_balance_alerts = len(divergencias)
        print(
            f"Auditoria saldo : {len(auditoria) - len(divergencias)}/{len(auditoria)} "
            f"datas conciliadas"
        )
        for d in divergencias:
            print(
                f"  [DIVERGÊNCIA] {d.tx_date}: esperado={d.saldo_esperado_cents/100:.2f} "
                f"| pdf={d.saldo_pdf_cents/100:.2f} (mov={d.movimento_dia_cents/100:.2f})"
            )

        # Camadas 1, 2, 3 e 5 (dependem do repositório)
        exatos_db: set[str] = set()
        flexiveis_db: dict[str, str] = {}
        regras = regras_fallback_offline()
        sobrepostos: list[dict] = []

        if self.repo is not None:
            lote_existente = self.repo.buscar_lote_por_sha256(lote.file_sha256)
            if lote_existente and not forcar_reprocessamento:
                print(
                    f"\n[IGNORADO - Camada 1] Mesmo PDF já importado em "
                    f"{lote_existente['created_at']} ({lote_existente['source_file']}). "
                    f"Use --forcar para revalidar."
                )
                return

            if lote.period_start and lote.period_end:
                sobrepostos = self.repo.buscar_lotes_sobrepostos(
                    lote.period_start, lote.period_end
                )
                if sobrepostos:
                    print(
                        f"[AVISO - Camada 5] Período sobreposto a {len(sobrepostos)} lote(s) "
                        f"anterior(es). Redundância de hashes ativada."
                    )

            if transacoes:
                datas = [t.tx_date for t in transacoes]
                exatos_db, flexiveis_db = self.repo.buscar_hashes_no_periodo(
                    min(datas), max(datas)
                )

            regras_db = self.repo.carregar_regras()
            if regras_db:
                regras = regras_db

        qtd_exatas, qtd_possiveis = self.verificador.classificar_duplicidades(
            transacoes, exatos_db, flexiveis_db
        )
        lote.total_exact_duplicates = qtd_exatas
        lote.total_possible_duplicates = qtd_possiveis

        # Categorização
        categorizador = CategorizadorTransacoes(regras)
        categorizador.aplicar(transacoes)

        candidatas_insert = [
            t for t in transacoes if t.duplicate_status != StatusDuplicidade.DUPLICATA_EXATA
        ]
        auto_cat = sum(1 for t in candidatas_insert if not t.needs_review)
        pendentes = [t for t in candidatas_insert if t.needs_review]

        print(f"Duplic. exatas  : {qtd_exatas}")
        print(f"Possíveis dupl. : {qtd_possiveis}")
        print(f"Auto-categoriz. : {auto_cat}/{len(candidatas_insert)}")
        print(f"Fila de revisão : {len(pendentes)}")

        if dry_run or self.repo is None:
            modo = "OFFLINE" if self.repo is None else "DRY-RUN"
            print(f"\n[{modo}] Nenhum dado foi gravado no Supabase.")
            for tx in pendentes:
                print(
                    f"  - {tx.tx_date} | R$ {tx.amount_cents/100:>9.2f} | "
                    f"{tx.clean_merchant} [{tx.duplicate_status.value}]"
                )
            return

        # Gravação auditada no Supabase (Camada 4 + import_batches)
        lote.notes = {
            "unmatched_lines": len(resultado.linhas_nao_reconhecidas),
            "overlapping_batches": [s["source_file"] for s in sobrepostos],
            "forced": forcar_reprocessamento,
        }
        batch_id = self.repo.criar_lote(lote)
        try:
            inseridos, bloqueados_db = self.repo.inserir_transacoes_seguras(
                batch_id, candidatas_insert
            )
            lote.total_inserted = inseridos
            lote.total_exact_duplicates += bloqueados_db
            tem_alerta = bool(
                divergencias or qtd_possiveis or resultado.linhas_nao_reconhecidas
            )
            lote.status = "COMPLETED_WITH_WARNINGS" if tem_alerta else "COMPLETED"
            self.repo.finalizar_lote(batch_id, lote)

            print(
                f"\n[OK] Lote {batch_id} finalizado ({lote.status}) -> "
                f"{inseridos} inserida(s), {bloqueados_db} barrada(s) pela UNIQUE do banco."
            )
        except Exception as exc:
            lote.status = "FAILED"
            lote.notes["error"] = str(exc)
            self.repo.finalizar_lote(batch_id, lote)
            raise
